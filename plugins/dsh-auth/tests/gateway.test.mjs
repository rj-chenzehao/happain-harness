import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import AuthWebServer from '../lib/index.js'

test('serves only the login page and its built assets to anonymous callers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-auth-gateway-'))
  Object.assign(process.env, {
    DSH_AUTH_PUBLIC_URL: 'https://dsh.example.test',
    DSH_AUTH_WORKSPACE_ROOT: root,
    DSH_AUTH_CLI: fileURLToPath(new URL('../../../apps/cli/lib/bin.js', import.meta.url)),
    DSH_AUTH_IAM_LOGIN_URL: 'https://iam.example.test/login',
    DSH_AUTH_IAM_VERIFY_URL: 'https://iam.example.test/verify',
    DSH_AUTH_IAM_STATUS_URL: 'https://iam.example.test/status',
    DSH_AUTH_IAM_AUTHORIZE_URL: 'https://iam.example.test/authorize',
    DSH_AUTH_IAM_EXCHANGE_URL: 'https://iam.example.test/exchange',
    DSH_AUTH_IAM_SERVICE_TOKEN: 'test-only',
  })
  const ctx = new Context()
  try {
    const fiber = ctx.plugin(AuthWebServer, { host: '127.0.0.1', port: 0, compression: 'none' })
    await fiber.await()
    const port = ctx.webServer.port
    assert.ok(port)
    const get = (path, headers, method = 'GET') => new Promise((resolve, reject) => {
      const req = request({ port, host: '127.0.0.1', path, method, headers: { Host: 'dsh.example.test', ...headers } }, res => {
        const buffer = []
        res.on('data', part => buffer.push(part))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(buffer).toString() }))
      })
      req.on('error', reject)
      req.end()
    })
    const login = await get('/login')
    assert.equal(login.status, 200)
    assert.match(login.body, /content="https:\/\/iam.example.test\/login"/)
    const asset = login.body.match(/src="(\/login\/assets\/[^\"]+)"/)[1]
    assert.equal((await get(asset)).status, 200)
    assert.equal((await get('/login/assets/missing.js')).status, 404)
    assert.equal((await get('/', { 'Sec-Fetch-Mode': 'navigate' })).headers.location, '/login')
    assert.equal((await get('/api/session/list')).status, 401)
    assert.equal((await get('/auth/callback?token=invalid', { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
    assert.equal((await get('/login', { Host: 'other.example.test' })).status, 403)
    if (process.env.DSH_AUTH_TEST_WORKER === '1') {
      const original = globalThis.fetch
      let consumed = false
      globalThis.fetch = async (url, init) => {
        if (String(url) === 'https://iam.example.test/verify') {
          assert.deepEqual(JSON.parse(init.body), { token: 'fixture-ticket' })
          if (consumed) return Response.json({ code: 1, msg: 'consumed' })
          consumed = true
          return Response.json({ code: 0, msg: 'ok', data: { userId: 'gateway-fixture' } })
        }
        if (String(url) === 'https://iam.example.test/status') return Response.json({ code: 0, data: { active: true } })
        throw new Error('Unexpected IAM URL')
      }
      try {
        const callback = () => get('/auth/callback?token=fixture-ticket', { 'Sec-Fetch-Site': 'same-origin' })
        const admitted = await callback()
        assert.equal(admitted.headers.location, '/')
        const cookie = admitted.headers['set-cookie'][0].split(';')[0]
        assert.equal((await get('/', { cookie })).status, 200)
        assert.equal((await get('/auth/session', { cookie })).status, 204)
        assert.equal((await callback()).headers.location, '/login?error=ticket')
        const logout = await get('/auth/logout', { cookie, Origin: 'https://dsh.example.test' }, 'POST')
        assert.equal(logout.headers.location, '/login')
        assert.equal((await get('/auth/session', { cookie })).status, 401)
      } finally {
        globalThis.fetch = original
      }
    }
    if (process.env.DSH_AUTH_TEST_BROWSER === '1') {
      const { chromium } = await import(new URL('../../../apps/web/node_modules/playwright/index.mjs', import.meta.url).href)
      const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
      const browser = await chromium.launch(existsSync(edge) ? { executablePath: edge } : {})
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 700 }, colorScheme: 'dark' })
        await page.route('http://dsh.example.test/**', async route => {
          const pathname = new URL(route.request().url()).pathname
          const body = await get(pathname)
          if (/\.(js|css)$/.test(pathname)) {
            await route.fulfill({ status: body.status, contentType: body.headers['content-type'], body: body.body })
          } else await route.fulfill({ status: body.status, headers: body.headers, body: body.body })
        })
        await page.route('https://iam.example.test/login', async route => {
          const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST' }
          if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
          assert.deepEqual(route.request().postDataJSON(), { username: 'fixture', password: 'test-only' })
          await route.fulfill({ status: 200, headers, json: { code: 1, msg: '测试登录失败' } })
        })
        await page.goto('http://dsh.example.test/login')
        await page.getByRole('button', { name: '登录', exact: true }).click()
        await page.getByText('请输入账号').waitFor()
        await page.getByLabel('账号').fill('fixture')
        await page.getByLabel('密码').fill('test-only')
        await page.getByRole('button', { name: '登录', exact: true }).click()
        await page.getByRole('alert').getByText('测试登录失败').waitFor()
      } finally {
        await browser.close()
      }
    }
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
