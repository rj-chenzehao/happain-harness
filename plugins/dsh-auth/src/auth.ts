import { randomBytes } from 'node:crypto'
import type { AuthConfig } from './config.js'
import { defaults } from './config.js'

/** Identity issued by IAM. Tenant routing is reserved for a future profile. */
export interface Identity {
  readonly userId: string
  readonly tenantId?: string
}

/** A DSH browser grant. The IAM ticket is discarded after exchange. */
export interface Session {
  readonly id: string
  readonly identity: Identity
  readonly expiresAt: number
  readonly abort: AbortController
}

/** Parse the configured cookie. Duplicate credentials are ambiguous. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  const matches = header?.split(';').map(part => part.trim()).filter(part => part.startsWith(name + '='))
  if (matches?.length !== 1) return undefined
  return matches[0].slice(name.length + 1)
}

/** Interpret a JSON object returned by an external service. */
function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

/** IAM transport and fixed response envelope. */
export class Iam {
  constructor(private readonly config: AuthConfig['iam'], private readonly request = fetch) {}

  private async post(url: URL, payload: object, privileged = true) {
    const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json' })
    if (privileged) headers.set('Authorization', 'Bearer ' + this.config.serviceToken)
    const response = await this.request(url, {
      method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error',
      signal: AbortSignal.timeout(defaults.requestTimeoutMs),
    })
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel()
      return undefined
    }
    if (response.status !== 200) {
      await response.body?.cancel()
      throw new Error('IAM returned an unavailable status')
    }
    const reply = record(await response.json())
    if (!reply || typeof reply.code !== 'number') throw new Error('Invalid IAM response envelope')
    if (reply.code !== 0) return undefined
    const data = record(reply.data)
    if (!data) throw new Error('IAM response is missing its data')
    return data
  }

  /** Consume a login ticket and return IAM's stable identity. */
  async verify(token: string): Promise<Identity | undefined> {
    const data = await this.post(this.config.verifyUrl, { token }, false)
    if (!data) return undefined
    if (typeof data.userId !== 'string' || !data.userId.trim() || data.userId.length > 512) throw new Error('Invalid IAM user ID')
    return { userId: data.userId }
  }

  /** Read whether IAM still permits this user to access DSH. */
  async active(userId: string): Promise<boolean> {
    const data = await this.post(this.config.userStatusUrl, { userId })
    if (data && typeof data.active !== 'boolean') throw new Error('Invalid IAM user status')
    return data?.active === true
  }

  /** Check permission to execute the named shared resource. */
  async authorize(userId: string, resourceType: string, resourceId: string, action: string): Promise<boolean> {
    const data = await this.post(this.config.authorizeUrl, { userId, resourceType, resourceId, action })
    return data?.allowed === true
  }

  /** Exchange the server-owned identity for audience-scoped authorization. */
  async exchange(userId: string, audience: string, scopes: readonly string[]) {
    const data = await this.post(this.config.exchangeUrl, { userId, audience, scopes })
    if (typeof data?.accessToken !== 'string' || !data.accessToken || typeof data.expiresIn !== 'number' || !Number.isFinite(data.expiresIn) || data.expiresIn <= 0) return undefined
    return { accessToken: data.accessToken, expiresIn: data.expiresIn }
  }
}

/** Own browser sessions and coalesce simultaneous status checks per user. */
export class Sessions {
  private readonly grants = new Map<string, Session>()
  private readonly status = new Map<string, { until: number, active: boolean }>()
  private readonly checking = new Map<string, Promise<boolean>>()

  constructor(private readonly config: AuthConfig, private readonly iam: Iam, private readonly now = Date.now) {}

  /** Issue a fresh session after IAM admission. */
  create(identity: Identity): Session {
    const id = randomBytes(32).toString('base64url')
    const session = { id, identity, expiresAt: this.now() + this.config.maxAgeSeconds * 1000, abort: new AbortController() }
    this.grants.set(id, session)
    return session
  }

  /** Resolve one live cookie and expire its session if necessary. */
  get(header: string | undefined): Session | undefined {
    const id = cookieValue(header, this.config.cookieName)
    const session = id && this.grants.get(id)
    if (!session) return undefined
    if (session.expiresAt > this.now()) return session
    this.revoke(session)
    return undefined
  }

  /** Serialize or clear the HTTPS session cookie. */
  cookie(session?: Session): string {
    return this.config.cookieName + '=' + (session?.id ?? '') + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + (session ? this.config.maxAgeSeconds : 0)
  }

  /** Withdraw a session and cancel all attached carriers. */
  revoke(session: Session): void {
    this.grants.delete(session.id)
    session.abort.abort()
  }

  /** Require current IAM status, closing existing sessions on explicit denial. */
  async active(userId: string): Promise<boolean> {
    const cached = this.status.get(userId)
    if (cached && cached.until > this.now()) return cached.active
    const running = this.checking.get(userId)
    if (running) return running
    const pending = this.iam.active(userId).then(active => {
      this.status.set(userId, { active, until: this.now() + this.config.statusCacheSeconds * 1000 })
      if (!active) {
        for (const session of this.grants.values()) {
          if (session.identity.userId === userId) this.revoke(session)
        }
      }
      return active
    }).finally(() => this.checking.delete(userId))
    this.checking.set(userId, pending)
    return pending
  }

  /** Revalidate open sessions and close sessions whose status cannot be verified. */
  async sweep(): Promise<void> {
    const current = this.now()
    for (const [id, value] of this.status) if (value.until <= current) this.status.delete(id)
    await Promise.all([...this.grants.values()].map(async session => {
      if (session.expiresAt <= this.now()) this.revoke(session)
      else await this.active(session.identity.userId).catch(() => this.revoke(session))
    }))
  }

  /** Cancel every carrier when the gateway unloads. */
  close(): void {
    for (const session of this.grants.values()) this.revoke(session)
  }
}
