/** Durable, event-driven workflow scheduling. @module */
import { randomUUID } from 'node:crypto'
import { conflict, forbidden, invalid, WorkflowError } from './errors.ts'
import { matches, resolve, resolveMapping, topology, type Environment } from './graph.ts'
import type { ExecuteRequest, Graph, Json, Run, Step } from './model.ts'
import { finished, WorkflowStore } from './store.ts'

type Task = ExecuteRequest['task']
type Dispatch = (owner: string, request: ExecuteRequest, signal: AbortSignal) => Promise<Json>
type Call = { controller: AbortController; done: Promise<void> }

/** Owns dispatch, durable approvals, and interruption recovery for one gateway. */
export class WorkflowEngine {
  private readonly active = new Map<string, { run: Run; calls: Map<string, Call> }>()
  private readonly queued = new Set<string>()
  private closed = false

  constructor(private readonly store: WorkflowStore, private readonly dispatch: Dispatch, private readonly changed: (id: string) => void, private readonly parallelism: number, private readonly fault: (error: unknown) => void) {}

  recover(): void {
    for (const run of this.store.activeRuns()) {
      for (const step of Object.values(run.steps)) {
        if (step.status !== 'running') continue
        run.stop = 'interrupted'
        this.commit(run, { ...step, status: 'interrupted', ended: Date.now(), error: 'Execution stopped before its outcome was recorded' })
      }
      this.admit(run)
    }
  }

  admit(run: Run): void {
    if (this.closed || finished(run.status) || this.active.has(run.id)) return
    this.active.set(run.id, { run, calls: new Map() })
    this.schedule(run.id)
  }

  approve(actor: string, id: string, key: string, approved: boolean): Run {
    const run = this.active.get(id)?.run ?? this.store.run(id)
    if (run.owner !== actor) forbidden()
    const step = Object.hasOwn(run.steps, key) ? run.steps[key] : undefined
    if (step?.decision?.approved === approved) return run
    if (step?.status !== 'waiting' || step.output !== undefined || run.stop || finished(run.status)) conflict('This approval is no longer open')
    if (!approved) run.stop = 'rejected'
    const time = Date.now()
    this.commit(run, { ...step, status: approved ? 'succeeded' : 'rejected', ended: time, decision: { user: actor, approved, time }, output: { approved } })
    this.schedule(id)
    return run
  }

  cancel(actor: string, id: string): Run {
    const run = this.active.get(id)?.run ?? this.store.run(id)
    if (run.owner !== actor) forbidden()
    if (finished(run.status) || run.stop) return run
    run.stop = 'cancelled'
    this.commit(run)
    this.schedule(id)
    return run
  }

  async close(): Promise<void> {
    this.closed = true
    const calls = [...this.active.values()].flatMap(state => [...state.calls.values()])
    for (const call of calls) call.controller.abort()
    await Promise.allSettled(calls.map(call => call.done))
  }

  private commit(run: Run, step?: Step): void {
    this.store.commit(run, step)
    this.changed(run.id)
  }

  private schedule(id: string): void {
    if (this.closed || this.queued.has(id)) return
    this.queued.add(id)
    queueMicrotask(() => {
      this.queued.delete(id)
      if (this.closed) return
      const state = this.active.get(id)
      if (!state) return
      try { this.tick(state.run, state.calls) }
      catch (error) {
        this.fault(error)
        for (const call of state.calls.values()) call.controller.abort()
      }
    })
  }

  private tick(run: Run, calls: Map<string, Call>): void {
    if (run.stop) {
      for (const call of calls.values()) call.controller.abort()
      if (calls.size) return
      for (const step of Object.values(run.steps)) {
        if (step.status === 'waiting') this.commit(run, { ...step, status: 'cancelled', ended: Date.now() })
      }
      this.end(run, run.stop)
      return
    }
    const output = this.advance(run, run.version.graph, '', { input: run.input, outputs: new Map() }, calls)
    if (run.stop) { this.schedule(run.id); return }
    if (output !== undefined && calls.size === 0) { run.output = output; this.end(run, 'succeeded'); return }
    const waiting = Object.values(run.steps).some(step => step.status === 'waiting' && step.output === undefined)
    const status = !calls.size && waiting ? 'waiting' : 'running'
    if (status !== run.status) { run.status = status; this.commit(run) }
  }

  private end(run: Run, status: Run['status']): void {
    run.status = status
    run.ended = Date.now()
    this.commit(run)
    this.active.delete(run.id)
  }

