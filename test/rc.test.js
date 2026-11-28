import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRemoteControl, RC_PREFIX } from '../lib/rc.js'

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(key, value) { this.headers[key.toLowerCase()] = value },
    end(text) { this.body = text },
  }
}

function fakeCtx(services) {
  return { get: (name) => services[name] }
}

const SECRET = 'super-secret'

function setup(services = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsr-rc-'))
  const secretFile = path.join(dir, 'secret')
  writeFileSync(secretFile, SECRET)
  const routes = createRemoteControl({
    ctx: fakeCtx(services),
    role: 'remote',
    secretFile,
    pluginVersion: '0.1.0',
    startedAt: Date.now() - 1000,
    home: dir,
  })
  const byPath = new Map(routes.map((r) => [r.path, r]))
  return { routes, byPath, dir, secretFile }
}

const call = async (route, { secret, url = '/' } = {}) => {
  const res = fakeRes()
  const req = { method: 'GET', url, headers: secret ? { 'x-dsr-secret': secret } : {} }
  await route.handler(req, res)
  return { status: res.statusCode, body: JSON.parse(res.body || '{}') }
}

test('whoami needs no secret and reports the role', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get(RC_PREFIX + '/whoami'))
  assert.equal(out.status, 200)
  assert.equal(out.body.role, 'remote')
  assert.ok(out.body.routes.includes('sessions'))
})

test('every other route refuses a request without the secret', async () => {
  const { byPath } = setup()
  for (const suffix of ['/ping', '/sessions', '/ports', '/health']) {
    const out = await call(byPath.get(RC_PREFIX + suffix))
    assert.equal(out.status, 403, suffix)
  }
})

test('a wrong secret is refused', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get(RC_PREFIX + '/ping'), { secret: 'nope' })
  assert.equal(out.status, 403)
})

test('ping reports process facts with a valid secret', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get(RC_PREFIX + '/ping'), { secret: SECRET })
  assert.equal(out.status, 200)
  assert.equal(out.body.pid, process.pid)
  assert.equal(out.body.pluginVersion, '0.1.0')
  assert.match(out.body.nodeVersion, /^\d+\./)
  assert.ok(out.body.bootId)
})

test('sessions answers from sessionController when it exists', async () => {
  const { byPath } = setup({
    sessionController: {
      list: async () => ({ items: [{ sessionId: 'session-a', cwd: '/srv/app', updatedAt: 1000, running: true }] }),
    },
  })
  const out = await call(byPath.get(RC_PREFIX + '/sessions'), { secret: SECRET })
  assert.equal(out.status, 200)
  assert.equal(out.body.rows.length, 1)
  assert.equal(out.body.rows[0].title, 'app')
  assert.equal(out.body.rows[0].running, true)
})

test('sessions prefers a real title from sessionQuery', async () => {
  const { byPath } = setup({
    sessionController: { list: async () => ({ items: [{ sessionId: 'session-a', cwd: '/srv/app', updatedAt: 5 }] }) },
    sessionQuery: {
      listSessions: async () => [{ header: { id: 'session-a', cwd: '/srv/app', createdAt: 3 } }],
      readTitleSnapshots: async (ids) => ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { title: { title: 'Deploy api' } } })),
    },
  })
  const out = await call(byPath.get(RC_PREFIX + '/sessions'), { secret: SECRET })
  assert.equal(out.body.rows[0].title, 'Deploy api')
})

test('sessions falls back to the on-disk session directories', async () => {
  const { byPath, dir } = setup()
  const sessionDir = path.join(dir, '.dsh', 'sessions', '--proj--', 'session-abc')
  mkdirSync(sessionDir, { recursive: true })
  const out = await call(byPath.get(RC_PREFIX + '/sessions'), { secret: SECRET })
  assert.equal(out.status, 200)
  assert.equal(out.body.rows.length, 1)
  assert.equal(out.body.rows[0].id, 'session-abc')
  assert.equal(out.body.rows[0].title, 'abc')
})

test('ports answers a rows array even with no listeners', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get(RC_PREFIX + '/ports'), { secret: SECRET })
  assert.equal(out.status, 200)
  assert.ok(Array.isArray(out.body.rows))
})
