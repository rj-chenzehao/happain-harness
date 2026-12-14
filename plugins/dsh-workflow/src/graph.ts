/** Validate dependency graphs and resolve JSON inputs without evaluating code. @module */
import Ajv from 'ajv'
import type { Binding, Condition, Field, Graph, GraphNode, Issue, Json, ToolInfo, Values } from './model.ts'

const ajv = new Ajv({ allErrors: true, strict: false, ownProperties: true })

/** A graph is compiled per revision or run, including its inverse edges and order. */
export function topology(graph: Graph) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const incoming = new Map(graph.nodes.map(node => [node.id, [] as Graph['edges']]))
  const outgoing = new Map(graph.nodes.map(node => [node.id, [] as Graph['edges']]))
  for (const edge of graph.edges) {
    incoming.get(edge.to)?.push(edge)
    outgoing.get(edge.from)?.push(edge)
  }
  const ready = graph.nodes.filter(node => incoming.get(node.id)?.length === 0)
  const degrees = new Map([...incoming].map(([id, edges]) => [id, edges.length]))
  for (const node of ready) {
    for (const edge of outgoing.get(node.id) ?? []) {
      const degree = degrees.get(edge.to)
      const next = nodes.get(edge.to)
      if (degree === undefined || next === undefined) continue
      degrees.set(edge.to, degree - 1)
      if (degree === 1) ready.push(next)
    }
  }
  return { incoming, outgoing, ordered: ready }
}

/** JSON values visible to a node in its current graph or loop iteration. */
export interface Environment { input: Values; outputs: ReadonlyMap<string, Json>; item?: Json | undefined; index?: number; result?: Json }

/** Resolve only own JSON properties. A skipped branch produces an absent value. */
export function resolve(binding: Binding, env: Environment): Json | undefined {
  if (binding.kind === 'literal') return binding.value
  let value = binding.source === 'node' ? env.outputs.get(binding.node ?? '') : env[binding.source]
  for (const segment of binding.path) {
    if (value === undefined || value === null || typeof value !== 'object' || !Object.hasOwn(value, segment)) return undefined
    value = Array.isArray(value) ? value[Number(segment)] : value[segment]
  }
  return value
}

/** Omit absent fields from mappings so required fields can be diagnosed by the receiver. */
export function resolveMapping(mapping: Record<string, Binding>, env: Environment): Values {
  return Object.fromEntries(Object.entries(mapping).flatMap(([key, binding]) => {
    const value = resolve(binding, env)
    return value === undefined ? [] : [[key, value]]
  }))
}

/** Apply deterministic JSON comparisons. Ordering accepts numeric operands. */
export function matches(condition: Condition, env: Environment): boolean {
  const left = resolve(condition.left, env)
  const right = condition.right === undefined ? undefined : resolve(condition.right, env)
  if (condition.op === 'exists') return left !== undefined
  if (left === undefined || right === undefined) return false
  if (condition.op === 'eq' || condition.op === 'ne') {
    const equal = canonical(left) === canonical(right)
    return condition.op === 'eq' ? equal : !equal
  }
  if (typeof left !== 'number' || typeof right !== 'number') return false
  switch (condition.op) {
    case 'gt': return left > right
    case 'gte': return left >= right
    case 'lt': return left < right
    case 'lte': return left <= right
  }
}

/** Serialize semantic JSON with stable object key ordering. */
export function canonical(value: Json): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, value]) => JSON.stringify(key) + ':' + canonical(value)).join(',') + '}'
  }
  return JSON.stringify(value)
}

/** Validate configured input/output fields and report the offending field. */
export function fieldIssue(fields: Field[], input: Values): string | undefined {
  for (const field of fields) {
    const value = Object.hasOwn(input, field.name) ? input[field.name] : undefined
    if (value === undefined) {
      if (field.required) return 'Missing required field ' + field.name
      continue
    }
    const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
    if (kind !== field.type) return 'Invalid type for ' + field.name + ' (expected ' + field.type + ')'
  }
  const extra = Object.keys(input).find(name => !fields.some(field => field.name === name))
  return extra === undefined ? undefined : 'Unknown field ' + extra
}

/** Validate actual tool arguments against the administrator-owned parameter schema. */
export function toolIssue(tool: ToolInfo, args: Values): string | undefined {
  const validate = ajv.compile(tool.parameters)
  if (!validate(args)) return ajv.errorsText(validate.errors)
}

function unique<T>(items: T[]): boolean { return new Set(items).size === items.length }

