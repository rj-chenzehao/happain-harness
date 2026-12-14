/** Gateway-owned SQLite records. Mutations and their observable events share one transaction. @module */
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { canonical, entryFields, fieldIssue } from './graph.ts'
import { conflict, forbidden, invalid, missing } from './errors.ts'
import type { AgentRow, Draft, Run, RunEvent, RunStatus, RunSummary, Step, Values, Version, Workflow } from './model.ts'

const SCHEMA_VERSION = 1
const terminal = new Set<RunStatus>(['succeeded', 'failed', 'rejected', 'cancelled', 'interrupted'])

/** Return true when a run will never schedule another operation. */
export function finished(status: RunStatus): boolean { return terminal.has(status) }

function data<T>(row: Record<string, unknown> | undefined): T | undefined {
  return typeof row?.data === 'string' ? JSON.parse(row.data) as T : undefined
}

/** Persist workflow revisions and transactional run snapshots for one gateway. */
export class WorkflowStore {
  private readonly db: DatabaseSync
  private readonly lease: DatabaseSync | undefined

  constructor(path: string) {
    // An independent SQLite write transaction excludes a second scheduler until this process exits.
    this.lease = path === ':memory:' ? undefined : new DatabaseSync(path + '.owner')
    try { this.lease?.exec('BEGIN IMMEDIATE') }
    catch (error) { this.lease?.close(); throw error }
    this.db = new DatabaseSync(path)
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL')
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version
      if (version === SCHEMA_VERSION) return
      if (version !== 0) throw new Error('Unsupported workflow database version')
      this.transaction(() => this.db.exec(
        'CREATE TABLE workflows (id TEXT PRIMARY KEY, data TEXT NOT NULL);' +
        'CREATE TABLE agents (id TEXT PRIMARY KEY, data TEXT NOT NULL);' +
        'CREATE TABLE versions (id TEXT PRIMARY KEY, workflow TEXT NOT NULL REFERENCES workflows(id), data TEXT NOT NULL);' +
        'CREATE TABLE runs (id TEXT PRIMARY KEY, workflow TEXT NOT NULL REFERENCES workflows(id), owner TEXT NOT NULL, request TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(owner, request));' +
        'CREATE INDEX runs_workflow_created ON runs(workflow, created DESC);' +
        'CREATE TABLE events (run TEXT NOT NULL REFERENCES runs(id), seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run, seq));' +
        'PRAGMA user_version=' + SCHEMA_VERSION,
      ))
    } catch (error) {
      this.db.close()
      this.lease?.close()
      throw error
    }
  }

  close(): void { try { this.db.close() } finally { this.lease?.close() } }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  workflow(id: string): Workflow {
    return data<Workflow>(this.db.prepare('SELECT data FROM workflows WHERE id=?').get(id)) ?? missing()
  }

  workflows(): Workflow[] {
    const last = this.db.prepare('SELECT data FROM runs WHERE workflow=? ORDER BY created DESC, rowid DESC LIMIT 1')
    return this.db.prepare('SELECT data FROM workflows ORDER BY rowid DESC').all().map(row => data<Workflow>(row)!).map(workflow => {
      const run = data<Run>(last.get(workflow.id))
      return { ...workflow, latest: run && summary(run) }
    })
  }

  saveWorkflow(actor: string, draft: Draft, target?: { id: string; revision: number }): Workflow {
    return this.transaction(() => {
      if (!target) {
        const row: Workflow = { ...draft, id: randomUUID(), owner: actor, editor: actor, revision: 1, archived: false, published: null }
        this.db.prepare('INSERT INTO workflows VALUES (?, ?)').run(row.id, JSON.stringify(row))
        return row
      }
      const row = this.workflow(target.id)
      if (row.revision !== target.revision || row.archived) conflict('The workflow changed. Reload before saving')
      const saved: Workflow = { ...row, ...draft, revision: row.revision + 1, editor: actor }
      this.db.prepare('UPDATE workflows SET data=? WHERE id=?').run(JSON.stringify(saved), row.id)
      return saved
    })
  }

  archiveWorkflow(actor: string, id: string): Workflow {
    const row = this.workflow(id)
    if (row.owner !== actor) forbidden()
    row.archived = true
    this.db.prepare('UPDATE workflows SET data=? WHERE id=?').run(JSON.stringify(row), id)
    return row
  }

  publish(id: string, revision: number, snapshot: Draft): Version {
    return this.transaction(() => {
      const row = this.workflow(id)
      if (row.revision !== revision || row.archived) conflict('The workflow changed. Reload before publishing')
      const version: Version = { ...snapshot, id: randomUUID(), workflowId: id, revision, publishedAt: Date.now() }
      this.db.prepare('INSERT INTO versions VALUES (?, ?, ?)').run(version.id, id, JSON.stringify(version))
      row.published = version.id
      this.db.prepare('UPDATE workflows SET data=? WHERE id=?').run(JSON.stringify(row), id)
      return version
    })
  }

  version(id: string): Version {
    return data<Version>(this.db.prepare('SELECT data FROM versions WHERE id=?').get(id)) ?? missing()
  }

  agents(): AgentRow[] {
    return this.db.prepare('SELECT data FROM agents ORDER BY rowid DESC').all().map(row => data<AgentRow>(row)!)
  }

  saveAgent(actor: string, draft: Pick<AgentRow, 'name' | 'prompt' | 'preset' | 'provider' | 'model'>, target?: { id: string; revision: number }): AgentRow {
    if (!target) {
      const row = { ...draft, id: randomUUID(), owner: actor, revision: 1, archived: false }
      this.db.prepare('INSERT INTO agents VALUES (?, ?)').run(row.id, JSON.stringify(row))
      return row
    }
    const row = data<AgentRow>(this.db.prepare('SELECT data FROM agents WHERE id=?').get(target.id)) ?? missing()
    if (row.revision !== target.revision || row.archived) conflict('The Agent configuration changed. Reload before saving')
    const updated = { ...row, ...draft, revision: row.revision + 1 }
    this.db.prepare('UPDATE agents SET data=? WHERE id=?').run(JSON.stringify(updated), row.id)
    return updated
  }

  archiveAgent(actor: string, id: string): void {
    const row = data<AgentRow>(this.db.prepare('SELECT data FROM agents WHERE id=?').get(id)) ?? missing()
    if (row.owner !== actor) forbidden()
    row.archived = true
    row.revision++
    this.db.prepare('UPDATE agents SET data=? WHERE id=?').run(JSON.stringify(row), id)
  }

  run(id: string): Run {
    return data<Run>(this.db.prepare('SELECT data FROM runs WHERE id=?').get(id)) ?? missing()
  }

  runs(): RunSummary[] {
    return this.db.prepare('SELECT data FROM runs ORDER BY created DESC, rowid DESC LIMIT 100').all().map(row => summary(data<Run>(row)!))
  }

  activeRuns(): Run[] {
    return this.db.prepare("SELECT data FROM runs WHERE status IN ('queued','running','waiting')").all().map(row => data<Run>(row)!)
  }

  started(owner: string, request: string): Run | undefined {
    return data<Run>(this.db.prepare('SELECT data FROM runs WHERE owner=? AND request=?').get(owner, request))
  }

  start(owner: string, versionId: string, input: Values, request: string, id = randomUUID(), fingerprint = canonical(input)): Run {
    return this.transaction(() => {
      const previous = this.started(owner, request)
      if (previous) {
        if (previous.versionId !== versionId || previous.fingerprint !== fingerprint) conflict('This request ID was used with different inputs')
        return previous
      }
      const version = this.version(versionId)
      if (this.workflow(version.workflowId).archived) conflict('This workflow is archived')
      const issue = fieldIssue(entryFields(version.graph), input)
      if (issue) invalid(issue)
      const run: Run = { id, workflowId: version.workflowId, versionId, version, name: version.name, input, owner, status: 'queued', created: Date.now(), steps: {}, seq: 0, fingerprint }
      this.db.prepare('INSERT INTO runs VALUES (?, ?, ?, ?, ?, ?, ?)').run(run.id, run.workflowId, owner, request, run.created, run.status, JSON.stringify(run))
      this.writeEvent(run)
      return run
    })
  }

  commit(run: Run, step?: Step): void {
    this.transaction(() => {
      if (step) run.steps[step.key] = step
      this.writeEvent(run, step)
    })
  }

  private writeEvent(run: Run, step?: Step): void {
    const event: RunEvent = { seq: ++run.seq, time: Date.now(), status: step?.status ?? run.status, step: step?.key }
    this.db.prepare('INSERT INTO events VALUES (?, ?, ?)').run(run.id, event.seq, JSON.stringify(event))
    this.db.prepare('UPDATE runs SET status=?, data=? WHERE id=?').run(run.status, JSON.stringify(run), run.id)
  }

  events(id: string, after: number, limit = 200): RunEvent[] {
    return this.db.prepare('SELECT data FROM events WHERE run=? AND seq>? ORDER BY seq LIMIT ?').all(id, after, limit).map(row => data<RunEvent>(row)!)
  }
}

/** Project a run into a compact list entry. */
export function summary(run: Run): RunSummary {
  const { id, workflowId, versionId, name, owner, status, created, ended } = run
  return { id, workflowId, versionId, name, owner, status, created, ended }
}
