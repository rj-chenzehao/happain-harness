/** Authenticated shared workflow HTTP service owned by the Happain gateway. @module */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { WorkflowEngine } from './engine.ts'
import { conflict, forbidden, invalid, missing, WorkflowError } from './errors.ts'
import { fileLimit, fileName, readFileText, runDirectory } from './files.ts'
import { allNodes, canonical, entryFields, fieldIssue, validateGraph } from './graph.ts'
import { api, failure, internal, readJson, respond } from './http.ts'
import { agentConfig, agentDraft, draft, json, values, type Catalog, type Draft, type ExecuteRequest, type Issue } from './model.ts'
import { finished, WorkflowStore } from './store.ts'

interface GatewayOptions {
  database: string
  files: string
  parallelism: number
  worker(owner: string): Promise<{ port: number; secret: string }>
  active(owner: string): Promise<boolean>
  warn(error: unknown): void
}

const uuid = z.string().uuid()
const revision = z.object({ revision: z.number().int().positive() })
const start = z.object({ versionId: uuid, request: uuid, input: values, files: z.array(z.object({ name: z.string(), content: z.string() })).max(8).default([]) })
const decision = z.object({ step: z.string().max(260), approved: z.boolean() })

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const checked = schema.safeParse(value)
  if (!checked.success) invalid(checked.error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).slice(0, 8).join('; '))
  return checked.data
}

