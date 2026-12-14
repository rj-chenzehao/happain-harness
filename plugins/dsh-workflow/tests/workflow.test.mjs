import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { WorkflowEngine } from '../src/engine.ts'
import { validateGraph } from '../src/graph.ts'
import { newGraph } from '../src/model.ts'
import { WorkflowStore } from '../src/store.ts'

const ref = (source, path = [], node) => ({ kind: 'ref', source, path, node })
const literal = value => ({ kind: 'literal', value })
const coordinates = { x: 10, y: 10 }
const edge = (from, to) => ({ id: from + '-' + to, from, to })
const node = (id, kind, config = {}) => ({ id, kind, name: id, ...coordinates, ...config })
const info = { id: 'process', description: 'Test tool', parameters: { type: 'object', required: ['value'], properties: { value: { type: 'number' } } } }

function publish(store, graph) {
  const draft = { name: 'Fixture', description: '', graph }
  const row = store.saveWorkflow('alice', draft)
  return store.publish(row.id, row.revision, draft)
}

async function until(store, id, status) {
  for (let tries = 0; tries < 250; tries++) {
    const run = store.run(id)
    if (run.status === status) return run
    await delay(10)
  }
  assert.fail('Expected ' + status + ', got ' + JSON.stringify(store.run(id)))
}

test('rejects cycles, missing tool inputs, and references to disconnected nodes before publishing', () => {
  const graph = newGraph()
  graph.nodes.push(node('check', 'tool', { tool: 'process', args: { other: ref('node', [], 'end') } }))
  graph.edges.push(edge('check', 'start'), edge('start', 'check'))
  const issues = validateGraph(graph, [info])
  assert.ok(issues.some(issue => /cycle/.test(issue.message)))
  assert.ok(issues.some(issue => issue.node === 'check' && /upstream/.test(issue.message)))
  assert.ok(issues.some(issue => issue.node === 'check' && /Missing tool argument/.test(issue.message)))
})

test('shared drafts preserve revisions and immutable published graphs', () => {
  const store = new WorkflowStore(':memory:')
  try {
    const version = publish(store, newGraph())
    const draft = { name: 'Edited', description: '', graph: newGraph() }
    const saved = store.saveWorkflow('bob', draft, { id: version.workflowId, revision: 1 })
    assert.equal(saved.editor, 'bob')
    assert.throws(() => store.saveWorkflow('alice', draft, { id: saved.id, revision: 1 }), { code: 'WORKFLOW_CONFLICT' })
    assert.throws(() => store.archiveWorkflow('bob', saved.id), { code: 'WORKFLOW_FORBIDDEN' })
    assert.equal(store.version(version.id).name, 'Fixture')
    const key = randomUUID()
    assert.equal(store.start('bob', version.id, {}, key).id, store.start('bob', version.id, {}, key).id)
    assert.throws(() => store.start('bob', version.id, { unexpected: 1 }, key), { code: 'WORKFLOW_CONFLICT' })
  } finally { store.close() }
})

test('runs parallel branches and records the exact selected edges and skipped branch', async () => {
  const store = new WorkflowStore(':memory:')
  const dispatched = []
  const engine = new WorkflowEngine(store, async (owner, request) => {
    assert.equal(owner, 'alice'); dispatched.push(request.task.args.value)
    await delay(15)
    return request.task.args.value
  }, () => undefined, 2, assert.fail)
  try {
    const tool = (name, value) => node(name, 'tool', { tool: 'process', args: { value: literal(value) } })
    const graph = {
      nodes: [node('s', 'start', { fields: [] }), node('b', 'branch', { rules: [{ left: literal(true), op: 'eq', right: literal(true), edge: 'b-yes' }], fallback: 'b-no' }), tool('yes', 1), tool('no', 2), tool('parallel', 3), node('j', 'join'), node('e', 'end', { output: { a: ref('node', [], 'yes'), b: ref('node', [], 'parallel') } })],
      edges: [edge('s', 'b'), edge('s', 'parallel'), edge('b', 'yes'), edge('b', 'no'), edge('yes', 'j'), edge('no', 'j'), edge('parallel', 'j'), edge('j', 'e')],
    }
    assert.deepEqual(validateGraph(graph, [info]), [])
    const run = store.start('alice', publish(store, graph).id, {}, randomUUID())
    engine.admit(run)
    const result = await until(store, run.id, 'succeeded')
    assert.equal(dispatched.length, 2)
    assert.deepEqual(new Set(dispatched), new Set([1, 3]))
    assert.equal(result.steps.no.status, 'skipped')
    assert.deepEqual(result.steps.b.edges, ['b-yes'])
    assert.deepEqual(result.output, { a: 1, b: 3 })
    const events = store.events(run.id, 0)
    assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index + 1))
  } finally { await engine.close(); store.close() }
})

