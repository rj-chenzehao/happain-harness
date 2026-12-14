import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { defaults, type AuthConfig } from './config.js'

export const internalHeader = 'x-dsh-auth-internal'

/** Resolve directories created beneath a deployment-controlled, canonical root. */
export async function directory(path: string): Promise<string> {
  await mkdir(path, { recursive: true })
  const stat = await lstat(path)
  const canonical = await realpath(path)
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  if (!stat.isDirectory() || stat.isSymbolicLink() || normalize(canonical) !== normalize(resolve(path))) {
    throw new Error('DSH user directory must be a canonical directory without junctions')
  }
  return canonical
}

/** Derive an opaque, case-independent Windows directory component. */
export function userDirectory(userId: string): string {
  return createHash('sha256').update(userId, 'utf8').digest('hex')
}

/** Local address and in-memory authentication secret for a worker. */
export interface UserHost {
  readonly port: number
  readonly secret: string
  readonly workspace: string
}

const workerPatch = fileURLToPath(new URL('../worker.patch.yml', import.meta.url))

/** Start at most one isolated profile per user and own its process lifetime. */
export class UserHosts {
  private readonly controller = new AbortController()
  private readonly starting = new Map<string, Promise<UserHost>>()
  private readonly children = new Set<ChildProcess>()

  constructor(private readonly config: AuthConfig) {}

  /** Get or start a worker for a server-verified user ID. */
  get(userId: string): Promise<UserHost> {
    const running = this.starting.get(userId)
    if (running) return running
    if (this.controller.signal.aborted || this.starting.size >= this.config.maxHosts) {
      return Promise.reject(new Error('DSH worker capacity is unavailable'))
    }
    const pending = this.start(userId).catch((error: unknown) => {
      if (this.starting.get(userId) === pending) this.starting.delete(userId)
      throw error
    })
    this.starting.set(userId, pending)
    return pending
  }

  private async start(userId: string): Promise<UserHost> {
    const parent = await directory(join(this.config.workspaceRoot, userDirectory(userId)))
    const workspace = await directory(join(parent, 'workspace'))
    const home = await directory(join(parent, 'dsh-home'))
    const runtime = await directory(join(parent, 'runtime'))
    const secret = randomBytes(32).toString('base64url')
    const readyFile = join(runtime, 'ready-' + randomBytes(12).toString('hex'))
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(defaults.startupTimeoutMs)])
    const shared = this.config.sharedPatch
    if (shared && !isAbsolute(shared)) throw new Error('DSH_AUTH_SHARED_PATCH must be absolute')
    const args = [
      ...(this.config.cliUseTsx ? ['--import', pathToFileURL(createRequire(this.config.cli).resolve('tsx/esm')).href] : []),
      this.config.cli, '--profile', 'web', ...(shared ? ['--patch', shared] : []),
      '--patch', workerPatch, ...(this.config.workflowPatch ? ['--patch', this.config.workflowPatch] : []),
      '--host', '127.0.0.1', '--port', '0', '--no-open',
    ]
    // The worker receives the deployment settings and its own data, workspace and listener identity.
    const env = { ...process.env, NODE_OPTIONS: '', DSH_HOME: home, DSH_AUTH_WORKER: '1',
      DSH_AUTH_WORKER_ID: userId, DSH_AUTH_WORKER_SECRET: secret,
      DSH_AUTH_WORKER_WORKSPACE: workspace, DSH_AUTH_WORKER_READY: readyFile }
    signal.throwIfAborted()
    const child = spawn(process.execPath, args, { env, cwd: workspace, windowsHide: true, stdio: ['ignore', 'ignore', process.env.DSH_AUTH_WORKER_DIAGNOSTICS === '1' ? 'inherit' : 'ignore'] })
    this.children.add(child)
    let failed = false
    child.once('error', () => { failed = true })
    child.once('close', () => {
      failed = true
      this.children.delete(child)
      this.starting.delete(userId)
    })
    try {
      for (;;) {
        signal.throwIfAborted()
        if (failed) throw new Error('DSH worker exited before it was ready')
        const port = await readFile(readyFile, 'utf8').then(Number, (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
          return 0
        })
        if (Number.isInteger(port) && port >= 1 && port <= 65535) return { port, secret, workspace }
        await delay(100, undefined, { signal })
      }
    } catch (error) {
      child.kill()
      throw error
    } finally {
      await rm(readyFile, { force: true })
    }
  }

  /** Cancel pending launches and stop owned workers. */
  async close(): Promise<void> {
    this.controller.abort()
    const closing = [...this.children].map(child => new Promise<void>(done => {
      child.once('close', done)
      child.kill()
    }))
    await Promise.allSettled([...closing, ...this.starting.values()])
  }
}
