# DSH Web 外部 IAM 登录

[English](README.md) | 中文

本插件用于受限 Windows Web 部署。统一入口托管 React 登录页，认证通过后通过 DSH 会话 Cookie 将页面、HTTP、SSE 和 WebSocket 转发到账号专属的 DSH profile 进程。用户实例从配置的总目录恢复工作区和 DSH 数据。

## 需要修改的配置

[src/config.ts](src/config.ts) 集中定义配置默认值和环境变量。更换地址只需修改部署环境并重启入口。登录前端的构建产物可以继续使用。

| 环境变量 | 用途 |
| --- | --- |
| DSH_AUTH_PUBLIC_URL | 浏览器使用的 HTTPS origin，含必要的端口 |
| DSH_AUTH_WORKSPACE_ROOT | Windows 绝对路径，保存各账号工作区与 DSH 数据 |
| DSH_AUTH_CLI | 已构建的 DSH CLI 入口绝对路径，仓库构建位置为 apps/cli/lib/bin.js |
| DSH_AUTH_IAM_LOGIN_URL | 登录页使用的 IAM 登录 URL |
| DSH_AUTH_IAM_VERIFY_URL | Host 使用的 IAM 一次性票据校验 URL |
| DSH_AUTH_IAM_STATUS_URL | IAM 用户状态服务 URL |
| DSH_AUTH_IAM_AUTHORIZE_URL | IAM 执行授权服务 URL |
| DSH_AUTH_IAM_EXCHANGE_URL | IAM 业务授权交换 URL |
| DSH_AUTH_IAM_SERVICE_TOKEN | 状态、权限和交换接口的 Bearer 凭据 |
| DSH_AUTH_COOKIE_NAME | 默认 __Host-dsh_session |
| DSH_AUTH_MAX_AGE_SECONDS | 默认 28800 秒 |
| DSH_AUTH_STATUS_CACHE_SECONDS | 默认 30 秒 |
| DSH_AUTH_MAX_HOSTS | 默认最多 16 个用户实例 |
| DSH_AUTH_SHARED_PATCH | 可选的管理员维护的绝对路径，用于自定义模型及共享定义 |
| DSH_AUTH_WORKFLOW_ENTRY / DSH_AUTH_WORKFLOW_PATCH | 可选工作流模块及 Worker patch 的绝对路径，配套见 [共享工作流插件](../dsh-workflow/README.zh.md) |

IAM 登录和票据校验分别接收 POST { username, password } 和 POST { token }，使用 code、msg、data 回包。登录成功时 data.token 必填，校验成功时 data.userId 必填。跨域登录需允许 DSH Web origin 的 CORS 请求。IAM 须原子消费一次性票据。TLS 反向代理应保留公开 Host，并从访问日志删除 /auth/callback 查询串。回调要求浏览器发送同源 Fetch Metadata。

状态查询接收 POST { userId } 并返回 data.active。执行授权接收 POST { userId, resourceType, resourceId, action } 并返回 data.allowed。业务授权交换接收 POST { userId, audience, scopes } 并返回 data.accessToken、data.expiresIn。Host 适配器可通过 ctx.dshAuthIam 调用已绑定当前用户的 IAM 操作。

## 构建和启动

使用 DSH 对应版本的已构建运行时。从仓库构建 DSH 时，先运行根目录的 pnpm run build:artifacts。

    pnpm --dir plugins/dsh-auth install --frozen-lockfile
    pnpm --dir plugins/dsh-auth run build
    pnpm --dir plugins/dsh-auth test
    pnpm dsh --profile web --patch ./plugins/dsh-auth/cordis.patch.yml --no-open --tls-cert '<证书路径>' --tls-key '<私钥路径>' --trusted-host '<公开主机名>'

Host 源码在 src，登录工程在 login-web。构建先对登录页做类型检查并输出 login-web/dist，再将 Host 端 TypeScript 编译到 lib。同一插件目录携带入口和用户 profile patch。使用 pnpm pack 分发时保留目录结构，从实际解包路径加载入口 patch。DSH 自身安装提供同版本的运行时依赖。

通过 DSH_AUTH_SHARED_PATCH 配置自定义模型。

    - id: llm-pi-ai
      config:
        providers:
          company-model:
            api: openai-completions
            baseURL: https://model.example.com/v1
            apiKeyEnv: COMPANY_MODEL_API_KEY
            models:
              - id: company-chat

Windows 双用户 Host 测试使用构建过的本仓库 CLI 和 Web 产物。在 PowerShell 设置 $env:DSH_AUTH_TEST_WORKER = '1' 后运行插件测试。

入口重启后要重新登录。用户实例继续使用各自的持久数据。工作区功能由文件面板提供，上传上限为 25 MiB。首版的工作区访问通过 RPC 白名单和文件 API 限制。宿主机管理员负责工作区总目录 ACL。用户实例持续运行直至进程退出或入口服务停止，并计入实例上限。

当前 Worker 暴露受限对话和文件能力，模型侧 Skill 工具执行前检查 IAM 权限。启用共享工作流后，网关按登录身份提供共享 API，账号 Worker 中的工作流 Agent 使用插件提供的共享工具策略。常规对话继续使用原有的 IAM 工具策略，MCP 执行保持禁用。
