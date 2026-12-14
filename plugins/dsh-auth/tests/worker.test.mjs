import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { UserHosts, internalHeader } from '../lib/users.js'
import { loadConfig } from '../lib/config.js'

test('isolates two profile workers and rejects direct access', { timeout: 125000, skip: process.env.DSH_AUTH_TEST_WORKER !== '1' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-auth-test-'))
  const vars = {
    DSH_AUTH_PUBLIC_URL: 'https://dsh.example.test',
    DSH_AUTH_WORKSPACE_ROOT: root,
    DSH_AUTH_CLI: fileURLToPath(new URL('../../../apps/cli/lib/bin.js', import.meta.url)),
    DSH_AUTH_IAM_LOGIN_URL: 'https://iam.example.test/login',
    DSH_AUTH_IAM_VERIFY_URL: 'https://iam.example.test/verify',
    DSH_AUTH_IAM_STATUS_URL: 'https://iam.example.test/status',
    DSH_AUTH_IAM_AUTHORIZE_URL: 'https://iam.example.test/authorize',
    DSH_AUTH_IAM_EXCHANGE_URL: 'https://iam.example.test/exchange',
    DSH_AUTH_IAM_SERVICE_TOKEN: 'test-only',
  }
  Object.assign(process.env, vars)
  const hosts = new UserHosts(loadConfig(vars))
  function call(host, path, { method = 'GET', body = '', secret = host.secret } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: host.port, path, method,
        headers: { [internalHeader]: secret, 'Content-Length': Buffer.byteLength(body), 'Content-Type': 'application/json' } }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }))
        res.on('error', reject)
      })
      req.setTimeout(10000, () => req.destroy(new Error('worker request timeout')))
      req.on('error', reject)
      req.end(body)
    })
  }
  try {
    const [a, sameA, b] = await Promise.all([hosts.get('a'), hosts.get('a'), hosts.get('b')])
    assert.equal(a, sameA)
    assert.notEqual(a.port, b.port)
    assert.equal((await call(a, '/', { secret: '' })).status, 401)
    assert.equal((await call(a, '/')).status, 200)
    const rpc = async (host, method, args) => {
      const body = JSON.stringify({ type: 'client-request', rpcId: 'fixture-call', method, payload: { args } })
      const result = await call(host, '/api/' + method, { method: 'POST', body })
      assert.equal(result.status, 200)
      return JSON.parse(result.body)
    }
    const rejected = await rpc(a, 'session/create', { request: { cwd: root } })
    assert.match(JSON.stringify(rejected), /remote-access\/denied/)
    const list = await rpc(a, 'session/list', { _request: {} })
    assert.match(JSON.stringify(list), /"items":\[\]/)
    assert.equal((await call(a, '/auth/files?path=report.txt', { method: 'PUT', body: 'private' })).status, 201)
    assert.equal((await call(a, '/auth/files?path=report.txt')).body, 'private')
    assert.equal((await call(b, '/auth/files?path=report.txt')).status, 404)
    assert.equal((await call(b, '/auth/files?path=report.txt', { secret: a.secret })).status, 401)
    assert.equal((await call(a, '/auth/files?path=..%2Fdsh-home')).status, 400)
  } finally {
    await hosts.close()
    await rm(root, { recursive: true, force: true })
  }
})
