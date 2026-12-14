/** Shared workflow catalog, configuration, and execution pages. @module */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { newGraph, values, type AgentRow, type Catalog, type Draft, type Field, type Issue, type Json, type Run, type RunEvent, type RunSummary, type Step, type Values, type Version, type Workflow } from '../model.ts'
import { ApiError, base, request } from './api.ts'
import { AgentFields, Canvas, defaultAgent, Editor, Status } from './editor.tsx'
import type { Translate } from './locale.ts'
import css from './workflow.module.css'

type Data = { catalog: Catalog & { actor: string }; workflows: Workflow[]; agents: AgentRow[]; runs: RunSummary[] }
type View = { kind: 'list' | 'runs' | 'agents' } | { kind: 'edit' | 'run'; id: string }
const emptyCatalog = { tools: [], presets: [], models: [] }
const active = (run: RunSummary) => ['queued', 'running', 'waiting'].includes(run.status)
const date = (time: number) => new Date(time).toLocaleString()
const errorText = (error: unknown, t: Translate) => error instanceof Error ? error.message : t('failedLoad')

/** Workflow shell panel, preserving edits when saving or validation fails. */
export function WorkflowPage({ t }: { t: Translate }) {
  const [view, setView] = useState<View>({ kind: 'list' })
  const [data, setData] = useState<Data>()
  const [reload, setReload] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [editingAgent, setEditingAgent] = useState<AgentRow | 'new'>()
  const refresh = () => setReload(value => value + 1)
  useEffect(() => {
    const abort = new AbortController()
    const signal = abort.signal
    setError('')
    void Promise.all([
      request<Data['catalog']>('/catalog', 'GET', undefined, signal), request<Workflow[]>('/workflows', 'GET', undefined, signal),
      request<AgentRow[]>('/agents', 'GET', undefined, signal), request<RunSummary[]>('/runs', 'GET', undefined, signal),
    ]).then(([catalog, workflows, agents, runs]) => setData({ catalog, workflows, agents, runs }), error => {
      if (!signal.aborted) setError(errorText(error, t))
    })
    return () => abort.abort()
  }, [reload, t])
  const open = (kind: View['kind'], id?: string) => {
    setError('')
    if (kind === 'edit' || kind === 'run') { if (id) setView({ kind, id }); return }
    setView({ kind }); refresh()
  }
  const create = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const graph = newGraph()
      graph.nodes[0]!.name = t('start'); graph.nodes[1]!.name = t('end')
      const row = await request<Workflow>('/workflows', 'POST', { name, description: '', graph })
      setCreating(false); setName(''); open('edit', row.id); refresh()
    } catch (error) { setError(errorText(error, t)) }
    finally { setBusy(false) }
  }
  const workflows = data?.workflows.filter(item => (item.name + ' ' + item.description).toLocaleLowerCase().includes(search.toLocaleLowerCase())) ?? []
  const catalog = data?.catalog ?? emptyCatalog
  return <section className={css.page}>
    <header className={css.header}><div><h1>{t('panel')}</h1></div><nav aria-label={t('panel')}>
      <button type="button" aria-current={view.kind === 'list' || view.kind === 'edit' ? 'page' : undefined} onClick={() => open('list')}>{t('panel')}</button>
      <button type="button" aria-current={view.kind === 'runs' || view.kind === 'run' ? 'page' : undefined} onClick={() => open('runs')}>{t('runs')}</button>
      <button type="button" aria-current={view.kind === 'agents' ? 'page' : undefined} onClick={() => open('agents')}>{t('agents')}</button>
    </nav></header>
    {error && <div role="alert" className={css.notice}>{error} <button type="button" onClick={refresh}>{t('reload')}</button></div>}
    {!data && !error && <p role="status">{t('loading')}</p>}
    {data && view.kind === 'list' && <>
      <div className={css.toolbar}><input aria-label={t('search')} type="search" placeholder={t('search')} value={search} onChange={event => setSearch(event.target.value)} /><button type="button" className={css.primary} onClick={() => setCreating(true)}>{t('create')}</button></div>
      {!workflows.length && <p className={css.empty}>{t('empty')}</p>}
      <div className={css.cards}>{workflows.map(row => <article className={css.card} key={row.id}>
        <div className={css.row}><button type="button" className={css.cardTitle} onClick={() => open('edit', row.id)}>{row.name}</button><span className={css.flag}>{t(row.archived ? 'archived' : row.published ? 'published' : 'draft')}</span></div>
        {row.description && <p>{row.description}</p>}
        <dl><div><dt>{t('nodes')}</dt><dd>{row.graph.nodes.length}</dd></div><div><dt>{t('editor')}</dt><dd>{row.editor}</dd></div></dl>
        <div className={css.cardFoot}><span>{t('recent')}</span>{row.latest ? <button type="button" onClick={() => open('run', row.latest?.id)}><Status value={row.latest.status} t={t} /></button> : <span>{t('none')}</span>}</div>
      </article>)}</div>
    </>}
    {view.kind === 'edit' && data && <WorkflowEditor key={view.id} id={view.id} data={data} back={() => open('list')} openRun={id => open('run', id)} t={t} />}
    {view.kind === 'run' && data && <RunPage key={view.id} id={view.id} actor={data.catalog.actor} back={() => open('runs')} openRun={id => open('run', id)} t={t} />}
    {data && view.kind === 'runs' && <><div className={css.toolbar}><h2>{t('runs')}</h2><button type="button" onClick={refresh}>{t('reload')}</button></div>
      {!data.runs.length && <p className={css.empty}>{t('emptyRuns')}</p>}
      <div className={css.list}>{data.runs.map(run => <button type="button" className={css.listRow} key={run.id} onClick={() => open('run', run.id)}><strong>{run.name}</strong><Status value={run.status} t={t} /><span>{run.owner}</span><time>{date(run.created)}</time></button>)}</div>
    </>}
    {data && view.kind === 'agents' && <><div className={css.toolbar}><h2>{t('agents')}</h2><button type="button" className={css.primary} onClick={() => setEditingAgent('new')}>{t('agentNew')}</button></div>
      {!data.agents.length && <p className={css.empty}>{t('emptyAgents')}</p>}
      <div className={css.cards}>{data.agents.map(agent => {
        const linked = data.workflows.filter(workflow => workflow.graph.nodes.some(node => node.kind === 'agent' && node.agent.kind === 'saved' && node.agent.id === agent.id || (node.kind === 'each' || node.kind === 'repeat') && node.body.nodes.some(child => child.kind === 'agent' && child.agent.kind === 'saved' && child.agent.id === agent.id)))
        return <article className={css.card} key={agent.id}><div className={css.row}><button type="button" className={css.cardTitle} disabled={agent.archived} onClick={() => setEditingAgent(agent)}>{agent.name}</button>{agent.archived && <span>{t('archived')}</span>}</div>
          <p>{agent.preset} · {agent.provider} / {agent.model}</p><p>{t('linked')} {linked.length ? linked.map(row => row.name).join(', ') : t('none')}</p></article>
      })}</div>
    </>}
    {creating && <Dialog close={() => setCreating(false)} title={t('create')} t={t}><form onSubmit={event => void create(event)}><label>{t('name')}<input autoFocus required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label>
      {error && <p role="alert">{error}</p>}<button className={css.primary} type="submit" disabled={busy}>{t('create')}</button></form></Dialog>}
    {editingAgent && data && <AgentDialog row={editingAgent === 'new' ? undefined : editingAgent} actor={data.catalog.actor} catalog={catalog} close={() => setEditingAgent(undefined)} saved={() => { setEditingAgent(undefined); refresh() }} t={t} />}
  </section>
}

