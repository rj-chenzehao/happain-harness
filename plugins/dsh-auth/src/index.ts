import type { IncomingMessage, ServerResponse } from 'node:http'
import { access, readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import WebServer, { type Config, type WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import { Iam, Sessions } from './auth.js'
import { loadConfig } from './config.js'
import { proxyHttp, proxyUpgrade, rejectUpgrade } from './proxy.js'
import { directory, internalHeader, UserHosts } from './users.js'

const loginPage = new URL('../login-web/dist/index.html', import.meta.url)
const assets = new URL('../login-web/dist/assets/', import.meta.url)
const contentTypes = new Map([['js', 'text/javascript'], ['css', 'text/css'], ['woff2', 'font/woff2'], ['svg', 'image/svg+xml']])
const muxPath = '/api/remote.mux'
const workflowApi = '/api/workflows/v1'
const workflowInternal = '/_happain/workflow-worker'

interface WorkflowGateway {
  handle(req: IncomingMessage, res: ServerResponse, url: URL, actor: string, signal: AbortSignal): Promise<void>
  close(): Promise<void>
}

function reply(res: ServerResponse, status: number, headers: Record<string, string> = {}, content?: string | Buffer): void {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', ...headers })
  res.end(content)
}

function sameOrigin(req: IncomingMessage, url: URL): boolean {
  if (req.headers.host !== url.host) return false
  if (req.headers.origin !== undefined && req.headers.origin !== url.origin) return false
  return req.headers['sec-fetch-site'] !== 'cross-site'
}

/** Cordis replacement for the native listener, preserving its registration surface. */
export default class AuthWebServer extends WebServer {
  private readonly workerSecret = process.env.DSH_AUTH_WORKER_SECRET

  constructor(ctx: Context, config: Config) {
    super(ctx, config)
  }

  override async [Service.init](): Promise<void> {
    if (process.env.DSH_AUTH_WORKER === '1') {
      if (!this.workerSecret) throw new Error('Missing worker credential')
      this.ctx.on('webserver/request', async (req, res, next) => {
        if (req.headers[internalHeader] !== this.workerSecret) reply(res, 401)
        else await next()
      }, { prepend: true })
      await super[Service.init]()
      return
    }

    const config = loadConfig()
    await directory(config.workspaceRoot)
    const html = await readFile(loginPage, 'utf8')
    await access(config.cli)
    const iam = new Iam(config.iam, (...args) => fetch(...args))
    const sessions = new Sessions(config, iam)
    const hosts = new UserHosts(config)
    this.ctx.effect(() => {
      const timer = setInterval(() => { void sessions.sweep() }, 1000)
      timer.unref()
      return async () => {
        clearInterval(timer)
        sessions.close()
        await hosts.close()
      }
    })
    let workflow: WorkflowGateway | undefined
    if (config.workflowEntry || config.workflowPatch) {
      const { workflowEntry, workflowPatch } = config
      if (!workflowEntry || !workflowPatch || !isAbsolute(workflowEntry) || !isAbsolute(workflowPatch)) throw new Error('Workflow entry and worker patch require absolute paths')
      await access(workflowPatch)
      const module = await import(pathToFileURL(workflowEntry).href)
      const service: WorkflowGateway = await module.createWorkflowGateway({
        database: process.env.DSH_WORKFLOW_DATABASE,
        files: process.env.DSH_WORKFLOW_FILES,
        parallelism: Number(process.env.DSH_WORKFLOW_PARALLELISM ?? 4),
        worker: (owner: string) => hosts.get(owner), active: (owner: string) => iam.active(owner),
        warn: (error: unknown) => this.ctx.logger.warn('Workflow gateway error', error instanceof Error ? error.name : 'Unknown'),
      })
      workflow = service
      this.ctx.effect(() => () => service.close())
    }
    this.ctx.on('webserver/request', async (req, res) => {
      const url = new URL(req.url ?? '/', config.publicUrl)
      if (url.origin !== config.publicUrl.origin) return reply(res, 403)
      if (url.pathname === workflowInternal || url.pathname.startsWith(workflowInternal + '/')) return reply(res, 404)
      const callback = url.pathname === '/auth/callback' && req.method === 'GET'
      if (callback) {
        if (req.headers.host !== config.publicUrl.host || req.headers.origin && req.headers.origin !== config.publicUrl.origin) return reply(res, 403)
        const tokens = url.searchParams.getAll('token')
        if (tokens.length !== 1 || !tokens[0] || tokens[0].length > 4096) return reply(res, 303, { Location: '/login?error=ticket' })
        if (req.headers['sec-fetch-site'] !== 'same-origin') return reply(res, 403)
        try {
          const identity = await iam.verify(tokens[0])
          if (!identity || !await sessions.active(identity.userId)) return reply(res, 303, { Location: '/login?error=ticket' })
          await hosts.get(identity.userId)
          if (res.destroyed) return
          if (!await sessions.active(identity.userId)) return reply(res, 303, { Location: '/login?error=ticket' })
          const previous = sessions.get(req.headers.cookie)
          if (previous) sessions.revoke(previous)
          return reply(res, 303, { Location: '/', 'Set-Cookie': sessions.cookie(sessions.create(identity)) })
        } catch (error) {
          // Keep tickets and upstream error bodies out of listener diagnostics.
          this.ctx.logger.warn('DSH authentication callback could not complete', error instanceof Error ? error.name : 'Unknown')
          return reply(res, 303, { Location: '/login?error=unavailable' })
        }
      }
      if (req.headers.host !== config.publicUrl.host) return reply(res, 403)
      if (url.pathname === '/login' && req.method === 'GET') {
        const loginUrl = config.iam.loginUrl.href
        const origin = config.iam.loginUrl.origin
        const body = html.replace('<!--iam-login-url-->', '<meta name="iam-login-url" content="' + loginUrl.replace(/[&"<>]/g, character => '&#' + character.charCodeAt(0) + ';') + '">')
        return reply(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; connect-src " + origin }, body)
      }
      if (url.pathname.startsWith('/login/assets/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const name = url.pathname.slice('/login/assets/'.length)
        const type = contentTypes.get(name.split('.').at(-1) ?? '')
        if (!type || !/^[A-Za-z0-9_.-]+$/.test(name)) return reply(res, 404)
        try {
          const data = await readFile(new URL(name, assets))
          return reply(res, 200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': String(data.length) }, req.method === 'HEAD' ? undefined : data)
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return reply(res, 404)
          return reply(res, 503)
        }
      }
      if (!sameOrigin(req, config.publicUrl)) return reply(res, 403)
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== config.publicUrl.origin) return reply(res, 403)
      const session = sessions.get(req.headers.cookie)
      if (url.pathname === '/auth/session' && req.method === 'GET') {
        if (!session) return reply(res, 401)
        try {
          return reply(res, await sessions.active(session.identity.userId) && !session.abort.signal.aborted ? 204 : 401)
        } catch {
          return reply(res, 503)
        }
      }
      if (url.pathname === '/auth/logout' && req.method === 'POST') {
        if (session) sessions.revoke(session)
        return reply(res, 303, { Location: '/login', 'Set-Cookie': sessions.cookie() })
      }
      const unauthorized = () => {
        const htmlNavigation = req.headers['sec-fetch-mode'] === 'navigate' || req.headers.accept?.includes('text/html')
        if (req.method === 'GET' && htmlNavigation && !url.pathname.startsWith('/api/')) return reply(res, 302, { Location: '/login' })
        return reply(res, 401)
      }
      if (!session) return unauthorized()
      try {
        if (!await sessions.active(session.identity.userId) || session.abort.signal.aborted) return unauthorized()
        if (url.pathname === workflowApi || url.pathname.startsWith(workflowApi + '/')) {
          if (!workflow) return reply(res, 404)
          await workflow.handle(req, res, url, session.identity.userId, session.abort.signal)
          return
        }
        if (url.pathname === '/auth/workspace.js' && req.method === 'GET') {
          return reply(res, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }, await readFile(new URL('../workspace.js', import.meta.url)))
        }
        const host = await hosts.get(session.identity.userId)
        if (session.abort.signal.aborted) return unauthorized()
        await proxyHttp(req, res, url, host, session)
      } catch (error) {
        if (res.destroyed) return
        if (res.headersSent) res.destroy()
        else reply(res, 503)
        this.ctx.logger.warn('DSH user request could not complete', error instanceof Error ? error.name : 'Unknown')
      }
    }, { prepend: true })
    this.ctx.effect(() => super.registerUpgrade({
      path: muxPath, auth: 'anonymous', handler: async (req, socket, head) => {
        if (!sameOrigin(req, config.publicUrl) || req.headers.origin !== config.publicUrl.origin) return rejectUpgrade(socket, 403)
        const session = sessions.get(req.headers.cookie)
        if (!session) return rejectUpgrade(socket, 401)
        try {
          if (!await sessions.active(session.identity.userId)) return rejectUpgrade(socket, 401)
          const host = await hosts.get(session.identity.userId)
          if (session.abort.signal.aborted) return rejectUpgrade(socket, 401)
          if (!socket.destroyed) proxyUpgrade(req, socket, head, host, session)
        } catch (error) {
          this.ctx.logger.warn('DSH WebSocket admission could not complete', error instanceof Error ? error.name : 'Unknown')
          if (!socket.destroyed) rejectUpgrade(socket, 503)
        }
      },
    }))
    await super[Service.init]()
  }

  override registerUpgrade(route: WebUpgradeRoute): () => void {
    const auth = route.auth
    return super.registerUpgrade({ ...route, auth: request => {
      if (process.env.DSH_AUTH_WORKER !== '1') return 'deny'
      const headers = request.headers
      if (headers instanceof Headers ? headers.get(internalHeader) !== this.workerSecret : headers[internalHeader] !== this.workerSecret) return 'deny'
      return typeof auth === 'function' ? auth(request) : auth ?? 'required'
    } })
  }
}
