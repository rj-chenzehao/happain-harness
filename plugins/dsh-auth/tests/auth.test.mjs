import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Iam, Sessions, cookieValue } from '../lib/auth.js'
import { loadConfig } from '../lib/config.js'
import { parts } from '../lib/workspace-files.js'
import { userDirectory } from '../lib/users.js'
import { resolve } from 'node:path'

export const environment = {
  DSH_AUTH_PUBLIC_URL: 'https://dsh.example.test',
  DSH_AUTH_WORKSPACE_ROOT: resolve('test-workspaces'),
  DSH_AUTH_CLI: resolve('test-cli.js'),
  DSH_AUTH_IAM_LOGIN_URL: 'https://iam.example.test/login',
  DSH_AUTH_IAM_VERIFY_URL: 'https://iam.example.test/verify',
  DSH_AUTH_IAM_STATUS_URL: 'https://iam.example.test/status',
  DSH_AUTH_IAM_AUTHORIZE_URL: 'https://iam.example.test/authorize',
  DSH_AUTH_IAM_EXCHANGE_URL: 'https://iam.example.test/exchange',
  DSH_AUTH_IAM_SERVICE_TOKEN: 'test-service',
}

test('exchanges a ticket using the fixed IAM request and validates the returned user ID', async () => {
  const { iam } = loadConfig(environment)
  const client = new Iam(iam, async (url, request) => {
    assert.equal(url.href, iam.verifyUrl.href)
    assert.deepEqual(JSON.parse(request.body), { token: 'one-time' })
    assert.equal(request.headers.has('Authorization'), false)
    return Response.json({ code: 0, msg: 'ok', data: { userId: 'A' } })
  })
  assert.deepEqual(await client.verify('one-time'), { userId: 'A' })
})

test('coalesces validation and revokes active connections for only the disabled identity', async () => {
  let now = 0
  let calls = 0
  let enabled = true
  const config = loadConfig(environment)
  const iam = new Iam(config.iam, async (_url, request) => {
    calls++
    assert.equal(request.headers.get('Authorization'), 'Bearer test-service')
    const { userId } = JSON.parse(request.body)
    return Response.json({ code: 0, data: { active: userId !== 'A' || enabled } })
  })
  const sessions = new Sessions(config, iam, () => now)
  const a = sessions.create({ userId: 'A' })
  const b = sessions.create({ userId: 'B' })
  await Promise.all([sessions.active('A'), sessions.active('A')])
  assert.equal(calls, 1)
  assert.equal(sessions.get(sessions.cookie(a)), a)
  assert.match(sessions.cookie(a), /Path=\/; HttpOnly; Secure; SameSite=Lax/)
  enabled = false
  now = 30001
  await sessions.sweep()
  assert.equal(sessions.get(sessions.cookie(a)), undefined)
  assert.equal(a.abort.signal.aborted, true)
  assert.equal(b.abort.signal.aborted, false)
  sessions.close()
  assert.equal(b.abort.signal.aborted, true)
})

test('rejects ambiguous cookies and unsafe Windows names', () => {
  assert.equal(cookieValue('id=first; id=second', 'id'), undefined)
  assert.deepEqual(parts('中文/a.md'), ['中文', 'a.md'])
  for (const value of ['../a', 'C:/a', '\\host\\share', 'a//b', 'x/COM1.txt', 'x/NUL', 'x/.', 'x/name.', 'x/name ', 'x/file:stream']) {
    assert.equal(parts(value), undefined, value)
  }
  assert.match(userDirectory('../../a'), /^[a-f0-9]{64}$/)
  assert.notEqual(userDirectory('a'), userDirectory('A'))
})
