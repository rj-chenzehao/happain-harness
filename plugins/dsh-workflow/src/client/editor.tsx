/** Workflow graph editor and read-only execution canvas. @module */
import { useState, type ReactNode } from 'react'
import { Background, Controls, ReactFlow, MarkerType, Position, type Connection, type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { bindings, json, newGraph, type AgentConfig, type AgentRow, type Binding, type Catalog, type Condition, type Field, type Graph, type GraphNode, type Issue, type Step } from '../model.ts'
import type { Translate } from './locale.ts'
import css from './workflow.module.css'

const nodeKinds = ['tool', 'agent', 'branch', 'join', 'each', 'repeat', 'wait'] as const
const fieldTypes = ['string', 'number', 'boolean', 'object', 'array'] as const
const operations = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'exists'] as const
const nil: Binding = { kind: 'literal', value: null }
const emptyRule: Condition = { left: nil, op: 'exists' }
const inputRef: Binding = { kind: 'ref', source: 'input', path: [] }
const symbol: Record<GraphNode['kind'], string> = { start: '▶', end: '■', tool: '◇', agent: '✦', branch: '⑂', join: '⇥', each: '↻', repeat: '⟳', wait: '◷' }
export const statusIcon: Record<Step['status'] | 'queued', string> = { queued: '◌', running: '◉', waiting: '◷', succeeded: '✓', skipped: '↷', failed: '!', rejected: '×', cancelled: '⊘', interrupted: '!' }

/** Format a work item status with independent text and icon cues. */
export function Status({ value, t }: { value: Step['status'] | 'queued'; t: Translate }) {
  return <span className={css.status} data-status={value}><span aria-hidden>{statusIcon[value]}</span> {t(value)}</span>
}

/** Show a shared preset/model/prompt editor. */
export function AgentFields({ value, change, catalog, t }: { value: AgentConfig; change: (value: AgentConfig) => void; catalog: Catalog; t: Translate }) {
  return <>
    <label>{t('preset')}<select value={value.preset} onChange={event => change({ ...value, preset: event.target.value })}>
      <option value="">{t('select')}</option>{catalog.presets.map(item => <option key={item}>{item}</option>)}
    </select></label>
    <label>{t('model')}<select value={JSON.stringify([value.provider, value.model])} onChange={event => {
      const item = catalog.models.find(model => JSON.stringify([model.provider, model.model]) === event.target.value)
      change({ ...value, provider: item?.provider ?? '', model: item?.model ?? '' })
    }}><option value="">{t('select')}</option>{catalog.models.map(item => <option key={JSON.stringify([item.provider, item.model])} value={JSON.stringify([item.provider, item.model])}>{item.provider} / {item.model}</option>)}</select></label>
    <label>{t('prompt')}<textarea rows={6} value={value.prompt} onChange={event => change({ ...value, prompt: event.target.value })} /></label>
  </>
}

/** Pick default routing from the authenticated Worker's catalog. */
export function defaultAgent(catalog: Catalog): AgentConfig {
  return { preset: catalog.presets[0] ?? '', provider: catalog.models[0]?.provider ?? '', model: catalog.models[0]?.model ?? '', prompt: '' }
}

function newNode(kind: typeof nodeKinds[number], graph: Graph, catalog: Catalog, t: Translate): GraphNode {
  const common = { id: crypto.randomUUID(), name: t(kind), x: 240 + (graph.nodes.length % 3) * 170, y: 200 + Math.floor(graph.nodes.length / 3) * 100 }
  switch (kind) {
    case 'tool': return { ...common, kind, tool: catalog.tools[0]?.id ?? '', args: {} }
    case 'agent': return { ...common, kind, agent: { kind: 'inline', config: defaultAgent(catalog) }, input: {}, output: [] }
    case 'branch': return { ...common, kind, rules: [], fallback: '' }
    case 'join': return { ...common, kind }
    case 'wait': return { ...common, kind, message: t('defaultWait'), input: {} }
    case 'each': case 'repeat': {
      const body = newGraph()
      body.nodes[0]!.name = t('start'); body.nodes[1]!.name = t('end')
      return kind === 'each' ? { ...common, kind, array: inputRef, limit: 10, body } : { ...common, kind, until: { left: { kind: 'ref', source: 'result', path: [] }, op: 'exists' }, limit: 10, body }
    }
  }
}

type MappingValue = Record<string, Binding>
interface EditContext { graph: Graph; node: GraphNode; inLoop: boolean; t: Translate }

