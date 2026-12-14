import { isAbsolute } from 'node:path'

/** Deployment defaults for the gateway. */
export const defaults = {
  cookieName: '__Host-dsh_session',
  maxAgeSeconds: 8 * 60 * 60,
  statusCacheSeconds: 30,
  requestTimeoutMs: 5_000,
  startupTimeoutMs: 60_000,
  maxHosts: 16,
} as const

/** Resolve gateway settings once, before accepting requests. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  function required(name: string): string {
    const value = env[name]
    if (!value?.trim()) throw new Error(name + ' is required')
    return value
  }
  function endpoint(name: string): URL {
    const value = new URL(required(name))
    if (value.protocol !== 'https:' || value.username || value.password || value.hash) {
      throw new Error(name + ' must be an HTTPS URL without credentials or a fragment')
    }
    return value
  }
  function positive(name: string, fallback: number): number {
    const value = Number(env[name] ?? fallback)
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483) throw new Error(name + ' must be a positive integer')
    return value
  }
  const publicUrl = endpoint('DSH_AUTH_PUBLIC_URL')
  if (publicUrl.pathname !== '/' || publicUrl.search) throw new Error('DSH_AUTH_PUBLIC_URL must be an origin')
  const workspaceRoot = required('DSH_AUTH_WORKSPACE_ROOT')
  const cli = required('DSH_AUTH_CLI')
  if (!isAbsolute(workspaceRoot) || !isAbsolute(cli)) throw new Error('Workspace root and DSH CLI entry must be absolute paths')
  const cookieName = env.DSH_AUTH_COOKIE_NAME ?? defaults.cookieName
  if (!/^__Host-[A-Za-z0-9_-]+$/.test(cookieName)) throw new Error('Cookie name must use the __Host- prefix')
  return {
    publicUrl, workspaceRoot, cli, cookieName,
    cliUseTsx: env.DSH_AUTH_CLI_USE_TSX === '1',
    sharedPatch: env.DSH_AUTH_SHARED_PATCH,
    workflowEntry: env.DSH_AUTH_WORKFLOW_ENTRY,
    workflowPatch: env.DSH_AUTH_WORKFLOW_PATCH,
    maxAgeSeconds: positive('DSH_AUTH_MAX_AGE_SECONDS', defaults.maxAgeSeconds),
    statusCacheSeconds: positive('DSH_AUTH_STATUS_CACHE_SECONDS', defaults.statusCacheSeconds),
    maxHosts: positive('DSH_AUTH_MAX_HOSTS', defaults.maxHosts),
    iam: {
      loginUrl: endpoint('DSH_AUTH_IAM_LOGIN_URL'),
      verifyUrl: endpoint('DSH_AUTH_IAM_VERIFY_URL'),
      userStatusUrl: endpoint('DSH_AUTH_IAM_STATUS_URL'),
      authorizeUrl: endpoint('DSH_AUTH_IAM_AUTHORIZE_URL'),
      exchangeUrl: endpoint('DSH_AUTH_IAM_EXCHANGE_URL'),
      serviceToken: required('DSH_AUTH_IAM_SERVICE_TOKEN'),
    },
  }
}

/** Validated gateway settings. */
export type AuthConfig = ReturnType<typeof loadConfig>