function Dialog({ title, close, t, children }: { title: string; close(): void; t: Translate; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className={css.dialog} aria-label={title} onCancel={event => { event.preventDefault(); close() }} onClick={event => { if (event.target === event.currentTarget) close() }}><div className={css.dialogBody}>
    <div className={css.row}><h2>{title}</h2><button type="button" onClick={close}>{t('close')}</button></div>{children}
  </div></dialog>
}

function AgentDialog({ row, actor, catalog, close, saved, t }: { row?: AgentRow | undefined; actor: string; catalog: Catalog; close(): void; saved(): void; t: Translate }) {
  const [value, change] = useState(row ?? { ...defaultAgent(catalog), name: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async (archive: boolean) => {
    setBusy(true); setError('')
    try {
      if (archive && row) await request('/agents/' + row.id + '/archive', 'POST')
      else await request(row ? '/agents/' + row.id : '/agents', row ? 'PUT' : 'POST', value)
      saved()
    } catch (error) { setError(errorText(error, t)) }
    finally { setBusy(false) }
  }
  return <Dialog title={row?.name ?? t('agentNew')} close={close} t={t}><form onSubmit={event => { event.preventDefault(); void save(false) }}>
    <label>{t('name')}<input required value={value.name} onChange={event => change({ ...value, name: event.target.value })} /></label>
    <AgentFields value={value} change={config => change({ ...value, ...config })} catalog={catalog} t={t} />
    {error && <p role="alert">{error}</p>}<div className={css.row}><button type="submit" className={css.primary} disabled={busy}>{t('saveAgent')}</button>
      {row?.owner === actor && <button type="button" disabled={busy} onClick={() => { if (window.confirm(t('confirmArchive'))) void save(true) }}>{t('archive')}</button>}</div>
  </form></Dialog>
}

function WorkflowEditor({ id, data, back, openRun, t }: { id: string; data: Data; back(): void; openRun(id: string): void; t: Translate }) {
  const [row, setRow] = useState<Workflow>()
  const [draft, setDraft] = useState<Draft>()
  const [issues, setIssues] = useState<Issue[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState<Version>()
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    void request<Workflow>('/workflows/' + id, 'GET', undefined, abort.signal).then(row => {
      setRow(row); setDraft({ name: row.name, description: row.description, graph: row.graph }); setError(''); setIssues([])
    }, error => { if (!abort.signal.aborted) setError(errorText(error, t)) })
    return () => abort.abort()
  }, [id, t, epoch])
  const dirty = row && draft && JSON.stringify([row.name, row.description, row.graph]) !== JSON.stringify([draft.name, draft.description, draft.graph])
  const action = async (kind: 'save' | 'validate' | 'publish' | 'run' | 'archive') => {
    if (!row || !draft || busy) return
    setBusy(true); setError(''); setNotice(''); setIssues([])
    try {
      if (kind === 'validate') {
        const result = await request<Issue[]>('/workflows/validate', 'POST', draft)
        setIssues(result); if (!result.length) setNotice(t('valid'))
      } else if (kind === 'run') {
        if (row.published) setVersion(await request<Version>('/versions/' + row.published))
      } else if (kind === 'archive') {
        if (window.confirm(t('confirmArchive'))) setRow(await request<Workflow>('/workflows/' + id + '/archive', 'POST'))
      } else {
        const saved = dirty ? await request<Workflow>('/workflows/' + id, 'PUT', { ...draft, revision: row.revision }) : row
        setRow(saved)
        if (kind === 'publish') {
          const version = await request<Version>('/workflows/' + id + '/publish', 'POST', { revision: saved.revision })
          setRow({ ...saved, published: version.id }); setNotice(t('published'))
        } else setNotice(t('saved'))
      }
    } catch (error) { setError(errorText(error, t)); if (error instanceof ApiError) setIssues(error.issues) }
    finally { setBusy(false) }
  }
  return <><div className={css.toolbar}><button type="button" onClick={back}>{t('back')}</button><h2>{row?.name}</h2><div className={css.actions}>
    {row && !row.archived && <><button type="button" disabled={busy} onClick={() => void action('validate')}>{t('validate')}</button><button type="button" disabled={busy || !dirty} onClick={() => void action('save')}>{t('save')}</button>
      <button type="button" disabled={busy} onClick={() => void action('publish')}>{t('publish')}</button><button type="button" disabled={busy || !row.published} onClick={() => void action('run')} className={css.primary}>{t('run')}</button>
      {row.owner === data.catalog.actor && <button type="button" disabled={busy} onClick={() => void action('archive')}>{t('archive')}</button>}</>}
  </div></div>
    {error && <div className={css.notice} role="alert">{error} <button type="button" onClick={() => { if (!dirty || window.confirm(t('newer'))) setEpoch(value => value + 1) }}>{t('reload')}</button></div>}
    {notice && <small role="status">{notice}</small>}
    {row && draft && (row.archived ? <><span>{t('archived')}</span><Canvas graph={row.graph} selected="" choose={() => undefined} t={t} /></> : <>
      <div className={css.metadata}><label>{t('name')}<input disabled={busy} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label><label>{t('description')}<input disabled={busy} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label></div>
      <div inert={busy}><Editor graph={draft.graph} change={graph => setDraft(previous => previous && { ...previous, graph })} t={t} catalog={data.catalog} agents={data.agents} issues={issues} /></div>
    </>)}
    {version && <Launch version={version} close={() => setVersion(undefined)} openRun={openRun} t={t} />}
  </>
}

function Launch({ version, initial, close, openRun, t }: { version: Version; initial?: Values; close(): void; openRun(id: string): void; t: Translate }) {
  const [inputs, setInputs] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(initial ?? {}).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])))
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const attempt = useRef<{ body: string; key: string } | null>(null)
  const fields = version.graph.nodes.flatMap(node => node.kind === 'start' ? node.fields : [])
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const value = Object.fromEntries(fields.flatMap(field => {
        if (!Object.hasOwn(inputs, field.name)) return []
        const text = inputs[field.name] ?? ''
        if (!field.required && text === '' && field.type !== 'string') return []
        return [[field.name, field.type === 'string' ? text : JSON.parse(text)]]
      }))
      const body = { versionId: version.id, input: values.parse(value), files: await Promise.all(files.map(async file => ({ name: file.name, content: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }))) }
      const fingerprint = JSON.stringify(body)
      if (attempt.current?.body !== fingerprint) attempt.current = { body: fingerprint, key: crypto.randomUUID() }
      const run = await request<Run>('/runs', 'POST', { ...body, request: attempt.current.key })
      close(); openRun(run.id)
    } catch (error) { setError(error instanceof SyntaxError ? t('invalidJson') : errorText(error, t)) }
    finally { setBusy(false) }
  }
  return <Dialog title={t('run') + ' · ' + version.name} close={close} t={t}><form onSubmit={event => void submit(event)}>
    <p>{t('shared')}</p>{fields.map(field => <Input key={field.name} field={field} value={inputs[field.name] ?? ''} change={value => setInputs({ ...inputs, [field.name]: value })} t={t} />)}
    <label>{t('files')}<input type="file" multiple onChange={event => setFiles(Array.from(event.target.files ?? []))} /></label>
    {error && <p role="alert">{error}</p>}<button type="submit" disabled={busy} className={css.primary}>{t('submit')}</button>
  </form></Dialog>
}