function ancestors(graph: Graph, id: string): GraphNode[] {
  const pending = [id]
  const visited = new Set(pending)
  for (const current of pending) for (const edge of graph.edges) {
    if (edge.to !== current || visited.has(edge.from)) continue
    visited.add(edge.from)
    pending.push(edge.from)
  }
  return graph.nodes.filter(node => node.id !== id && visited.has(node.id))
}

function Literal({ value, onChange, t }: { value: Binding & { kind: 'literal' }; onChange(value: Binding): void; t: Translate }) {
  const [text, setText] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  return <label>{t('literal')}<textarea rows={2} value={text ?? JSON.stringify(value.value)} aria-invalid={invalid} onChange={event => {
    setText(event.target.value)
    try {
      onChange({ kind: 'literal', value: json.parse(JSON.parse(event.target.value)) })
      setInvalid(false)
      event.currentTarget.setCustomValidity('')
    } catch (error) {
      if (!(error instanceof Error)) throw error
      setInvalid(true)
      event.currentTarget.setCustomValidity(t('invalidJson'))
    }
  }} />{invalid && <small role="alert">{t('invalidJson')}</small>}</label>
}

function BindingControl({ value, change, context, loopResult }: { value: Binding; change(value: Binding): void; context: EditContext; loopResult?: boolean | undefined }) {
  const { graph, node, inLoop, t } = context
  const sources = ['input', 'node', ...(inLoop ? ['item', 'index'] as const : []), ...(loopResult ? ['result', 'index'] as const : [])] as const
  const before = ancestors(graph, node.id)
  return <div className={css.binding}>
    <select aria-label={t('source')} value={value.kind} onChange={event => change(event.target.value === 'ref' ? inputRef : nil)}><option value="literal">{t('literal')}</option><option value="ref">{t('ref')}</option></select>
    {value.kind === 'literal' ? <Literal value={value} onChange={change} t={t} /> : <>
      <select aria-label={t('source')} value={value.source} onChange={event => change({ ...value, source: event.target.value as typeof value.source, node: undefined, path: [] })}>{sources.map(source => <option key={source} value={source}>{t(source)}</option>)}</select>
      {value.source === 'node' && <select aria-label={t('node')} value={value.node ?? ''} onChange={event => change({ ...value, node: event.target.value })}><option value="">{t('select')}</option>{before.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
      <label>{t('path')}<input value={value.path.join('.')} onChange={event => change({ ...value, path: event.target.value === '' ? [] : event.target.value.split('.') })} /></label>
    </>}
  </div>
}

function Mapping({ title, value, change, context, parameters }: { title: string; value: MappingValue; change(value: MappingValue): void; context: EditContext; parameters?: string[] | undefined }) {
  const { t } = context
  const [next, setNext] = useState('')
  const add = () => {
    if (!next || Object.hasOwn(value, next) || !bindings.safeParse({ [next]: nil }).success) return
    change({ ...value, [next]: nil }); setNext('')
  }
  return <fieldset><legend>{title}</legend>
    {Object.entries(value).map(([key, item]) => <div className={css.group} key={key}>
      <div className={css.row}><strong>{key}</strong><button type="button" onClick={() => change(Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)))}>{t('remove')}</button></div>
      <BindingControl value={item} context={context} change={binding => change({ ...value, [key]: binding })} />
    </div>)}
    <div className={css.row}>
      {parameters ? <select aria-label={t('field')} value={next} onChange={event => setNext(event.target.value)}><option value="">{t('select')}</option>{parameters.filter(key => !Object.hasOwn(value, key)).map(key => <option key={key}>{key}</option>)}</select> : <input aria-label={t('field')} placeholder={t('field')} value={next} onChange={event => setNext(event.target.value)} />}
      <button type="button" onClick={add} disabled={!next}>{t('add')}</button>
    </div>
  </fieldset>
}

function Fields({ title, value, change, t }: { title: string; value: Field[]; change(value: Field[]): void; t: Translate }) {
  const update = (index: number, item: Field) => change(value.map((field, pos) => pos === index ? item : field))
  return <fieldset><legend>{title}</legend>{value.map((field, index) => <div className={css.group} key={index}>
    <label>{t('field')}<input value={field.name} onChange={event => update(index, { ...field, name: event.target.value })} /></label>
    <div className={css.row}><select aria-label={t('type')} value={field.type} onChange={event => update(index, { ...field, type: event.target.value as Field['type'] })}>{fieldTypes.map(type => <option key={type}>{type}</option>)}</select>
      <label className={css.check}><input type="checkbox" checked={field.required} onChange={event => update(index, { ...field, required: event.target.checked })} />{t('required')}</label>
      <button type="button" onClick={() => change(value.filter((_, pos) => pos !== index))}>{t('remove')}</button></div>
  </div>)}<button type="button" onClick={() => change([...value, { name: 'field_' + (value.length + 1), type: 'string', required: true }])}>{t('add')}</button></fieldset>
}

