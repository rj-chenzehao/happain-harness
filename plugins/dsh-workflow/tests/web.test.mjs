import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const pathname = url => fileURLToPath(new URL(url, import.meta.url))
const api = '/api/workflows/v1'
const edge = (from, to) => ({ id: from + '-' + to, from, to })
const node = (id, kind, x, settings = {}) => ({ id, kind, name: id, x, y: 110, ...settings })
const literal = value => ({ kind: 'literal', value })
const ref = (node, ...path) => ({ kind: 'ref', source: 'node', node, path })

test('two authenticated accounts share a graph, execute a real Worker, and approve from the React panel', { timeout: 180000, skip: process.env.DSH_WORKFLOW_TEST_WEB !== '1' }, async () => {
  const { chromium } = await import(new URL('../../../apps/web/node_modules/playwright/index.mjs', import.meta.url).href)
  const { Context } = await import(new URL('../../dsh-auth/node_modules/@deepseek-ai/cordis/lib/index.js', import.meta.url).href)
  const { default: AuthWebServer } = await import('../../dsh-auth/lib/index.js')
  const root = await mkdtemp(join(tmpdir(), 'happain-workflow-web-'))
  const certificate = join(root, 'localhost.pem')
  const key = join(root, 'localhost.key')
  const openssl = process.env.DSH_WORKFLOW_TEST_OPENSSL ?? 'openssl'
  const env = { ...process.env }
  const fetchOriginal = globalThis.fetch
  const ctx = new Context()
  let browser
  let iamServer
  const modelPrompts = []
  const modelServer = createServer(async (req, res) => {
    if (!req.url.endsWith('/chat/completions')) { res.writeHead(404).end(); return }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const prompt = JSON.parse(Buffer.concat(chunks).toString())
    modelPrompts.push(prompt)
    const chunk = (delta, finish_reason) => JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-chat', choices: [{ index: 0, delta, finish_reason }] })
    const nl = String.fromCharCode(10, 10)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + chunk({ role: 'assistant', content: 'fixture summary' }, null) + nl + 'data: ' + chunk({}, 'stop') + nl + 'data: [DONE]' + nl)
  })
  try {
    await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
    const modelPort = modelServer.address().port
    const sharedPatch = join(root, 'model.patch.yml')
    await writeFile(sharedPatch, [
      '- id: llm-pi-ai', '  config:', '    providers:', '      fixture:', '        api: openai-completions',
      '        baseURL: http://127.0.0.1:' + modelPort + '/v1', '        apiKeyEnv: DSH_WORKFLOW_TEST_MODEL_KEY', '        models:', '          - id: fixture-chat',
      '- insert:', '    - id: fixture-report', '      name: ' + new URL('./business-tool.fixture.mjs', import.meta.url).href,
    ].join(String.fromCharCode(10)))
    execFileSync(openssl, ['req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', certificate], { stdio: 'ignore', env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' } })
    iamServer = createTlsServer({ cert: await readFile(certificate), key: await readFile(key) }, async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { userId, resourceType, resourceId, action } = JSON.parse(Buffer.concat(chunks).toString())
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: 0, data: { allowed: userId === 'alice' && resourceType === 'tool' && resourceId === 'fixture_report' && action === 'execute' } }))
    })
    await new Promise(resolve => iamServer.listen(0, '127.0.0.1', resolve))
    const port = await new Promise(resolve => {
      const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
    })
    const origin = 'https://127.0.0.1:' + port
    Object.assign(process.env, {
      DSH_AUTH_PUBLIC_URL: origin, DSH_AUTH_WORKSPACE_ROOT: join(root, 'users'), DSH_AUTH_CLI: pathname('../../../apps/cli/lib/bin.js'),
      DSH_AUTH_IAM_LOGIN_URL: 'https://iam.example.test/login', DSH_AUTH_IAM_VERIFY_URL: 'https://iam.example.test/verify',
      DSH_AUTH_IAM_STATUS_URL: 'https://iam.example.test/status', DSH_AUTH_IAM_AUTHORIZE_URL: 'https://127.0.0.1:' + iamServer.address().port + '/authorize',
      DSH_AUTH_IAM_EXCHANGE_URL: 'https://iam.example.test/exchange', DSH_AUTH_IAM_SERVICE_TOKEN: 'fixture-only',
      DSH_AUTH_WORKFLOW_ENTRY: pathname('../lib/gateway.js'), DSH_AUTH_WORKFLOW_PATCH: pathname('../worker.patch.yml'), DSH_AUTH_SHARED_PATCH: sharedPatch,
      DSH_WORKFLOW_DATABASE: join(root, 'workflows.sqlite'), DSH_WORKFLOW_FILES: join(root, 'files'), DSH_WORKFLOW_TEST_MODEL_KEY: 'fixture-key',
      DSH_AUTH_WORKER_DIAGNOSTICS: '1', DSH_TELEMETRY_MODE: 'DISABLED',
      DSH_WORKFLOW_BUSINESS_TOOLS: JSON.stringify(['fixture_report']), NODE_EXTRA_CA_CERTS: certificate,
    })
    const tokens = new Set(['alice', 'bob'])
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://iam.example.test/verify') {
        const { token } = JSON.parse(init.body)
        return tokens.delete(token) ? Response.json({ code: 0, data: { userId: token } }) : Response.json({ code: 1 })
      }
      if (String(url) === 'https://iam.example.test/status') return Response.json({ code: 0, data: { active: true } })
      return fetchOriginal(url, init)
    }
    await ctx.plugin(AuthWebServer, { host: '127.0.0.1', port, tls: { certFile: certificate, keyFile: key }, compression: 'none' }).await()
    const edgeBinary = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    browser = await chromium.launch(existsSync(edgeBinary) ? { executablePath: edgeBinary } : {})
    const login = async (name, colorScheme, width) => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'en-US', colorScheme, viewport: { width, height: 850 } })
      const result = await context.request.get(origin + '/auth/callback?token=' + name, { headers: { 'Sec-Fetch-Site': 'same-origin' }, maxRedirects: 0, timeout: 90000 })
      assert.equal(result.status(), 303, await result.text())
      assert.equal(result.headers().location, '/')
      return context
    }
    assert.equal((await (await browser.newContext({ ignoreHTTPSErrors: true })).request.get(origin + api + '/workflows')).status(), 401)
    const [alice, bob] = await Promise.all([login('alice', 'light', 1440), login('bob', 'dark', 390)])
    const send = async (account, path, method = 'GET', data, status = 200) => {
      const response = await account.request.fetch(origin + api + path, { headers: { Origin: origin }, method, data })
      assert.equal(response.status(), status, await response.text())
      return await response.json()
    }
    const catalog = await send(alice, '/catalog')
    assert.ok(catalog.presets.includes('chat'))
    assert.ok(catalog.models.some(model => model.provider === 'fixture' && model.model === 'fixture-chat'))
    assert.ok(catalog.tools.some(tool => tool.id === 'fixture_report'))
    assert.ok(!(await send(bob, '/catalog')).tools.some(tool => tool.id === 'fixture_report'))
    assert.equal((await alice.request.get(origin + '/_happain/workflow-worker/catalog')).status(), 404)
    const config = { preset: 'chat', provider: 'fixture', model: 'fixture-chat', prompt: 'Summarize the shared input' }
    const savedAgent = await send(alice, '/agents', 'POST', { ...config, name: 'Shared summarizer' })
    const graph = {
      nodes: [node('Source', 'start', 0, { fields: [] }), node('Read', 'tool', 190, { tool: 'workflow_read_file', args: { name: literal('fixture.txt') } }),
        node('Agent', 'agent', 380, { agent: { kind: 'saved', id: savedAgent.id }, input: { text: ref('Read') }, output: [] }),
        node('Review', 'wait', 570, { message: 'Review the result', input: { summary: ref('Agent', 'text') } }),
        node('Business', 'tool', 760, { tool: 'fixture_report', args: { summary: ref('Agent', 'text') } }),
        node('Write', 'tool', 950, { tool: 'workflow_write_artifact', args: { name: literal('report.txt'), content: ref('Business') } }),
        node('End', 'end', 1140, { output: { artifact: ref('Write', 'artifact') } })],
      edges: [edge('Source', 'Read'), edge('Read', 'Agent'), edge('Agent', 'Review'), edge('Review', 'Business'), edge('Business', 'Write'), edge('Write', 'End')],
    }
    const draft = { name: 'Shared report', description: 'Fixture workflow', graph }
    const workflow = await send(alice, '/workflows', 'POST', draft, 201)
    assert.equal((await send(bob, '/workflows'))[0].id, workflow.id)
    const updated = await send(bob, '/workflows/' + workflow.id, 'PUT', { ...draft, revision: workflow.revision })
    await send(alice, '/workflows/' + workflow.id, 'PUT', { ...draft, revision: workflow.revision }, 409)
    const released = await send(alice, '/workflows/' + workflow.id + '/publish', 'POST', { revision: updated.revision }, 201)
    const run = await send(alice, '/runs', 'POST', { versionId: released.id, request: randomUUID(), input: {}, files: [{ name: 'fixture.txt', content: 'Shared input' }] }, 201)
    const until = async (status) => {
      for (let tries = 0; tries < 150; tries++) {
        const result = await send(alice, '/runs/' + run.id)
        if (result.status === status) return result
        assert.ok(!['failed', 'interrupted'].includes(result.status), JSON.stringify(result.steps))
        await delay(200)
      }
      assert.fail('Run did not reach ' + status)
    }
    const waiting = await until('waiting')
    assert.equal(waiting.steps.Read.output, 'Shared input')
    assert.equal(waiting.steps.Agent.output.text, 'fixture summary')
    assert.ok(modelPrompts.some(prompt => JSON.stringify(prompt.messages).includes('Shared input')))
    assert.deepEqual((await send(bob, '/runs/' + run.id)).steps, waiting.steps)
    await send(bob, '/runs/' + run.id + '/approval', 'POST', { step: 'Review', approved: true }, 403)
    const page = await alice.newPage()
    page.on('pageerror', error => console.error(error))
    await page.goto(origin)
    try { await page.getByRole('button', { name: 'Workflows', exact: true }).click({ timeout: 15000 }) }
    catch (error) { throw new Error((await page.locator('body').innerText()).slice(0, 2400), { cause: error }) }
    await page.getByRole('button', { name: 'Shared report', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Shared report', exact: true }).click()
    await page.getByRole('button', { name: 'Publish', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Run history', exact: true }).click()
    await page.getByRole('button', { name: /Shared report.*Waiting/ }).click()
    await page.getByRole('button', { name: /Review.*Waiting/ }).last().click()
    await page.getByRole('button', { name: 'Approve', exact: true }).click()
    const done = await until('succeeded')
    assert.equal(done.steps.Business.output, 'fixture summary')
    assert.equal((await bob.request.get(origin + api + '/runs/' + run.id + '/files/' + done.output.artifact)).status(), 200)
    const inline = {
      nodes: [node('Start', 'start', 0, { fields: [] }),
        node('Inline', 'agent', 200, { agent: { kind: 'inline', config: { ...config, prompt: 'Inline fixture' } }, input: {}, output: [] }),
        node('Business', 'tool', 400, { tool: 'fixture_report', args: { summary: ref('Inline', 'text') } }),
        node('End', 'end', 600, { output: {} })],
      edges: [edge('Start', 'Inline'), edge('Inline', 'Business'), edge('Business', 'End')],
    }
    const other = await send(alice, '/workflows', 'POST', { name: 'Inline task', description: '', graph: inline }, 201)
    const inlineVersion = await send(alice, '/workflows/' + other.id + '/publish', 'POST', { revision: other.revision }, 201)
    const denied = await send(bob, '/runs', 'POST', { versionId: inlineVersion.id, request: randomUUID(), input: {} }, 201)
    let deniedRun
    for (let tries = 0; tries < 100; tries++) {
      deniedRun = await send(bob, '/runs/' + denied.id)
      if (deniedRun.status === 'failed') break
      await delay(100)
    }
    assert.equal(deniedRun.steps.Inline.output.text, 'fixture summary')
    assert.equal(deniedRun.steps.Business.status, 'failed')
    assert.match(deniedRun.steps.Business.error, /cannot perform this action/)
    const narrow = await bob.newPage()
    await narrow.goto(origin)
    await narrow.getByRole('button', { name: 'Open sidebar', exact: true }).click()
    await narrow.getByRole('button', { name: 'Workflows', exact: true }).click()
    await narrow.getByRole('button', { name: 'Shared report', exact: true }).waitFor()
    const closeSidebar = narrow.getByRole('button', { name: 'Close sidebar', exact: true })
    if (await closeSidebar.isVisible()) await closeSidebar.click()
    await narrow.waitForFunction(() => document.fonts.status === 'loaded' && document.querySelector('h1')?.getBoundingClientRect().left >= 8)
    assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    const preview = process.env.DSH_WORKFLOW_TEST_PREVIEW
    if (preview) {
      await page.screenshot({ path: join(preview, 'workflow-run.png') })
      await narrow.screenshot({ path: join(preview, 'workflow-list-narrow.png') })
    }
    await narrow.getByRole('button', { name: 'New workflow', exact: true }).click()
    const dialog = narrow.getByRole('dialog')
    await dialog.getByLabel('Name', { exact: true }).fill('Narrow draft')
    await dialog.getByRole('button', { name: 'New workflow', exact: true }).click()
    await narrow.getByRole('button', { name: 'Condition', exact: false }).click()
    await narrow.getByRole('button', { name: 'Save draft', exact: true }).click()
    await narrow.getByText('Draft saved', { exact: true }).waitFor()
  } finally {
    globalThis.fetch = fetchOriginal
    await browser?.close()
    await ctx.fiber.dispose()
    await new Promise(resolve => modelServer.close(resolve))
    if (iamServer) await new Promise(resolve => iamServer.close(resolve))
    process.env = env
    await rm(root, { recursive: true, force: true })
  }
})