  private advance(run: Run, graph: Graph, prefix: string, parent: Environment, calls: Map<string, Call>): Json | undefined {
    const { ordered, incoming, outgoing } = topology(graph)
    const outputs = new Map<string, Json>()
    const env = { ...parent, outputs }
    let ending: Json | undefined
    for (const node of ordered) {
      if (run.stop) break
      const key = prefix + node.id
      const edges = outgoing.get(node.id)?.map(edge => edge.id) ?? []
      const previous = incoming.get(node.id) ?? []
      const step = run.steps[key]
      if (step?.status === 'succeeded') {
        outputs.set(node.id, step.output ?? null)
        if (node.kind === 'end') ending = step.output ?? null
        continue
      }
      if (step && step.status !== 'waiting') continue
      if (previous.some(edge => !['succeeded', 'skipped'].includes(run.steps[prefix + edge.from]?.status ?? ''))) continue
      const started = step?.started ?? Date.now()
      const settle = (status: Step['status'], output?: Json, followed = edges, error?: string) => {
        this.commit(run, { key, node: node.id, status, started, ended: Date.now(), output, edges: followed, input: step?.input, error })
        if (status === 'succeeded') outputs.set(node.id, output ?? null)
      }
      if (previous.length && previous.every(edge => !run.steps[prefix + edge.from]?.edges?.includes(edge.id))) {
        settle('skipped', undefined, [])
        continue
      }
      try {
        switch (node.kind) {
          case 'start': settle('succeeded', env.input); break
          case 'end': ending = resolveMapping(node.output, env); settle('succeeded', ending); break
          case 'join': settle('succeeded'); break
          case 'branch': settle('succeeded', null, [node.rules.find(rule => matches(rule, env))?.edge ?? node.fallback]); break
          case 'wait':
            if (!step) this.commit(run, { key, node: node.id, started, status: 'waiting', input: { message: node.message, values: resolveMapping(node.input, env) }, edges })
            break
          case 'tool': {
            const args = resolveMapping(node.args, env)
            this.execute(run, calls, key, node.id, edges, args, { kind: 'tool', tool: node.tool, args })
            break
          }
          case 'agent': {
            const config = node.agent.config
            if (!config) invalid('Published Agent configuration is missing')
            const input = resolveMapping(node.input, env)
            const prompt = [config.prompt, 'Workflow input (JSON data): ' + JSON.stringify(input), node.output.length ? 'Return a JSON object with these fields: ' + JSON.stringify(node.output) : ''].filter(Boolean).join(String.fromCharCode(10, 10))
            this.execute(run, calls, key, node.id, edges, { prompt, values: input, model: config.model, provider: config.provider, preset: config.preset }, { kind: 'agent', config, prompt, output: node.output })
            break
          }
          case 'each':
          case 'repeat': {
            const items = node.kind === 'each' ? resolve(node.array, env) : null
            if (node.kind === 'each' && !Array.isArray(items)) invalid('The loop input must be an array')
            if (Array.isArray(items) && items.length > node.limit) invalid('The array exceeds the loop iteration limit')
            const count = Array.isArray(items) ? items.length : node.limit
            if (!step && count) this.commit(run, { key, node: node.id, started, status: 'waiting', input: { limit: node.limit, count }, output: [] })
            const results: Json[] = []
            for (let index = 0; index < count; index++) {
              const item = Array.isArray(items) ? items[index] : undefined
              const output = this.advance(run, node.body, key + '/' + (index + 1) + '/', { input: env.input, outputs: new Map(), item, index: index + 1 }, calls)
              if (output === undefined || run.stop) break
              results.push(output)
              if (node.kind === 'repeat' && matches(node.until, { ...env, index: index + 1, result: output })) {
                settle('succeeded', results)
                break
              }
            }
            if (node.kind === 'each' && results.length === count) settle('succeeded', results)
            if (node.kind === 'repeat' && results.length === count && run.steps[key]?.status !== 'succeeded') invalid('Condition was not met before the loop iteration limit')
            break
          }
        }
      } catch (error) {
        run.stop = 'failed'
        if (!(error instanceof WorkflowError)) this.fault(error)
        settle('failed', undefined, [], error instanceof WorkflowError ? error.message : 'Workflow step failed')
      }
    }
    return ending
  }

  private execute(run: Run, calls: Map<string, Call>, key: string, node: string, edges: string[], input: Json, task: Task): void {
    if (calls.size >= this.parallelism) return
    const controller = new AbortController()
    const started = Date.now()
    this.commit(run, { key, node, status: 'running', started, input })
    const done = Promise.resolve().then(() => this.dispatch(run.owner, { call: randomUUID(), run: run.id, task }, controller.signal)).then(output => {
      this.commit(run, { key, node, status: 'succeeded', started, ended: Date.now(), input, output, edges })
    }, error => {
      if (this.closed) return
      const unknown = error instanceof WorkflowError && error.code === 'WORKFLOW_OUTCOME_UNKNOWN'
      const status = unknown ? 'interrupted' : controller.signal.aborted ? 'cancelled' : 'failed'
      if (unknown || status === 'failed') run.stop = unknown ? 'interrupted' : (run.stop ?? 'failed')
      this.commit(run, { key, node, status, started, ended: Date.now(), input, error: error instanceof WorkflowError ? error.message : 'Worker execution failed' })
    }).catch(error => {
      this.fault(error)
      run.stop = 'interrupted'
    }).finally(() => {
      calls.delete(key)
      this.schedule(run.id)
    })
    calls.set(key, { controller, done })
  }
}
