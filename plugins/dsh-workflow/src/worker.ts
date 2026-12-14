/** Run shared tasks inside the initiating IAM member's authenticated Worker. @module */
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { forbidden, invalid, missing, WorkflowError } from './errors.ts'
import { fileTools, readDescription, readFileText, readTool, runDirectory, writeArtifact, writeDescription, writeTool } from './files.ts'
import { fieldIssue } from './graph.ts'
import { failure, internal, readJson, respond } from './http.ts'
import { executeRequest, values, type Catalog, type ExecuteRequest, type Json } from './model.ts'

interface WorkflowWorkerConfig { files: string; businessTools: string[]; timeoutMs: number }
const cancelRequest = z.object({ call: z.string().uuid() })
const unsafeNames = /^(?:shell|bash|exec|run_code|skill|mcp__|subagent|workflow$|read_file|write_file)/i

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshAuthIdentity: { readonly userId: string }
    dshAuthIam: {
      authorize(resourceType: string, resourceId: string, action: string): Promise<boolean>
      exchange(audience: string, scopes: readonly string[]): Promise<{ accessToken: string; expiresIn: number } | undefined>
    }
    dshAuthSharedWorkflow: { register(contains: (sessionId: string) => boolean): () => void }
  }
}

/** Mount the loopback-only execution and catalog endpoints. */
export function apply(ctx: Context, config: WorkflowWorkerConfig): void {
  const settings = z.object({ files: z.string().refine(isAbsolute), businessTools: z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,120}$/)), timeoutMs: z.number().int().min(1000).max(300000) }).parse(config)
  if (settings.businessTools.some(name => unsafeNames.test(name) || name === readTool || name === writeTool)) invalid('A reserved tool cannot be registered for shared workflows')
  const identity = ctx.get('dshAuthIdentity')
  const iam = ctx.get('dshAuthIam')
  const secret = process.env.DSH_AUTH_WORKER_SECRET
  if (!identity || !iam || !secret || ctx.webServer.host !== '127.0.0.1') invalid('Shared workflow execution requires the authenticated IAM Worker')
  const credential = Buffer.from(secret)
  const executing = new Map<string, { controller: AbortController; done: Promise<Json> }>()
  const cancelled = new Map<string, number>()
  const scope = new Map<string, Set<string>>()
  const warning = (error: unknown) => ctx.logger.warn('Workflow Worker error', error instanceof Error ? error.name : 'Unknown')
  ctx.effect(() => ctx.dshAuthSharedWorkflow.register(sessionId => scope.has(sessionId)))

  const allowedTools = () => ctx.tools.getAll().filter(tool => settings.businessTools.includes(tool.name))
  const access = async (name: string) => name === readTool || name === writeTool || settings.businessTools.includes(name) && await iam.authorize('tool', name, 'execute')
  const defaultPresets = () => ctx.agentPresets.list()
  const models = async () => (await Promise.all(ctx.llm.listProviders().map(async provider => {
    try { return (await ctx.llm.listModels(provider.id)).map(model => ({ provider: provider.id, model: model.id })) }
    catch (error) { warning(error); return [] }
  }))).flat()

  ctx.on('tools/pre-execute', async (execution, next) => {
    const run = execution.agent ? scope.get(execution.agent.id) : undefined
    if (!run) return await next()
    if (run.has(execution.name) && await access(execution.name)) return await next()
    return { kind: 'deny', reason: 'Tool is unavailable in the shared workflow', info: { name: 'WorkflowError', code: 'WORKFLOW_TOOL_DENIED' } }
  }, { prepend: true })

  async function catalog(): Promise<Catalog & { allTools: Catalog['tools'] }> {
    const [presets, availableModels] = await Promise.all([defaultPresets(), models()])
    const candidates = allowedTools().map(tool => ({ id: tool.name, description: tool.description, parameters: values.parse(tool.parameters) }))
    const visible = await Promise.all(candidates.map(async tool => await access(tool.id) ? [tool] : []))
    return { tools: [...fileTools, ...visible.flat()], allTools: [...fileTools, ...candidates], presets: presets.map(preset => preset.id), models: availableModels }
  }

  async function execute(request: ExecuteRequest, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    const directory = await runDirectory(settings.files, request.run)
    const { task } = request
    if (task.kind === 'tool' && !await access(task.tool)) forbidden()
    const allowed = new Set([readTool, writeTool, ...(await Promise.all(allowedTools().map(async tool => await access(tool.name) ? [tool.name] : []))).flat()])
    if (task.kind === 'tool' && !allowed.has(task.tool)) forbidden()
    if (task.kind === 'agent') {
      if (!await ctx.llm.isModelInCatalog(task.config.provider, task.config.model)) invalid('The selected model is unavailable')
      await ctx.agentPresets.resolve(task.config.preset)
    }
    const sessionId = ('session-' + randomUUID()) as SessionId
    const handle = await ctx.agents.create({
      sessionId, signal, meta: { cwd: directory, origin: 'side', ...(task.kind === 'agent' && { agentPreset: task.config.preset }) },
      ...(task.kind === 'agent' && { agentOptions: { provider: task.config.provider, model: task.config.model } }),
      setup: async (agentCtx, agent) => {
        scope.set(sessionId, allowed)
        agentCtx.effect(() => () => { scope.delete(sessionId) })
        installModelSelection(agentCtx)
        if (task.kind === 'agent') await ctx.agentPresets.mount(agentCtx, task.config.preset)
        const deny = agentCtx.tools.getAll(agent).map(tool => tool.name).filter(name => !allowed.has(name) && name !== 'run_code')
        if (deny.length) agentCtx.effect(() => agentCtx.tools.restrict({ deny }))
        agentCtx.effect(() => agentCtx.tools.register(defineTool({
          name: readTool, description: readDescription, parameters: { name: { type: 'string', required: true } },
          output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
          execute: async (args, exec) => readFileText(directory, args.name, exec.signal),
        })))
        agentCtx.effect(() => agentCtx.tools.register(defineTool({
          name: writeTool, description: writeDescription,
          parameters: { name: { type: 'string', required: true }, content: { type: 'string', required: true } },
          output: { schema: { type: 'object', additionalProperties: false, properties: { artifact: { type: 'string', required: true } } }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
          execute: async (args, exec) => ({ artifact: await writeArtifact(directory, args.name, args.content, exec.signal) }),
        })))
      },
    })
    const { agent } = handle
    try {
      signal.throwIfAborted()
      if (task.kind === 'tool') {
        const batch = await agent.ctx.tools.execute({ agent, signal, calls: [{ type: 'tool-call', id: request.call as ToolCallId, name: task.tool, arguments: JSON.stringify(task.args) }] })
        const result = batch.results[0]?.result
        if (!result || result.isError) {
          const local = task.tool === readTool || task.tool === writeTool
          const reason = local ? result?.error.message?.replaceAll(directory, '[run]') : result?.error.info?.code
          throw new WorkflowError(422, 'WORKFLOW_TOOL_FAILED', 'Tool failed: ' + (reason ?? task.tool))
        }
        return result.value
      }
      const content: string[] = []
      let reason: string | undefined
      let agentFailed = false
      const unlisten = ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return
        if (event.type === 'assistant/message') for (const block of event.data.message.content) if (block.type === 'text') content.push(block.text)
        if (event.type === 'turn/end') reason = event.data.reason.kind
      })
      const stopListening = ctx.on('agent/error', payload => { if (payload.agent === agent) agentFailed = true })
      const abort = () => agent.cancel({ kind: 'user' })
      signal.addEventListener('abort', abort, { once: true })
      try {
        agent.followup(createUserMessage({ content: [{ type: 'text', text: task.prompt }], source: { kind: 'user' } }))
        await agent.whenIdle()
        signal.throwIfAborted()
        if (reason !== 'completed' || agentFailed) throw new WorkflowError(422, 'WORKFLOW_AGENT_FAILED', 'Agent task ended with status ' + (reason ?? 'error'))
        const text = content.join(String.fromCharCode(10))
        if (!task.output.length) return { text, sessionId }
        const block = content.at(-1)?.trim() ?? ''
        const unfenced = block.startsWith('```') ? block.split(String.fromCharCode(10)).slice(1, -1).join(String.fromCharCode(10)) : block
        let parsed: unknown
        try { parsed = JSON.parse(unfenced) }
        catch (error) { throw new WorkflowError(422, 'WORKFLOW_AGENT_OUTPUT', 'Agent did not return valid JSON', { cause: error }) }
        const output = values.safeParse(parsed)
        if (!output.success) invalid('Agent output must be a JSON object')
        const issue = fieldIssue(task.output, output.data)
        if (issue) invalid(issue)
        return output.data
      } finally { signal.removeEventListener('abort', abort); unlisten(); stopListening() }
    } finally { await handle.dispose() }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: internal, auth: 'required',
    handler: async (req, res) => {
      try {
        const header = req.headers['x-dsh-auth-internal']
        if (typeof header !== 'string') forbidden()
        const provided = Buffer.from(header)
        if (provided.length !== credential.length || !timingSafeEqual(provided, credential)) forbidden()
        if (req.method === 'GET' && req.url === internal + '/catalog') return respond(res, 200, await catalog())
        if (req.method === 'POST' && req.url === internal + '/cancel') {
          const request = cancelRequest.safeParse(await readJson(req))
          if (!request.success) invalid('Invalid cancellation request')
          const active = executing.get(request.data.call)
          if (active) { active.controller.abort(); await Promise.allSettled([active.done]) }
          else {
            const now = Date.now()
            for (const [id, expiry] of cancelled) if (expiry <= now) cancelled.delete(id)
            if (cancelled.size < 1024) cancelled.set(request.data.call, now + 60000)
          }
          return respond(res, 200, {})
        }
        if (req.method === 'POST' && req.url === internal + '/execute') {
          const request = executeRequest.safeParse(await readJson(req, 2 * 1024 * 1024))
          if (!request.success) invalid('Invalid workflow dispatch')
          const { call } = request.data
          if (executing.has(call)) invalid('Workflow call is already running')
          const controller = new AbortController()
          if ((cancelled.get(call) ?? 0) > Date.now()) controller.abort()
          cancelled.delete(call)
          const timeout = AbortSignal.timeout(settings.timeoutMs)
          const signal = AbortSignal.any([controller.signal, timeout])
          const done = execute(request.data, signal)
          executing.set(call, { controller, done })
          try {
            return respond(res, 200, await done)
          } catch (error) {
            if (signal.aborted) throw new WorkflowError(409, 'WORKFLOW_OUTCOME_UNKNOWN', 'Task stopped while executing. Verify its effects before running again', { cause: error })
            throw error
          } finally { executing.delete(call) }
        }
        missing()
      } catch (error) { failure(res, error, warning) }
    },
  }))
  ctx.effect(() => async () => {
    const calls = [...executing.values()]
    for (const call of calls) call.controller.abort()
    await Promise.allSettled(calls.map(call => call.done))
  })
}
