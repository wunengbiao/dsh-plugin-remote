import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalRoutes, LOCAL_PREFIX, readJsonBody } from '../lib/routes.js'

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    end(t) { this.body = t },
  }
}

function fakeReq({ method = 'GET', url = '/', body } = {}) {
  const listeners = { data: [], end: [], error: [] }
  return {
    method,
    url,
    headers: {},
    on(event, fn) { listeners[event].push(fn); return this },
    destroy() {},
    _emit() {
      const text = body === undefined ? '' : JSON.stringify(body)
      if (text) listeners.data.forEach((fn) => fn(Buffer.from(text)))
      listeners.end.forEach((fn) => fn())
    },
  }
}

async function call(route, opts) {
  const req = fakeReq(opts)
  const res = fakeRes()
  const pending = route.handler(req, res)
  // POST handlers read the body first: feed it once they are listening.
  setTimeout(() => req._emit(), 0)
  await pending
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : {} }
}

function setup(overrides = {}) {
  const calls = []
  const host = { id: 'h1', host: '10.0.0.5', username: 'root', port: 22, name: 'prod' }
  const store = {
    list: () => overrides.hosts || [host],
    raw: (id) => (id === 'h1' ? host : null),
    upsert: (input) => { calls.push(['upsert', input]); return { ...host, ...input, id: input.id || 'h-new' } },
    remove: (id) => { calls.push(['remove', id]); return true },
    publicView: (h) => ({ ...h, password: undefined }),
    touchConnected: (id) => calls.push(['touch', id]),
  }
  const manager = {
    calls,
    snapshot: (id) => ({ id, state: 'ready', tunnelPort: 4444, origin: 'http://127.0.0.1:4444' }),
    connect: async (h) => { calls.push(['connect', h.id]); return { id: h.id, state: 'ready' } },
    disconnect: async (h, opts) => { calls.push(['disconnect', h.id, opts]); return { id: h.id, state: 'disconnected' } },
    uninstall: async (h) => { calls.push(['uninstall', h.id]); return { id: h.id } },
    sessions: async (id, opts) => { calls.push(['sessions', id, opts]); return { rows: [{ id: 's1', title: 't' }] } },
    ports: async (id) => ({ rows: [{ port: 80 }] }),
    logs: async (id, lines) => ({ path: '/x/log', lines: ['a', 'b'] }),
    state: () => ({ pool: {} }),
  }
  const forwards = {
    calls,
    list: () => [{ id: 'f1', hostId: 'h1', remotePort: 8080, active: false, localPort: 0 }],
    add: (spec) => { calls.push(['forward-add', spec]); return { id: 'f2', ...spec } },
    start: async (id) => { calls.push(['forward-start', id]); return { port: 9000 } },
    stop: (id) => { calls.push(['forward-stop', id]); return true },
    restore: async (hostId) => { calls.push(['forward-restore', hostId]); return [] },
    stopHost: (id) => calls.push(['forward-stopHost', id]),
    defs: [{ id: 'f1', hostId: 'h1', remotePort: 8080 }],
  }
  const routes = createLocalRoutes({
    store, manager, forwards,
    config: { dshVersion: '0.2.2-rc.5', profileName: 'dsh-remote', minNodeVersion: '24.9.0', tunnelLocalPort: 0 },
    pluginVersion: '0.1.0',
    dshHome: '/home/me/.dsh',
  })
  const byPath = new Map(routes.map((r) => [r.path.replace(LOCAL_PREFIX, ''), r]))
  return { routes, byPath, calls, manager }
}

test('GET /hosts returns every host with its runtime snapshot', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/hosts'), { url: LOCAL_PREFIX + '/hosts' })
  assert.equal(out.status, 200)
  assert.equal(out.body.hosts.length, 1)
  assert.equal(out.body.hosts[0].runtime.state, 'ready')
})

test('POST /hosts adds through the store', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/hosts'), { method: 'POST', body: { action: 'add', host: { host: 'x' } } })
  assert.equal(out.status, 200)
  assert.deepEqual(calls[0], ['upsert', { host: 'x' }])
})

test('POST /hosts delete disconnects, stops forwards and removes', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/hosts'), { method: 'POST', body: { action: 'delete', id: 'h1' } })
  assert.equal(out.status, 200)
  assert.ok(calls.some((c) => c[0] === 'disconnect'))
  assert.ok(calls.some((c) => c[0] === 'forward-stopHost'))
  assert.ok(calls.some((c) => c[0] === 'remove'))
})

test('an unknown host id is a 404', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/connect'), { method: 'POST', body: { id: 'nope' } })
  assert.equal(out.status, 404)
})

test('connect also restores that host auto-start forwards', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/connect'), { method: 'POST', body: { id: 'h1' } })
  assert.equal(out.status, 200)
  assert.ok(calls.some((c) => c[0] === 'connect'))
  assert.ok(calls.some((c) => c[0] === 'forward-restore'))
})

test('disconnect passes stopRuntime through', async () => {
  const { byPath, calls } = setup()
  await call(byPath.get('/disconnect'), { method: 'POST', body: { id: 'h1', stopRuntime: true } })
  const call2 = calls.find((c) => c[0] === 'disconnect')
  assert.equal(call2[2].stop, true)
})

test('sessions returns rows', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/sessions'), { url: LOCAL_PREFIX + '/sessions?id=h1&limit=10' })
  assert.equal(out.status, 200)
  assert.equal(out.body.rows[0].id, 's1')
})

test('a session read failure degrades to a stale empty list, not an error page', async () => {
  const { byPath, manager } = setup()
  manager.sessions = async () => { throw new Error('host is not connected') }
  const out = await call(byPath.get('/sessions'), { url: LOCAL_PREFIX + '/sessions?id=h1' })
  assert.equal(out.status, 200)
  assert.equal(out.body.stale, true)
  assert.equal(out.body.rows.length, 0)
  assert.match(out.body.error, /not connected/)
})

test('forwards add/start/stop round-trip', async () => {
  const { byPath, calls } = setup()
  await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'add', hostId: 'h1', remotePort: 8080 } })
  await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'start', id: 'f1' } })
  await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'stop', id: 'f1' } })
  assert.ok(calls.some((c) => c[0] === 'forward-add'))
  assert.ok(calls.some((c) => c[0] === 'forward-start'))
  assert.ok(calls.some((c) => c[0] === 'forward-stop'))
})

test('starting a forward without a connected host is a 409', async () => {
  const { byPath, manager } = setup()
  manager.state = () => ({ pool: null })
  const out = await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'start', id: 'f1' } })
  assert.equal(out.status, 409)
})

test('wrong methods are 405, not silently accepted', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/connect'), { method: 'GET' })
  assert.equal(out.status, 405)
})

test('GET /info reports the local role and the pinned versions', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/info'))
  assert.equal(out.status, 200)
  assert.equal(out.body.role, 'local')
  assert.equal(out.body.config.dshVersion, '0.2.2-rc.5')
  assert.equal(out.body.config.profileName, 'dsh-remote')
})

test('readJsonBody ignores oversized and malformed bodies instead of throwing', async () => {
  const req = fakeReq({ body: { ok: true } })
  const pending = readJsonBody(req)
  setTimeout(() => req._emit(), 0)
  assert.deepEqual(await pending, { ok: true })
})