test('retains approvals in loop iterations across restarts and admits only the initiating member', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'workflow-loop-'))
  const path = join(temp, 'workflow.sqlite')
  let store = new WorkflowStore(path)
  const makeEngine = () => new WorkflowEngine(store, async () => assert.fail('unexpected dispatch'), () => undefined, 2, assert.fail)
  let engine = makeEngine()
  try {
    assert.throws(() => new WorkflowStore(path), /locked/)
    const body = { nodes: [node('s', 'start', { fields: [] }), node('w', 'wait', { message: 'Review', input: { item: ref('item') } }), node('e', 'end', { output: { item: ref('item') } })], edges: [edge('s', 'w'), edge('w', 'e')] }
    const graph = { nodes: [node('s', 'start', { fields: [] }), node('l', 'each', { array: literal([false, 3]), limit: 2, body }), node('e', 'end', { output: { results: ref('node', [], 'l') } })], edges: [edge('s', 'l'), edge('l', 'e')] }
    assert.deepEqual(validateGraph(graph, []), [])
    const run = store.start('alice', publish(store, graph).id, {}, randomUUID())
    engine.admit(run)
    await until(store, run.id, 'waiting')
    assert.throws(() => engine.approve('bob', run.id, 'l/1/w', true), { code: 'WORKFLOW_FORBIDDEN' })
    assert.throws(() => engine.approve('alice', run.id, 'l', true), { code: 'WORKFLOW_CONFLICT' })
    await engine.close(); store.close()
    store = new WorkflowStore(path); engine = makeEngine(); engine.recover()
    engine.approve('alice', run.id, 'l/1/w', true)
    await delay(20)
    assert.equal(store.run(run.id).steps['l/2/w'].status, 'waiting')
    engine.approve('alice', run.id, 'l/1/w', true)
    engine.approve('alice', run.id, 'l/2/w', true)
    const done = await until(store, run.id, 'succeeded')
    assert.deepEqual(done.output, { results: [{ item: false }, { item: 3 }] })
  } finally { await engine.close(); store.close(); await rm(temp, { recursive: true, force: true }) }
})

test('marks a previously dispatched side effect unknown and never replays it after restart', async () => {
  const store = new WorkflowStore(':memory:')
  const graph = newGraph()
  graph.nodes.splice(1, 0, node('t', 'tool', { tool: 'process', args: {} }))
  graph.edges = [edge('start', 't'), edge('t', 'end')]
  const run = store.start('alice', publish(store, graph).id, {}, randomUUID())
  store.commit(run, { key: 't', node: 't', started: Date.now(), status: 'running' })
  const engine = new WorkflowEngine(store, async () => assert.fail('work was repeated'), () => undefined, 1, assert.fail)
  try {
    engine.recover()
    const done = await until(store, run.id, 'interrupted')
    assert.equal(done.steps.t.status, 'interrupted')
  } finally { await engine.close(); store.close() }
})

test('evaluates a repeat condition using the completed iteration and reports the maximum', async () => {
  const store = new WorkflowStore(':memory:')
  const engine = new WorkflowEngine(store, async () => assert.fail('unexpected dispatch'), () => undefined, 1, assert.fail)
  const body = { nodes: [node('s', 'start', { fields: [] }), node('e', 'end', { output: { count: ref('index') } })], edges: [edge('s', 'e')] }
  const graph = limit => ({ nodes: [node('s', 'start', { fields: [] }), node('l', 'repeat', { limit, body, until: { left: ref('result', ['count']), op: 'eq', right: literal(2) } }), node('e', 'end', { output: { results: ref('node', [], 'l') } })], edges: [edge('s', 'l'), edge('l', 'e')] })
  try {
    const success = store.start('alice', publish(store, graph(3)).id, {}, randomUUID())
    engine.admit(success)
    assert.deepEqual((await until(store, success.id, 'succeeded')).output, { results: [{ count: 1 }, { count: 2 }] })
    const failure = store.start('alice', publish(store, graph(1)).id, {}, randomUUID())
    engine.admit(failure)
    assert.match((await until(store, failure.id, 'failed')).steps.l.error, /iteration limit/)
  } finally { await engine.close(); store.close() }
})

test('stops downstream tasks on rejection and waits for in-flight cancellation', async () => {
  const store = new WorkflowStore(':memory:')
  let settled = false
  const engine = new WorkflowEngine(store, async (_actor, _request, signal) => {
    try { await delay(250, undefined, { signal }); return null }
    finally { settled = true }
  }, () => undefined, 1, assert.fail)
  try {
    const graph = { nodes: [node('s', 'start', { fields: [] }), node('w', 'wait', { message: 'Review', input: {} }), node('t', 'tool', { tool: 'process', args: {} }), node('e', 'end', { output: {} })], edges: [edge('s', 'w'), edge('w', 't'), edge('t', 'e')] }
    const version = publish(store, graph)
    const rejected = store.start('alice', version.id, {}, randomUUID())
    engine.admit(rejected)
    await until(store, rejected.id, 'waiting')
    engine.approve('alice', rejected.id, 'w', false)
    assert.equal((await until(store, rejected.id, 'rejected')).steps.t, undefined)
    const cancelled = store.start('alice', version.id, {}, randomUUID())
    engine.admit(cancelled)
    await until(store, cancelled.id, 'waiting')
    engine.approve('alice', cancelled.id, 'w', true)
    await until(store, cancelled.id, 'running')
    engine.cancel('alice', cancelled.id)
    assert.equal((await until(store, cancelled.id, 'cancelled')).steps.t.status, 'cancelled')
    assert.equal(settled, true)
  } finally { await engine.close(); store.close() }
})