function Input({ field, value, change, t }: { field: Field; value: string; change(value: string): void; t: Translate }) {
  return <label>{field.name} · {field.type}{field.type === 'boolean' ? <select required={field.required} value={value} onChange={event => change(event.target.value)}><option value="">{t('select')}</option><option value="true">{t('yes')}</option><option value="false">{t('no')}</option></select> :
    field.type === 'array' || field.type === 'object' ? <textarea rows={3} value={value} required={field.required} onChange={event => change(event.target.value)} /> :
      <input type={field.type === 'number' ? 'number' : 'text'} step="any" value={value} required={field.required} onChange={event => change(event.target.value)} />}</label>
}

function RunPage({ id, actor, back, openRun, t }: { id: string; actor: string; back(): void; openRun(id: string): void; t: Translate }) {
  const [run, setRun] = useState<Run>()
  const [events, setEvents] = useState<RunEvent[]>([])
  const [selected, setSelected] = useState('')
  const [loop, setLoop] = useState('')
  const [round, setRound] = useState('1')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [launch, setLaunch] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    let stream: EventSource | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    let cursor = 0
    let status: Run | undefined
    const report = (error: unknown) => { if (!abort.signal.aborted) setError(errorText(error, t)) }
    const load = async () => {
      let fresh: Run
      try { fresh = await request<Run>('/runs/' + id, 'GET', undefined, abort.signal) }
      catch (error) { report(error); return }
      if (abort.signal.aborted) return
      status = fresh
      setRun(fresh)
      setError('')
      if (!active(fresh)) { stream?.close(); setReconnecting(false) }
    }
    const connect = async () => {
      await load()
      if (!status || abort.signal.aborted) return
      const history: RunEvent[] = []
      const through = status.seq
      while (cursor < through) {
        const next = await request<RunEvent[]>('/runs/' + id + '/events?history=1&after=' + cursor, 'GET', undefined, abort.signal)
        if (!next.length) break
        history.push(...next)
        cursor = next.at(-1)!.seq
      }
      if (abort.signal.aborted) return
      setEvents(history)
      if (!active(status)) return
      stream = new EventSource(base + '/runs/' + id + '/events?after=' + cursor)
      stream.onopen = () => setReconnecting(false)
      stream.onmessage = message => {
        const event = JSON.parse(message.data) as RunEvent
        cursor = event.seq
        setEvents(events => [...events, event])
        if (timeout !== undefined) clearTimeout(timeout)
        timeout = setTimeout(() => void load(), 150)
      }
      stream.onerror = () => { setReconnecting(true); void load() }
    }
    void connect().catch(report)
    return () => { abort.abort(); stream?.close(); if (timeout !== undefined) clearTimeout(timeout) }
  }, [id, t, reload])
  const decide = async (step: Step, approved: boolean) => {
    setBusy(true); setError('')
    try { setRun(await request('/runs/' + id + '/approval', 'POST', { step: step.key, approved })) }
    catch (error) { setError(errorText(error, t)) }
    finally { setBusy(false) }
  }
  const cancel = async () => {
    if (!window.confirm(t('confirmCancel'))) return
    setBusy(true); setError('')
    try { setRun(await request('/runs/' + id + '/cancel', 'POST')) }
    catch (error) { setError(errorText(error, t)) }
    finally { setBusy(false) }
  }
  const root = run?.version.graph
  const parent = root?.nodes.find(node => node.id === loop)
  const graph = parent && (parent.kind === 'each' || parent.kind === 'repeat') ? parent.body : root
  const rounds = [...new Set(Object.values(run?.steps ?? {}).flatMap(step => step.key.startsWith(loop + '/') ? [step.key.split('/')[1]!] : []))].sort((a, b) => Number(a) - Number(b))
  const prefix = parent ? parent.id + '/' + round + '/' : ''
  const current = run?.steps[prefix + selected]
  const currentNode = graph?.nodes.find(node => node.id === selected)
  const steps = Object.fromEntries(Object.entries(run?.steps ?? {}).filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/')).map(([, step]) => [step.node, step]))
  const focusEvent = (event: RunEvent) => {
    if (!event.step) return
    const parts = event.step.split('/')
    if (parts.length === 3) { setLoop(parts[0]!); setRound(parts[1]!); setSelected(parts[2]!) }
    else { setLoop(''); setSelected(event.step) }
  }
  return <><div className={css.toolbar}><button type="button" onClick={back}>{t('back')}</button><h2>{run?.name}</h2>{run && <Status value={run.status} t={t} />}
    {run && <div className={css.actions}>{active(run) && run.owner === actor && <button type="button" disabled={busy || Boolean(run.stop)} onClick={() => void cancel()}>{t('cancel')}</button>}<button type="button" onClick={() => setLaunch(true)}>{t('rerun')}</button></div>}
  </div>
    {error && <p role="alert" className={css.notice}>{error} <button type="button" onClick={() => setReload(value => value + 1)}>{t('reload')}</button></p>}
    {reconnecting && <p role="status">{t('reconnecting')}</p>}
    {run && graph && <><p className={css.runMeta}>{t('owner')} {run.owner} · {date(run.created)}{run.ended && ' · ' + t('time') + ' ' + ((run.ended - run.created) / 1000).toFixed(1) + 's'}</p>
      <div className={css.editor} data-config="true" data-run="true"><div className={css.stage}>
        {parent && <div className={css.row}><button type="button" onClick={() => { setLoop(''); setSelected(parent.id) }}>{t('back')}</button><strong>{parent.name}</strong><select aria-label={t('iteration')} value={round} onChange={event => setRound(event.target.value)}>{rounds.map(item => <option key={item} value={item}>{t('iteration')} {item}</option>)}</select></div>}
        <Canvas key={prefix} graph={graph} selected={selected} choose={setSelected} steps={steps} t={t} />
        <div className={css.row}>{currentNode && (currentNode.kind === 'each' || currentNode.kind === 'repeat') && <button type="button" onClick={() => { setLoop(currentNode.id); setRound('1'); setSelected('') }}>{t('loopBody')}</button>}</div>
      </div><aside className={css.inspector}><h3>{t('details')}{currentNode && ' · ' + currentNode.name}</h3>
        {current ? <><Status value={current.status} t={t} />{current.ended && <p>{t('time')} {((current.ended - current.started) / 1000).toFixed(1)}s</p>}
          {current.error && <p role="alert">{current.error}</p>}
          <JsonDetail title={t('input')} value={current.input} t={t} id={id} /><JsonDetail title={t('output')} value={current.output} t={t} id={id} />
          {current.decision && <p>{t('approval')} · {current.decision.user} · {t(current.decision.approved ? 'succeeded' : 'rejected')} · {date(current.decision.time)}</p>}
          {current.status === 'waiting' && current.output === undefined && run.owner === actor && !run.stop && <div className={css.row}><button type="button" className={css.primary} disabled={busy} onClick={() => void decide(current, true)}>{t('approve')}</button><button type="button" disabled={busy} onClick={() => void decide(current, false)}>{t('reject')}</button></div>}
        </> : <><JsonDetail title={t('input')} value={run.input} t={t} id={id} /><JsonDetail title={t('output')} value={run.output} t={t} id={id} /></>}
        <h3>{t('chronology')}</h3><div className={css.timeline}>{events.map(event => <button type="button" key={event.seq} onClick={() => focusEvent(event)}><time>{new Date(event.time).toLocaleTimeString()}</time><span>{eventName(event.step, run)}</span><Status value={event.status} t={t} /></button>)}</div>
      </aside></div>
    </>}
    {launch && run && <Launch version={run.version} initial={run.input} close={() => setLaunch(false)} openRun={openRun} t={t} />}
  </>
}

function eventName(key: string | undefined, run: Run): string {
  if (!key) return run.name
  const [id, index, child] = key.split('/')
  const node = run.version.graph.nodes.find(node => node.id === id)
  if (node && child && (node.kind === 'each' || node.kind === 'repeat')) return node.name + ' / ' + index + ' / ' + (node.body.nodes.find(node => node.id === child)?.name ?? child)
  return node?.name ?? key
}

function JsonDetail({ title, value, id, t }: { title: string; value: Json | undefined; id: string; t: Translate }) {
  if (value === undefined) return null
  const artifact = value && typeof value === 'object' && !Array.isArray(value) ? value.artifact : undefined
  return <details className={css.json}><summary>{title}</summary><pre>{JSON.stringify(value, null, 2)}</pre>{typeof artifact === 'string' && <a href={base + '/runs/' + id + '/files/' + encodeURIComponent(artifact)}>{t('download')}</a>}</details>
}
