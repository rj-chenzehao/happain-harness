# External IAM sign-in for DSH Web

English | [中文](README.zh.md)

This plugin supports restricted Windows Web deployments. The gateway serves a React sign-in page and uses a DSH session cookie after authentication to proxy pages, HTTP, SSE, and WebSocket traffic to the account's DSH profile process. Each instance restores workspaces and DSH data from the configured root.

## Deployment configuration

[src/config.ts](src/config.ts) defines defaults and environment variables. To change an address, update the deployment environment and restart the gateway. The existing sign-in build can be reused.

| Environment variable | Purpose |
| --- | --- |
| DSH_AUTH_PUBLIC_URL | Browser-facing HTTPS origin with the port when required |
| DSH_AUTH_WORKSPACE_ROOT | Absolute Windows path for per-account workspaces and DSH data |
| DSH_AUTH_CLI | Absolute path to the built CLI entry, at apps/cli/lib/bin.js in the repository build |
| DSH_AUTH_IAM_LOGIN_URL | IAM sign-in URL used by the sign-in page |
| DSH_AUTH_IAM_VERIFY_URL | IAM one-time ticket verification URL used by the Host |
| DSH_AUTH_IAM_STATUS_URL | IAM user status URL |
| DSH_AUTH_IAM_AUTHORIZE_URL | IAM execution authorization URL |
| DSH_AUTH_IAM_EXCHANGE_URL | IAM business authorization exchange URL |
| DSH_AUTH_IAM_SERVICE_TOKEN | Bearer credential for status, authorization, and exchange |
| DSH_AUTH_COOKIE_NAME | Defaults to __Host-dsh_session |
| DSH_AUTH_MAX_AGE_SECONDS | Defaults to 28800 seconds |
| DSH_AUTH_STATUS_CACHE_SECONDS | Defaults to 30 seconds |
| DSH_AUTH_MAX_HOSTS | Defaults to at most 16 user instances |
| DSH_AUTH_SHARED_PATCH | Optional absolute path to an administrator-maintained patch for custom models and shared definitions |
| DSH_AUTH_WORKFLOW_ENTRY / DSH_AUTH_WORKFLOW_PATCH | Optional absolute paths to the workflow module and Worker patch. See the [shared workflow plugin](../dsh-workflow/README.md) |

IAM sign-in and ticket verification receive POST { username, password } and POST { token }, respectively, and return code, msg, and data. Successful sign-in requires data.token, and verification requires data.userId. Cross-origin sign-in requires CORS from the DSH Web origin. IAM must consume each one-time ticket atomically. The TLS reverse proxy should preserve the public Host and omit the /auth/callback query string from logs. The callback requires same-origin Fetch Metadata from the browser.

Status receives POST { userId } and returns data.active. Authorization receives POST { userId, resourceType, resourceId, action } and returns data.allowed. Business authorization exchange receives POST { userId, audience, scopes } and returns data.accessToken and data.expiresIn. Host adapters can call ctx.dshAuthIam for operations bound to the current user.

## Build and launch

Use the built runtime for the corresponding DSH version. To build from the repository, first run pnpm run build:artifacts at the root.

    pnpm --dir plugins/dsh-auth install --frozen-lockfile
    pnpm --dir plugins/dsh-auth run build
    pnpm --dir plugins/dsh-auth test
    pnpm dsh --profile web --patch ./plugins/dsh-auth/cordis.patch.yml --no-open --tls-cert '<证书路径>' --tls-key '<私钥路径>' --trusted-host '<公开主机名>'

Host source lives in src and the sign-in app in login-web. The build typechecks the sign-in app, writes login-web/dist, and compiles Host TypeScript into lib. The plugin contains the entry and user profile patches. With pnpm pack, preserve the directory structure and load the entry patch from the unpacked location. The DSH installation provides runtime dependencies at the matching version.

Configure custom models through DSH_AUTH_SHARED_PATCH.

    - id: llm-pi-ai
      config:
        providers:
          company-model:
            api: openai-completions
            baseURL: https://model.example.com/v1
            apiKeyEnv: COMPANY_MODEL_API_KEY
            models:
              - id: company-chat

The Windows two-user Host test uses the built CLI and Web outputs. Set $env:DSH_AUTH_TEST_WORKER = '1' in PowerShell before running the plugin tests.

Users sign in again after gateway restart. Instances reuse their persistent data. The file panel provides workspace access with a 25 MiB upload limit. An RPC allowlist and file API restrict workspace access. The Host administrator manages workspace root ACLs. Instances count toward the limit and continue until their process exits or the gateway stops.

The Worker exposes restricted conversation and file capabilities and checks IAM authorization before model-invoked skill tools run. With shared workflows enabled, the gateway serves the shared API under the signed-in identity and the account Worker's workflow agent uses the shared tool policy. Ordinary conversations use the IAM tool policy. MCP execution stays disabled.