/** Check graph topology, scoped references, tooling, and loop bodies before publication. */
export function validateGraph(graph: Graph, tools: ToolInfo[], parent?: string): Issue[] {
  const issues: Issue[] = []
  const { ordered, incoming, outgoing } = topology(graph)
  const starts = graph.nodes.filter(node => node.kind === 'start')
  const ends = graph.nodes.filter(node => node.kind === 'end')
  const ids = new Set(graph.nodes.map(node => node.id))
  const report = (message: string, node?: string, edge?: string) => issues.push({ message, node, edge, parent })
  if (starts.length !== 1 || ends.length !== 1) report('A graph needs exactly one start and one end')
  if (ids.size !== graph.nodes.length || !unique(graph.edges.map(edge => edge.id))) report('Node and edge IDs must be unique')
  if (!unique(graph.edges.map(edge => edge.from + '/' + edge.to))) report('Duplicate connection')
  for (const edge of graph.edges) if (!ids.has(edge.from) || !ids.has(edge.to)) report('Connection has a missing endpoint', undefined, edge.id)
  if (ordered.length !== graph.nodes.length) report('Connections contain a cycle')
  const ancestors = new Map<string, Set<string>>()
  for (const node of ordered) {
    const previous = new Set<string>()
    for (const edge of incoming.get(node.id) ?? []) {
      previous.add(edge.from)
      for (const id of ancestors.get(edge.from) ?? []) previous.add(id)
    }
    ancestors.set(node.id, previous)
  }
  for (const node of graph.nodes) {
    const edges = outgoing.get(node.id) ?? []
    const previous = ancestors.get(node.id)
    if (node.kind === 'start' && (incoming.get(node.id)?.length ?? 0) > 0) report('Start cannot have an incoming connection', node.id)
    if (node.kind === 'end' && edges.length > 0) report('End cannot have an outgoing connection', node.id)
    if (node.kind !== 'start' && (!starts[0] || !previous?.has(starts[0].id))) report('Node is unreachable from start', node.id)
    if (node.kind !== 'end' && (!ends[0] || !ancestors.get(ends[0].id)?.has(node.id))) report('Node does not lead to end', node.id)
    const check = (bindings: Binding[], result = false) => {
      for (const binding of bindings) {
        if (binding.kind !== 'ref') continue
        if (binding.source === 'node' && (!binding.node || !previous?.has(binding.node))) report('Select an upstream node for this reference', node.id)
        if (binding.source === 'result' && !result) report('The loop result is only available in the loop condition', node.id)
        if ((binding.source === 'item' || binding.source === 'index') && !parent && !result) report('Loop variables are only available in a loop', node.id)
        if (binding.source === 'input' && binding.path.length && starts[0] && !starts[0].fields.some(field => field.name === binding.path[0])) report('Unknown input field: ' + binding.path[0], node.id)
      }
    }
    const rule = (condition: Condition, result = false) => {
      if (condition.op !== 'exists' && !condition.right) report('Comparison needs a right operand', node.id)
      check(condition.right ? [condition.left, condition.right] : [condition.left], result)
    }
    switch (node.kind) {
      case 'start':
        if (!unique(node.fields.map(field => field.name))) report('Duplicate input field', node.id)
        break
      case 'end': check(Object.values(node.output)); break
      case 'wait': check(Object.values(node.input)); break
      case 'agent':
        check(Object.values(node.input))
        if (!unique(node.output.map(field => field.name))) report('Duplicate output field', node.id)
        break
      case 'tool': {
        check(Object.values(node.args))
        const tool = tools.find(tool => tool.id === node.tool)
        if (!tool) { report('Tool is unavailable: ' + node.tool, node.id); break }
        const required = tool.parameters.required
        if (Array.isArray(required)) for (const key of required) {
          if (typeof key === 'string' && !Object.hasOwn(node.args, key)) report('Missing tool argument: ' + key, node.id)
        }
        if (Object.values(node.args).every(binding => binding.kind === 'literal')) {
          const invalid = toolIssue(tool, resolveMapping(node.args, { input: {}, outputs: new Map() }))
          if (invalid) report(invalid, node.id)
        }
        break
      }
      case 'branch': {
        const selected = [...node.rules.map(rule => rule.edge), node.fallback]
        if (!unique(selected) || selected.length !== edges.length || selected.some(id => !edges.some(edge => edge.id === id))) report('Assign each outgoing connection to a rule or the default branch', node.id)
        node.rules.forEach(condition => rule(condition))
        break
      }
      case 'each':
      case 'repeat':
        if (node.kind === 'each') check([node.array])
        else rule(node.until, true)
        issues.push(...validateGraph({ ...node.body, nodes: node.body.nodes.map(child => child.kind === 'start' ? { ...child, fields: starts[0]?.fields ?? [] } : child) }, tools, node.id))
        break
    }
  }
  return issues
}

/** Return the graph entry's form definition. */
export function entryFields(graph: Graph): Field[] {
  const entry = graph.nodes.find(node => node.kind === 'start')
  return entry?.kind === 'start' ? entry.fields : []
}

/** Visit every node, including the direct contents of loop canvases. */
export function allNodes(graph: Graph): GraphNode[] {
  return graph.nodes.flatMap(node => node.kind === 'each' || node.kind === 'repeat' ? [node, ...node.body.nodes] : [node])
}
