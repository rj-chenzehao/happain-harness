# Happain 共享工作流

[English](README.md) | 中文

工作流通过 IAM Web profile 向所有登录成员提供共享卡片、React 画布、Agent 配置和运行历史。成员共同编辑和发布，发起人负责人工审批及取消，创建者负责归档。流程发布后固定图定义和共享 Agent 配置。Run 详情展示该版本的输入、输出、步骤、循环轮次和产物。

## 启用

先依照 [IAM 网关说明](../dsh-auth/README.zh.md) 配置登录和 HTTPS。从本仓库工作区构建：

```powershell
pnpm run build:artifacts
pnpm --dir plugins/dsh-auth install --frozen-lockfile
pnpm --dir plugins/dsh-auth build
pnpm --dir plugins/dsh-workflow install --frozen-lockfile
pnpm --dir plugins/dsh-workflow typecheck
pnpm --dir plugins/dsh-workflow build
```

在启动 IAM 网关的进程环境设置以下变量。路径均使用绝对路径。数据库与文件目录应由网关和 Worker 进程账号独占管理。

| 环境变量 | 配置 |
| --- | --- |
| DSH_AUTH_WORKFLOW_ENTRY | 本插件的 `lib/gateway.js` |
| DSH_AUTH_WORKFLOW_PATCH | 本插件的 `worker.patch.yml` |
| DSH_WORKFLOW_DATABASE | SQLite 文件的绝对路径，如 `D:/happain-data/workflows.sqlite` |
| DSH_WORKFLOW_FILES | 共享运行文件根目录，如 `D:/happain-data/workflow-files` |
| DSH_WORKFLOW_PARALLELISM | 每次运行最多并行执行的节点数，默认 4，取值 1–32 |
| DSH_WORKFLOW_TASK_TIMEOUT_MS | 单次 Worker 任务的时限，默认 120000 毫秒 |
| DSH_WORKFLOW_BUSINESS_TOOLS | 可用于共享运行的已安装业务工具名称 JSON 数组，默认空数组 |

同一个 SQLite 文件由一个网关使用。文件使用 UTF-8，每个上传文件或产物上限 512 KiB，发起运行请求的 JSON 上限为 1 MiB。建议为每套环境配置各自的数据库和文件目录。

## 业务工具与 Agent

所有运行成员都可读取输入、输出与产物。工具 `workflow_read_file` 可以按文件名读取本次运行上传的文本，`workflow_write_artifact` 写入单独命名的共享产物。工具项通过 Worker 的 DSH 工具管线运行。业务工具由部署者安装到 Worker，登记后每次执行都用发起人请求 IAM 的 `tool/<工具名>/execute` 权限。只有适用共享数据、输出可以全员查看并支持取消的工具适合登记。业务工具按需使用 Worker 的逐用户 IAM 凭据交换。

Agent 预设和模型来自 Worker 目录。独立提示词与共享 Agent 配置均使用同一执行范围。Agent 输入追加为 JSON，使用独立 DSH Session 保存回合。无输出字段时返回含 `text` 的正文结果，声明字段时校验最终输出的 JSON 对象。条件比较提供相等、不等、数字大小比较和存在判断。输入映射路径以点分隔，循环轮次从 1 开始。

## 运行管理

先在画布保存并发布，然后用该版本运行。流程可一次连出多条边进行并行执行。条件节点按顺序选择首条命中的规则，未命中时走默认连线。逐项循环和条件循环的子图逐轮执行，人工等待可出现在任何一轮。运行中的输入、输出、步骤与产物通过同源 `/api/workflows/v1` 提供，详情用 SSE 跟踪变化并按事件序号补齐。

关闭页面后网关继续运行任务。网关重启时恢复等待和未派发任务。已经派发、结果未提交的步骤进入「已中断」。在重新发起前检查关联的业务结果，避免重复写入。取消会向执行中的 Worker 发送信号，终态等待 Worker 结算。归档流程的历史可以继续查看。

备份时先停止网关并等待 Worker 退出，再一起复制 SQLite 主文件及其现存 WAL 和 SHM 文件、共享文件目录。恢复到同一网关配置后重新启动。开发与维护命令：

```powershell
pnpm --dir plugins/dsh-workflow test
$env:DSH_WORKFLOW_TEST_WEB = '1'
pnpm --dir plugins/dsh-workflow test
```

双成员 Web 测试需要可用的 Playwright Chromium 或 Windows Edge、OpenSSL，以及已构建的 DSH 与两套插件。可用 `DSH_WORKFLOW_TEST_OPENSSL` 指定 OpenSSL 路径。测试使用临时 SQLite、测试 IAM 会话和本地兼容模型服务。
