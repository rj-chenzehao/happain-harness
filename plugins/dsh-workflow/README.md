# Happain shared workflows

English | [中文](README.zh.md)

The IAM Web profile gives all signed-in members shared workflow cards, a React canvas, agent configurations, and run history. Members edit and publish together. The run initiator handles approvals and cancellation, and the creator handles archiving. Publishing pins the graph and shared agent configuration. Run details show the version's inputs, outputs, steps, loop iterations, and artifacts.

## Enable the plugin

Configure sign-in and HTTPS with the [IAM gateway instructions](../dsh-auth/README.md). Build from this checkout.

```powershell
pnpm run build:artifacts
pnpm --dir plugins/dsh-auth install --frozen-lockfile
pnpm --dir plugins/dsh-auth build
pnpm --dir plugins/dsh-workflow install --frozen-lockfile
pnpm --dir plugins/dsh-workflow typecheck
pnpm --dir plugins/dsh-workflow build
```

Set these variables in the IAM gateway process environment. Use absolute paths. Keep the database and file directory under the exclusive control of the gateway and Worker accounts.

| Environment variable | Configuration |
| --- | --- |
| DSH_AUTH_WORKFLOW_ENTRY | The plugin's `lib/gateway.js` |
| DSH_AUTH_WORKFLOW_PATCH | The plugin's `worker.patch.yml` |
| DSH_WORKFLOW_DATABASE | Absolute SQLite file path, such as `D:/happain-data/workflows.sqlite` |
| DSH_WORKFLOW_FILES | Shared run file root, such as `D:/happain-data/workflow-files` |
| DSH_WORKFLOW_PARALLELISM | Concurrent nodes per run, from 1 to 32, with a default of 4 |
| DSH_WORKFLOW_TASK_TIMEOUT_MS | Worker task deadline, defaulting to 120000 milliseconds |
| DSH_WORKFLOW_BUSINESS_TOOLS | JSON array of installed business tools available to shared runs, defaulting to an empty array |

Use one gateway per SQLite file. Files use UTF-8, with a 512 KiB limit per upload or artifact and a 1 MiB JSON limit per start request. Use separate database and file paths for each environment.

## Business tools and agents

All run members can read inputs, outputs, and artifacts. `workflow_read_file` reads text uploaded to the current run by filename and `workflow_write_artifact` writes a separately named shared artifact. Tools run through the Worker's DSH pipeline. Deployers install business tools into Workers. Each registered execution requests IAM permission for `tool/<tool-name>/execute` as the initiator. Register cancellable tools that can use shared data and produce output visible to all members. Business tools can use the Worker's per-user IAM credential exchange as needed.

Agent presets and models come from the Worker directory. Individual prompts and shared agent configuration use the same execution scope. Inputs are appended as JSON and turns are stored in a separate DSH Session. With no declared output fields the agent returns a result containing `text`. With declared fields the final JSON object is validated. Conditions support equality, inequality, numeric comparisons, and existence checks. Input mappings use dot-separated paths and loop iterations start at 1.

## Manage runs

Save and publish from the canvas, then run that version. Multiple outgoing edges can run in parallel. Conditions select the first matching rule or use the default edge. Item and conditional loops run their subgraphs one iteration at a time. Approvals can pause any iteration. The same-origin `/api/workflows/v1` serves the inputs, outputs, steps, and artifacts. The detail view follows SSE updates and catches up by event sequence number.

The gateway keeps running when the page closes. On restart it recovers waiting and undispatched tasks. Dispatched steps with uncommitted results become interrupted. Check business results before rerunning to avoid duplicate writes. Cancellation signals active Workers and waits for them to settle before the final state. Archived workflow history remains available.

To back up, stop the gateway and wait for Workers to exit. Copy the SQLite main file and any WAL and SHM files together with the shared file directory. Restore them with the same gateway configuration before restarting. Use these commands during development and maintenance.

```powershell
pnpm --dir plugins/dsh-workflow test
$env:DSH_WORKFLOW_TEST_WEB = '1'
pnpm --dir plugins/dsh-workflow test
```

The two-member Web test requires Playwright Chromium or Windows Edge, OpenSSL, and builds of DSH and both plugins. Set `DSH_WORKFLOW_TEST_OPENSSL` to specify OpenSSL. The test uses temporary SQLite, test IAM sessions, and a compatible local model service.