function Rule({ value, change, context, loopResult }: { value: Condition; change(value: Condition): void; context: EditContext; loopResult?: boolean }) {
  const { t } = context
  return <><span>{t('left')}</span><BindingControl value={value.left} change={left => change({ ...value, left })} context={context} loopResult={loopResult} />
    <label>{t('operator')}<select value={value.op} onChange={event => change({ ...value, op: event.target.value as Condition['op'], right: value.right ?? nil })}>{operations.map(op => <option key={op} value={op}>{t(op)}</option>)}</select></label>
    {value.op !== 'exists' && <><span>{t('right')}</span><BindingControl value={value.right ?? nil} change={right => change({ ...value, right })} context={context} loopResult={loopResult} /></>}
  </>
}

function Config({ context, catalog, agents, change, openLoop }: { context: EditContext; catalog: Catalog; agents: AgentRow[]; change(node: GraphNode): void; openLoop(): void }) {
  const { graph, node, t } = context
  switch (node.kind) {
    case 'start': return <Fields title={t('fields')} value={node.fields} change={fields => change({ ...node, fields })} t={t} />
    case 'end': return <Mapping title={t('outputMapping')} value={node.output} change={output => change({ ...node, output })} context={context} />
    case 'tool': {
      const tool = catalog.tools.find(tool => tool.id === node.tool)
      const properties = tool?.parameters.properties
      return <><label>{t('selectedTool')}<select value={node.tool} onChange={event => change({ ...node, tool: event.target.value, args: {} })}><option value="">{t('select')}</option>{catalog.tools.map(tool => <option key={tool.id}>{tool.id}</option>)}</select></label>
        {tool && <p>{tool.description}</p>}
        <Mapping title={t('mapping')} value={node.args} change={args => change({ ...node, args })} context={context} parameters={properties && typeof properties === 'object' && !Array.isArray(properties) ? Object.keys(properties) : undefined} /></>
    }
    case 'agent': return <><select aria-label={t('type')} value={node.agent.kind} onChange={event => change({ ...node, agent: event.target.value === 'saved' ? { kind: 'saved', id: '' } : { kind: 'inline', config: defaultAgent(catalog) } })}>
      <option value="inline">{t('inline')}</option><option value="saved">{t('savedAgent')}</option></select>
      {node.agent.kind === 'inline' ? <AgentFields value={node.agent.config} change={config => change({ ...node, agent: { kind: 'inline', config } })} catalog={catalog} t={t} /> :
        <label>{t('savedAgent')}<select value={node.agent.id} onChange={event => change({ ...node, agent: { kind: 'saved', id: event.target.value } })}><option value="">{t('select')}</option>{agents.filter(agent => !agent.archived).map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>}
      <Mapping title={t('mapping')} value={node.input} change={input => change({ ...node, input })} context={context} />
      <Fields title={t('outputs')} value={node.output} change={output => change({ ...node, output })} t={t} /></>
    case 'wait': return <><label>{t('message')}<textarea value={node.message} onChange={event => change({ ...node, message: event.target.value })} /></label><Mapping title={t('mapping')} value={node.input} change={input => change({ ...node, input })} context={context} /></>
    case 'branch': {
      const edges = graph.edges.filter(edge => edge.from === node.id)
      const select = (value: string, onChange: (value: string) => void) => <select value={value} onChange={event => onChange(event.target.value)}><option value="">{t('select')}</option>{edges.map(edge => <option key={edge.id} value={edge.id}>{graph.nodes.find(node => node.id === edge.to)?.name}</option>)}</select>
      return <><label>{t('fallback')}{select(node.fallback, fallback => change({ ...node, fallback }))}</label><fieldset><legend>{t('rules')}</legend>
        {node.rules.map((rule, index) => {
          const update = (value: typeof rule) => change({ ...node, rules: node.rules.map((item, pos) => pos === index ? value : item) })
          const move = (to: number) => {
            const list = [...node.rules]; const adjacent = list[to]
            if (adjacent) { list[index] = adjacent; list[to] = rule; change({ ...node, rules: list }) }
          }
          return <div className={css.group} key={index}><label>{t('edge')}{select(rule.edge, edge => update({ ...rule, edge }))}</label>
            <Rule value={rule} change={value => update({ ...value, edge: rule.edge })} context={context} />
            <div className={css.row}><button type="button" disabled={index === 0} onClick={() => move(index - 1)}>{t('up')}</button><button type="button" disabled={index === node.rules.length - 1} onClick={() => move(index + 1)}>{t('down')}</button><button type="button" onClick={() => change({ ...node, rules: node.rules.filter((_, pos) => index !== pos) })}>{t('remove')}</button></div>
          </div>
        })}<button type="button" onClick={() => change({ ...node, rules: [...node.rules, { ...emptyRule, edge: '' }] })}>{t('add')}</button></fieldset></>
    }
    case 'each':
    case 'repeat': return <><label>{t('loopLimit')}<input type="number" min="1" max="100" value={node.limit} onChange={event => change({ ...node, limit: Number(event.target.value) })} /></label>
      {node.kind === 'each' ? <fieldset><legend>{t('array')}</legend><BindingControl value={node.array} change={array => change({ ...node, array })} context={context} /></fieldset> : <Rule value={node.until} change={until => change({ ...node, until })} context={context} loopResult />}
      <button type="button" onClick={openLoop}>{t('loopBody')}</button></>
    case 'join': return null
  }
}

/** Draw live or stored graph state using the same node geometry. */
export function Canvas({ graph, selected, choose, issues = [], steps, change, t }: {
  graph: Graph; selected: string; choose(id: string): void; issues?: Issue[]; steps?: Record<string, Step>; change?: (graph: Graph) => void; t: Translate
}) {
  const nodes: Node<{ label: ReactNode }>[] = graph.nodes.map(node => ({
    id: node.id, position: { x: node.x, y: node.y }, selected: node.id === selected, className: css.flowNode ?? '',
    sourcePosition: Position.Right, targetPosition: Position.Left,
    data: { label: <div data-status={steps?.[node.id]?.status} className={css.nodeLabel}>
      <span aria-hidden className={css.nodeSymbol}>{symbol[node.kind]}</span><div><strong>{node.name}</strong><small>{steps?.[node.id] ? <Status value={steps[node.id]!.status} t={t} /> : t(node.kind)}</small></div>{issues.some(issue => issue.node === node.id) && <span aria-label={t('issues')}>!</span>}
    </div> },
  }))
  const edges: Edge[] = graph.edges.map(edge => {
    const active = steps?.[edge.from]?.edges?.includes(edge.id) && steps[edge.from]?.status === 'succeeded'
    const from = graph.nodes.find(node => node.id === edge.from)
    const error = issues.some(issue => issue.edge === edge.id)
    return { id: edge.id, source: edge.from, target: edge.to, markerEnd: { type: MarkerType.ArrowClosed }, ...(error || active ? { style: { stroke: error ? '#bc5154' : '#269676', strokeWidth: 2.5 } } : {}), ...(from?.kind === 'branch' && from.fallback === edge.id ? { label: t('fallback') } : {}) }
  })
  const connect = (connection: Connection) => {
    if (!change || connection.source === connection.target || graph.edges.some(edge => edge.from === connection.source && edge.to === connection.target)) return
    change({ ...graph, edges: [...graph.edges, { id: crypto.randomUUID(), from: connection.source, to: connection.target }] })
  }
  return <div className={css.canvas}>
    <ReactFlow nodes={nodes} edges={edges} fitView minZoom={0.25} maxZoom={2} nodesDraggable={Boolean(change)} nodesConnectable={Boolean(change)} deleteKeyCode={null} onNodeClick={(_, node) => choose(node.id)} onSelectionChange={({ nodes }) => { if (nodes[0]) choose(nodes[0].id) }} onConnect={connect}
      onNodesChange={changes => {
        if (!change) return
        const positions = new Map(changes.flatMap(item => item.type === 'position' && item.position ? [[item.id, item.position] as const] : []))
        if (positions.size) change({ ...graph, nodes: graph.nodes.map(node => ({ ...node, ...positions.get(node.id) })) })
      }} proOptions={{ hideAttribution: true }}><Background gap={20} /><Controls showInteractive={false} /></ReactFlow>
  </div>
}

/** Edit a root graph or one level of loop contents. */
export function Editor({ graph, change, catalog, agents, t, issues }: { graph: Graph; change(graph: Graph): void; catalog: Catalog; agents: AgentRow[]; t: Translate; issues: Issue[] }) {
  const [loop, setLoop] = useState('')
  const [selected, choose] = useState('')
  const [target, setTarget] = useState('')
  const owner = graph.nodes.find(node => node.id === loop && (node.kind === 'each' || node.kind === 'repeat'))
  const active = owner && (owner.kind === 'each' || owner.kind === 'repeat') ? owner.body : graph
  const current = active.nodes.find(node => node.id === selected)
  const visibleIssues = issues.filter(issue => (issue.parent ?? '') === loop)
  const update = (value: Graph) => {
    if (!owner) { change(value); return }
    const nodes = value.nodes.filter(node => node.kind !== 'each' && node.kind !== 'repeat')
    change({ ...graph, nodes: graph.nodes.map(node => node.id === owner.id && (node.kind === 'each' || node.kind === 'repeat') ? { ...node, body: { nodes, edges: value.edges } } : node) })
  }
  const choices = active.nodes.filter(node => node.id !== selected && !active.edges.some(edge => edge.from === selected && edge.to === node.id))
  const select = (id: string) => { choose(id); if (selected !== id) setTarget('') }
  return <>
    {issues.length > 0 && <details className={css.issues} open><summary>{t('issues')} · {issues.length}</summary>{issues.map((issue, index) => <button type="button" key={index} onClick={() => { setLoop(issue.parent ?? ''); select(issue.node ?? '') }}>{issue.message}</button>)}</details>}
    <div className={css.editor} data-config={Boolean(current)}>
      <div className={css.stage}>
        {owner && <div className={css.row}><button type="button" onClick={() => { setLoop(''); select(owner.id) }}>{t('back')}</button><strong>{owner.name}</strong></div>}
        <details className={css.palette} open><summary>{t('addNode')}</summary><div>{nodeKinds.filter(kind => !owner || kind !== 'each' && kind !== 'repeat').map(kind => <button type="button" key={kind} onClick={() => {
          const node = newNode(kind, active, catalog, t)
          update({ ...active, nodes: [...active.nodes, node] }); select(node.id)
        }}><span aria-hidden>{symbol[kind]}</span> {t(kind)}</button>)}</div></details>
        <Canvas key={loop} graph={active} selected={selected} choose={select} change={update} issues={visibleIssues} t={t} />
      </div>
      {current && <aside className={css.inspector}><div className={css.row}><h3>{t('config')}</h3><button type="button" onClick={() => select('')}>{t('close')}</button></div>
        <label>{t('name')}<input value={current.name} onChange={event => update({ ...active, nodes: active.nodes.map(node => node.id === current.id ? { ...node, name: event.target.value } : node) })} /></label>
        <Config key={loop + '/' + current.id} context={{ graph: active, node: current, inLoop: Boolean(owner), t }} catalog={catalog} agents={agents} change={value => update({ ...active, nodes: active.nodes.map(node => node.id === value.id ? value : node) })} openLoop={() => { setLoop(current.id); select('') }} />
        <fieldset><legend>{t('connections')}</legend>{active.edges.filter(edge => edge.from === selected || edge.to === selected).map(edge => <div className={css.row} key={edge.id}><span>{active.nodes.find(node => node.id === edge.from)?.name} → {active.nodes.find(node => node.id === edge.to)?.name}</span><button type="button" onClick={() => update({ ...active, edges: active.edges.filter(item => item.id !== edge.id) })}>{t('remove')}</button></div>)}
          {current.kind !== 'end' && <div className={css.row}><select aria-label={t('target')} value={target} onChange={event => setTarget(event.target.value)}><option value="">{t('target')}</option>{choices.filter(node => node.kind !== 'start').map(node => <option key={node.id} value={node.id}>{node.name}</option>)}</select><button type="button" disabled={!target} onClick={() => { update({ ...active, edges: [...active.edges, { id: crypto.randomUUID(), from: selected, to: target }] }); setTarget('') }}>{t('connect')}</button></div>}
        </fieldset>
        {current.kind !== 'start' && current.kind !== 'end' && <button type="button" onClick={() => { update({ nodes: active.nodes.filter(node => node.id !== selected), edges: active.edges.filter(edge => edge.from !== selected && edge.to !== selected) }); select('') }}>{t('remove')}</button>}
      </aside>}
    </div>
  </>
}