/** Create the workflow service after the IAM gateway is configured. */
export async function createWorkflowGateway(options: GatewayOptions) {
  if (!isAbsolute(options.database) || !isAbsolute(options.files) || !Number.isSafeInteger(options.parallelism) || options.parallelism < 1 || options.parallelism > 32) invalid('Invalid workflow deployment settings')
  await mkdir(dirname(options.database), { recursive: true })
  await mkdir(options.files, { recursive: true })
  const files = await realpath(options.files)
  const store = new WorkflowStore(options.database)
  const streams = new Map<string, Set<() => void>>()
  const shutdown = new AbortController()
  const starting = new Map<string, Promise<ReturnType<WorkflowStore['run']>>>()

  async function call(owner: string, path: string, body?: object, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    if (!await options.active(owner)) forbidden()
    const host = await options.worker(owner)
    signal?.throwIfAborted()
    const url = 'http://127.0.0.1:' + host.port + internal
    const headers = { 'x-dsh-auth-internal': host.secret, 'content-type': 'application/json' }
    const send = (action: string, payload?: object, timeout = 15000) => fetch(url + action, {
      headers, method: payload ? 'POST' : 'GET', body: payload ? JSON.stringify(payload) : null, redirect: 'error', signal: AbortSignal.timeout(timeout),
    })
    const cancellation = () => {
      if (body && 'call' in body) void send('/cancel', { call: body.call }).then(response => response.body?.cancel()).catch(options.warn)
    }
    signal?.addEventListener('abort', cancellation, { once: true })
    try {
      const response = await send(path, body, path === '/execute' ? 310000 : 15000)
      const value: unknown = await response.json()
      if (!response.ok) {
        const error = z.object({ code: z.string(), message: z.string() }).safeParse(value)
        if (error.success) throw new WorkflowError(response.status, error.data.code, error.data.message)
        throw new WorkflowError(502, 'WORKFLOW_WORKER_FAILED', 'Workflow Worker rejected the request')
      }
      return value
    } catch (error) {
      if (error instanceof WorkflowError) throw error
      if (path === '/execute') throw new WorkflowError(502, 'WORKFLOW_OUTCOME_UNKNOWN', 'Worker connection closed before recording the outcome', { cause: error })
      throw error
    } finally { signal?.removeEventListener('abort', cancellation) }
  }

  const getCatalog = async (owner: string) => await call(owner, '/catalog') as Catalog & { allTools?: Catalog['tools'] }
  const engine = new WorkflowEngine(store, async (owner, request: ExecuteRequest, signal) => parse(json, await call(owner, '/execute', request, signal)), id => {
    for (const pump of streams.get(id) ?? []) pump()
  }, options.parallelism, options.warn)
  engine.recover()

  async function validate(owner: string, value: Draft, available?: Awaited<ReturnType<typeof getCatalog>>, agentRows?: ReturnType<WorkflowStore['agents']>): Promise<Issue[]> {
    const catalog = available ?? await getCatalog(owner)
    const issues = validateGraph(value.graph, catalog.allTools ?? catalog.tools)
    const rows = agentRows ?? store.agents()
    for (const node of allNodes(value.graph)) {
      if (node.kind !== 'agent') continue
      const selected = node.agent
      const config = selected.kind === 'inline' ? selected.config : rows.find(row => row.id === selected.id && !row.archived)
      const parent = value.graph.nodes.find(candidate => (candidate.kind === 'each' || candidate.kind === 'repeat') && candidate.body.nodes.some(child => child === node))?.id
      if (!config || !agentConfig.safeParse(config).success || !catalog.presets.includes(config.preset) || !catalog.models.some(model => model.provider === config.provider && model.model === config.model)) {
        issues.push({ node: node.id, parent, message: 'Select an available Agent, preset, and model' })
      }
    }
    return issues
  }

  async function startRun(actor: string, request: z.infer<typeof start>, signal: AbortSignal) {
    const fingerprint = createHash('sha256').update(canonical({ input: request.input, files: request.files })).digest('hex')
    const key = JSON.stringify([actor, request.request])
    const previous = store.started(actor, request.request) ?? await starting.get(key)
    if (previous) {
      if (previous.fingerprint !== fingerprint || previous.versionId !== request.versionId) conflict('This request ID was used with different inputs')
      return previous
    }
    const saved = (async () => {
      const id = randomUUID()
      const version = store.version(request.versionId)
      const issue = fieldIssue(entryFields(version.graph), request.input)
      if (issue) invalid(issue)
      const names = request.files.map(file => fileName(file.name).toLowerCase())
      if (new Set(names).size !== names.length) invalid('Shared input file names must be unique')
      const directory = await runDirectory(files, id)
      try {
        for (const file of request.files) {
          if (Buffer.byteLength(file.content) > fileLimit) invalid('Shared file is too large')
          await writeFile(directory + '/' + file.name, file.content, { flag: 'wx', signal })
        }
        return store.start(actor, request.versionId, request.input, request.request, id, fingerprint)
      } catch (error) {
        await rm(directory, { recursive: true, force: true }).catch(options.warn)
        throw error
      }
    })()
    starting.set(key, saved)
    try { return await saved }
    finally { starting.delete(key) }
  }

  function stream(id: string, after: number, res: ServerResponse, signal: AbortSignal): void {
    store.run(id)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
    res.flushHeaders()
    const listeners = streams.get(id) ?? new Set<() => void>()
    streams.set(id, listeners)
    let blocked = false
    const pump = () => {
      if (blocked || res.destroyed) return
      try {
        for (;;) {
          const events = store.events(id, after)
          if (!events.length) break
          for (const event of events) {
            after = event.seq
            const nl = String.fromCharCode(10)
            if (!res.write('id: ' + event.seq + nl + 'data: ' + JSON.stringify(event) + nl + nl)) { blocked = true; return }
          }
        }
        if (finished(store.run(id).status)) res.end()
      } catch (error) { options.warn(error); res.destroy() }
    }
    const close = () => res.end()
    const timer = setInterval(() => { if (!blocked) blocked = !res.write(': keepalive' + String.fromCharCode(10, 10)) }, 15000)
    timer.unref()
    listeners.add(pump)
    signal.addEventListener('abort', close, { once: true })
    shutdown.signal.addEventListener('abort', close, { once: true })
    res.on('drain', () => { blocked = false; pump() })
    res.once('close', () => {
      clearInterval(timer)
      signal.removeEventListener('abort', close)
      shutdown.signal.removeEventListener('abort', close)
      listeners.delete(pump)
      if (!listeners.size) streams.delete(id)
    })
    pump()
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL, actor: string, signal: AbortSignal): Promise<void> {
    try {
      const [resource, id, action, name, ...extra] = url.pathname.slice(api.length + 1).split('/')
      const method = req.method
      if (extra.length || shutdown.signal.aborted) return missing()
      if (method === 'GET' && resource === 'catalog' && id === undefined) {
        const { tools, presets, models } = await getCatalog(actor)
        return respond(res, 200, { actor, tools, presets, models })
      }
      if (resource === 'workflows') {
        if (method === 'GET' && id === undefined) return respond(res, 200, store.workflows())
        if (method === 'POST' && id === undefined) return respond(res, 201, store.saveWorkflow(actor, parse(draft, await readJson(req))))
        if (method === 'POST' && id === 'validate' && action === undefined) return respond(res, 200, await validate(actor, parse(draft, await readJson(req))))
        const key = parse(uuid, id)
        if (method === 'GET' && !action) return respond(res, 200, store.workflow(key))
        if (method === 'PUT' && !action) {
          const { revision: expected, ...graphDraft } = parse(draft.extend(revision.shape), await readJson(req))
          return respond(res, 200, store.saveWorkflow(actor, graphDraft, { id: key, revision: expected }))
        }
        if (method === 'POST' && action === 'archive') return respond(res, 200, store.archiveWorkflow(actor, key))
        if (method === 'POST' && action === 'publish') {
          const input = parse(revision, await readJson(req))
          const row = store.workflow(key)
          if (input.revision !== row.revision || row.archived) conflict('The workflow changed. Reload before publishing')
          const snapshot = parse(draft, row)
          const catalog = await getCatalog(actor)
          const agents = store.agents()
          const issues = await validate(actor, snapshot, catalog, agents)
          if (issues.length) return respond(res, 422, { code: 'WORKFLOW_GRAPH_INVALID', message: 'Resolve the graph validation errors', issues })
          for (const node of allNodes(snapshot.graph)) {
            if (node.kind === 'agent' && node.agent.kind === 'saved') {
              const selected = node.agent
              const saved = agents.find(agent => agent.id === selected.id && !agent.archived)
              if (!saved || !catalog.presets.includes(saved.preset) || !catalog.models.some(model => model.provider === saved.provider && model.model === saved.model)) conflict('An Agent configuration changed before publication')
              node.agent.config = { preset: saved.preset, provider: saved.provider, model: saved.model, prompt: saved.prompt }
            }
          }
          return respond(res, 201, store.publish(key, input.revision, snapshot))
        }
      }
      if (resource === 'versions' && method === 'GET' && !action) return respond(res, 200, store.version(parse(uuid, id)))
      if (resource === 'agents') {
        if (method === 'GET' && id === undefined) {
          const catalog = await getCatalog(actor)
          return respond(res, 200, store.agents().filter(row => catalog.presets.includes(row.preset) && catalog.models.some(model => model.provider === row.provider && model.model === row.model)))
        }
        if (method === 'POST' && id && action === 'archive') { store.archiveAgent(actor, parse(uuid, id)); return respond(res, 200, {}) }
        if ((method === 'POST' && id === undefined) || (method === 'PUT' && id && !action)) {
          const input = parse(agentDraft.extend({ revision: revision.shape.revision.optional() }), await readJson(req))
          const catalog = await getCatalog(actor)
          if (!catalog.presets.includes(input.preset) || !catalog.models.some(model => model.provider === input.provider && model.model === input.model)) invalid('Select an available preset and model')
          const { revision: number, ...config } = input
          return respond(res, 200, store.saveAgent(actor, config, id ? { id: parse(uuid, id), revision: parse(revision.shape.revision, number) } : undefined))
        }
      }
      if (resource === 'runs') {
        if (method === 'GET' && id === undefined) return respond(res, 200, store.runs())
        if (method === 'POST' && id === undefined) {
          const request = parse(start, await readJson(req))
          const run = await startRun(actor, request, AbortSignal.any([signal, shutdown.signal]))
          engine.admit(run)
          return respond(res, 201, run)
        }
        const key = parse(uuid, id)
        if (method === 'GET' && !action) return respond(res, 200, store.run(key))
        if (method === 'GET' && action === 'events') {
          const cursor = req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0'
          const after = Number(cursor)
          if (!Number.isSafeInteger(after) || after < 0) invalid('Invalid event cursor')
          if (url.searchParams.has('history')) return respond(res, 200, store.events(store.run(key).id, after))
          return stream(key, after, res, signal)
        }
        if (method === 'GET' && action === 'files' && name) {
          store.run(key)
          const file = fileName(decodeURIComponent(name))
          const text = await readFileText(await runDirectory(files, key), file, signal)
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + file + '"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
          res.end(text)
          return
        }
        if (method === 'POST' && action === 'cancel') return respond(res, 200, engine.cancel(actor, key))
        if (method === 'POST' && action === 'approval') {
          const input = parse(decision, await readJson(req))
          return respond(res, 200, engine.approve(actor, key, input.step, input.approved))
        }
      }
      missing()
    } catch (error) { failure(res, error, options.warn) }
  }

  return { handle, async close() { shutdown.abort(); await Promise.allSettled([...starting.values()]); await engine.close(); store.close() } }
}
