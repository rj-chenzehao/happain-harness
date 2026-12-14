import { timingSafeEqual } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { RemoteAccessAction, RemoteAccessBinding, RemoteAccessCondition } from '@deepseek-ai/dsh-api-remote-access'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { Iam, type Identity } from './auth.js'
import { loadConfig } from './config.js'
import { workspaceFiles } from './workspace-files.js'
import { internalHeader } from './users.js'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'iam-user': { readonly kind: 'iam-user'; readonly identity: Identity }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Identity assigned to this worker and its Agent, workflow and job scopes. */
    dshAuthIdentity: Identity
    /** Server-only IAM operations bound to the worker's identity. */
    dshAuthIam: {
      authorize(resourceType: string, resourceId: string, action: string): Promise<boolean>
      exchange(audience: string, scopes: readonly string[]): Promise<{ accessToken: string; expiresIn: number } | undefined>
    }
    /** Register the per-session membership check owned by the shared workflow tool policy. */
    dshAuthSharedWorkflow: { register(contains: (sessionId: string) => boolean): () => void }
  }
}

const globalActions: RemoteAccessAction[] = [
  'commands/list', 'llm/listProviders', 'models/catalog', 'workspace/follow',
  'session/control', 'session/list', 'session/search', 'session/create', 'pluginEvents/follow',
]
const sessionActions: RemoteAccessAction[] = [
  'session/control', 'session/list', 'session/search', 'session/cancel', 'session/prompt',
  'session/page', 'session/events', 'session/follow', 'session/state', 'session/selectModel',
  'session/observeEvent', 'session/observeState', 'session/observeProjections', 'session/projections',
  'session/wait', 'session/rename', 'event:api-session/activity', 'event:api-session/added',
  'event:api-session/error', 'event:api-session/removed', 'event:api-session/status',
]

/** Mount a user-bound Peer, private workspace and a default-deny Remote policy. */
export async function apply(ctx: Context): Promise<void> {
  const { DSH_AUTH_WORKER_ID: userId, DSH_AUTH_WORKER_SECRET: secret, DSH_AUTH_WORKER_WORKSPACE: workspace,
    DSH_AUTH_WORKER_READY: ready } = process.env
  if (!userId || !secret || !workspace || !ready || ctx.webServer.host !== '127.0.0.1') throw new Error('Invalid DSH worker configuration')
  const identity = { userId }
  const appReady = ctx.appReady
  if (!appReady) throw new Error('DSH launcher readiness is unavailable')
  const iam = new Iam(loadConfig().iam)
  let sharedWorkflow: ((sessionId: string) => boolean) | undefined
  ctx.provide('dshAuthSharedWorkflow', {
    register(contains: (sessionId: string) => boolean) {
      if (sharedWorkflow) throw new Error('Shared workflow policy already registered')
      sharedWorkflow = contains
      return () => { sharedWorkflow = undefined }
    },
  })
  ctx.provide('dshAuthIdentity', identity)
  ctx.provide('dshAuthIam', {
    authorize: (type, id, action) => iam.authorize(userId, type, id, action),
    exchange: (audience, scopes) => iam.exchange(userId, audience, scopes),
  })
  const owned = await ctx.workspaceRegistry.create(workspace)
  const canCreate: RemoteAccessCondition<'global'> = ({ action, args }) => {
    if (action !== 'session/create' || !args) return { kind: 'allow' }
    const candidate = args.request
    if (typeof candidate === 'object' && candidate !== null && 'workspaceId' in candidate && candidate.workspaceId === owned.id && !('cwd' in candidate && candidate.cwd !== undefined)) return { kind: 'allow' }
    return { kind: 'deny', reason: 'workspace-required' }
  }
  const peer = ctx.connection.createPeer({ principal: { kind: 'iam-user', identity }, interactions: 'answer' })
  ctx.effect(() => () => peer.dispose())
  ctx.effect(() => ctx.connection.authentication.register({
    authenticate(request) {
      const header = request.headers instanceof Headers ? request.headers.get(internalHeader) : request.headers[internalHeader]
      if (typeof header !== 'string') return undefined
      const received = Buffer.from(header)
      const expected = Buffer.from(secret)
      return received.length === expected.length && timingSafeEqual(received, expected) ? peer : undefined
    },
  }))
  ctx.effect(() => ctx.remoteAccess.registerPolicy('iam-user', {
    bindings(principal) {
      if (principal.identity.userId !== userId) return []
      const bindings: RemoteAccessBinding[] = [{
        resource: { kind: 'global' },
        role: { name: 'iam:workspace-bootstrap', resource: 'global', actions: globalActions },
        condition: canCreate,
      }, {
        resource: { kind: 'workspace', id: owned.id },
        role: { name: 'iam:workspace', resource: 'workspace', actions: ['workspace/follow', 'session/create'] },
      }]
      for (const sessionId of ctx.workspaceRegistry.get(owned.id)?.sessionIds ?? []) {
        bindings.push({ resource: { kind: 'session', id: sessionId }, role: { name: 'iam:session', resource: 'session', actions: sessionActions } })
      }
      return bindings
    },
  }))
  ctx.on('tools/pre-execute', async (execution, next) => {
    if (execution.agent && sharedWorkflow?.(execution.agent.id)) return await next()
    const name = execution.name
    const type = name === 'skill' ? 'skill' : name.startsWith('mcp__') ? 'mcp' : undefined
    if (type) {
      const args = execution.arguments
      const resourceId = type === 'skill' && args && typeof args === 'object' && 'name' in args && typeof args.name === 'string' ? args.name : name
      try {
        if (await iam.authorize(userId, type, resourceId, 'execute') && type === 'skill') return await next()
      } catch (error) {
        ctx.logger.warn('IAM tool permission could not be checked', error instanceof Error ? error.name : 'Unknown')
      }
      return { kind: 'deny', reason: 'IAM tool permission denied', info: { name: 'DshAuthError', code: 'IAM_PERMISSION_DENIED' } }
    }
    return { kind: 'deny', reason: 'Tool is unavailable in the restricted workspace', info: { name: 'DshAuthError', code: 'IAM_TOOL_UNAVAILABLE' } }
  }, { prepend: true })
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/auth/files', auth: 'required',
    handler: async (req, res, caller) => {
      if (caller !== peer) { res.writeHead(403).end(); return }
      await workspaceFiles(workspace, req, res)
    },
  }))
  ctx.effect(() => ctx.webServer.tapIndex(html => html.replace('</body>', '<script type="module" src="/auth/workspace.js"></script></body>')))
  ctx.effect(() => appReady.onReady(() => {
    void writeFile(ready, String(ctx.webServer.port), { flag: 'wx' }).catch(() => {
      ctx.logger.error('DSH authentication worker failed to publish readiness')
    })
  }))
}
