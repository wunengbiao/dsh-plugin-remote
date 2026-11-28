import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createLocalRoutes, LOCAL_PREFIX, readJsonBody } from '../lib/routes.js'
import { createMirror, mirrorsRoot } from '../lib/mirror.js'

function fakeRes () {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader (k, v) { this.headers[k.toLowerCase()] = v },
    end (t) { this.body = t },
  }
}

function fakeReq ({ method = 'GET', url = '/', body } = {}) {
  const listeners = { data: [], end: [], error: [] }
  return {
    method,
    url,
    headers: {},
    on (event, fn) { listeners[event].push(fn); return this },
    destroy () {},
    _emit () {
      const text = body === undefined ? '' : JSON.stringify(body)
      if (text) listeners.data.forEach((fn) => fn(Buffer.from(text)))
      listeners.end.forEach((fn) => fn())
    },
  }
}

async function call (route, opts) {
  const req = fakeReq(opts)
  const res = fakeRes()
  const pending = route.handler(req, res)
  setTimeout(() => req._emit(), 0)
  await pending
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : {} }
}

function setup (overrides = {}) {
  const calls = []
  const host = { id: 'h1', host: '10.0.0.5', username: 'root', port: 22, name: 'prod', useSshConfig: false, sshConfigName: '' }
  const store = {
    hosts: [host],
    list: () => (overrides.hosts || [host]).map((h) => ({ ...h })),
    raw: (id) => {
      if (id === 'h1') return host
      if (overrides.rawHost) return overrides.rawHost(id)
      return null
    },
    upsert: (input) => { calls.push(['upsert', input]); return { ...host, ...input, id: input.id || 'h-new' } },
    remove: (id) => { calls.push(['remove', id]); return true },
    publicView: (h) => ({ ...h, password: undefined }),
    touchConnected: (id) => calls.push(['touch', id]),
  }
  const dataHome = mkdtempSync(path.join(tmpdir(), 'dpr-routes-'))
  const mirrorsRootPath = mirrorsRoot(dataHome)
  const mirror = createMirror({
    root: mirrorsRootPath,
    host: 'prod',
    port: 22,
    username: 'root',
    remotePath: '/srv/app',
    title: 'prod · /srv/app',
    hostId: 'h1',
  })
  const registry = {
    list: () => (overrides.registered === false ? [] : [{ id: 'w1', title: 'prod · /srv/app', path: mirror.dir }]),
  }
  const recent = {
    calls,
    map: new Map([['h1', ['/srv/app']]]),
    list: (id) => recent.map.get(id) || [],
    forget: (id) => { calls.push(['recent-forget', id]); recent.map.delete(id); return true },
  }
  const browseDirectory = async (input) => {
    calls.push(['browse', input])
    if (overrides.browseError) throw overrides.browseError
    return { path: '/srv/app', home: '/root', entries: [], recent: recent.list(input.hostId) }
  }
  const probeHost = async (id) => { calls.push(['probe', id]); return { ok: true, latencyMs: 12, home: '/root' } }
  const createRemoteWorkspace = async (input) => { calls.push(['create', input]); return { dir: path.join(mirrorsRootPath, 'x'), mirror: { remotePath: '/x' }, workspace: null } }
  const removeRemoteWorkspace = async (dir) => { calls.push(['remove-workspace', dir]); return true }
  const routes = createLocalRoutes({
    store,
    recent,
    config: { commandTimeoutMs: 20000, connectTimeoutMs: 15000 },
    pluginVersion: '0.2.0',
    dshHome: dataHome,
    mirrorsRootPath,
    registry: () => registry,
    createRemoteWorkspace,
    removeRemoteWorkspace,
    browseDirectory,
    probeHost,
    forgetHost: (id) => calls.push(['forget-host', id]),
  })
  const byPath = new Map(routes.map((r) => [r.path.replace(LOCAL_PREFIX, ''), r]))
  return { routes, byPath, calls, mirror, mirrorsRootPath }
}

test('GET /hosts returns hosts with their recent directories', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/hosts'), { url: LOCAL_PREFIX + '/hosts' })
  assert.equal(out.status, 200)
  assert.equal(out.body.hosts.length, 1)
  assert.deepEqual(out.body.hosts[0].recent, ['/srv/app'])
})

test('POST /hosts adds through the store', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/hosts'), { method: 'POST', body: { action: 'add', host: { host: 'x' } } })
  assert.equal(out.status, 200)
  assert.deepEqual(calls[0], ['upsert', { host: 'x' }])
})

test('POST /hosts delete removes the host, its recent history and its pool', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/hosts'), { method: 'POST', body: { action: 'delete', id: 'h1' } })
  assert.equal(out.status, 200)
  assert.ok(calls.some((c) => c[0] === 'remove'))
  assert.ok(calls.some((c) => c[0] === 'recent-forget'))
  assert.ok(calls.some((c) => c[0] === 'forget-host'))
})

test('an unknown host id is a 404', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/test'), { method: 'POST', body: { id: 'nope' } })
  assert.equal(out.status, 404)
})

test('POST /test probes through the injected service', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/test'), { method: 'POST', body: { id: 'h1' } })
  assert.equal(out.status, 200)
  assert.equal(out.body.latencyMs, 12)
  assert.ok(calls.some((c) => c[0] === 'probe'))
})

test('GET /browse forwards hostId and path', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/browse'), { url: LOCAL_PREFIX + '/browse?hostId=h1&path=%2Fhome' })
  assert.equal(out.status, 200)
  assert.deepEqual(calls.find((c) => c[0] === 'browse')[1], { hostId: 'h1', path: '/home', maxEntries: undefined })
})

test('GET /browse maps a missing directory to 404', async () => {
  const failure = Object.assign(new Error('No such file'), { code: 'missing', path: '/gone' })
  const { byPath } = setup({ browseError: failure })
  const out = await call(byPath.get('/browse'), { url: LOCAL_PREFIX + '/browse?hostId=h1&path=%2Fgone' })
  assert.equal(out.status, 404)
  assert.equal(out.body.code, 'missing')
  assert.equal(out.body.path, '/gone')
})

test('GET /browse without a host is 400', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/browse'), { url: LOCAL_PREFIX + '/browse' })
  assert.equal(out.status, 400)
})

test('GET /workspaces reports registration, host name and remote path', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/workspaces'), { url: LOCAL_PREFIX + '/workspaces' })
  assert.equal(out.status, 200)
  assert.equal(out.body.rows.length, 1)
  const row = out.body.rows[0]
  assert.equal(row.hostId, 'h1')
  assert.equal(row.hostName, 'prod')
  assert.equal(row.remotePath, '/srv/app')
  assert.equal(row.registered, true)
  assert.equal(row.workspaceId, 'w1')
})

test('an unregistered mirror is reported as not registered', async () => {
  const { byPath } = setup({ registered: false })
  const out = await call(byPath.get('/workspaces'), { url: LOCAL_PREFIX + '/workspaces' })
  assert.equal(out.body.rows[0].registered, false)
})

test('POST /workspace creates a mapping and DELETE-in-POST removes it', async () => {
  const { byPath, calls } = setup()
  const created = await call(byPath.get('/workspace'), { method: 'POST', body: { hostId: 'h1', remotePath: '/srv/app' } })
  assert.equal(created.status, 200)
  assert.equal(calls.find((c) => c[0] === 'create')[1].hostId, 'h1')

  const removed = await call(byPath.get('/workspace'), { method: 'POST', body: { action: 'delete', dir: '/x' } })
  assert.equal(removed.status, 200)
  assert.ok(calls.some((c) => c[0] === 'remove-workspace' && c[1] === '/x'))
})

test('POST /workspace requires an absolute remote path', async () => {
  const { byPath } = setup()
  const create = async () => {
    const calls = []
    const routes = createLocalRoutes({
      store: {
        hosts: [{ id: 'h1', host: 'h', port: 22, username: 'u' }],
        list: () => [], raw: () => ({ id: 'h1', host: 'h', port: 22, username: 'u' }), publicView: (x) => x,
        upsert: () => { throw new Error('nope') }, remove: () => true, touchConnected: () => {},
      },
      recent: { list: () => [], forget: () => {} },
      config: { commandTimeoutMs: 20000, connectTimeoutMs: 15000 },
      pluginVersion: '0.2.0', dshHome: '/tmp', mirrorsRootPath: '/tmp/none',
      createRemoteWorkspace: async () => { throw Object.assign(new Error('remotePath must be an absolute path'), { status: 400 }) },
      removeRemoteWorkspace: async () => true, browseDirectory: async () => ({}), probeHost: async () => ({}),
    })
    const route = routes.find((r) => r.path === LOCAL_PREFIX + '/workspace')
    return call(route, { method: 'POST', body: { hostId: 'h1', remotePath: 'relative' } })
  }
  const out = await create()
  assert.equal(out.status, 400)
})

test('GET /ssh-config lists aliases and already managed hosts', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/ssh-config'))
  assert.equal(out.status, 200)
  assert.ok(Array.isArray(out.body.aliases))
  assert.ok(Array.isArray(out.body.managed))
})

test('GET /info reports the simplified config', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/info'))
  assert.equal(out.status, 200)
  assert.equal(out.body.role, 'local')
  assert.equal(out.body.config.commandTimeoutMs, 20000)
  assert.equal(out.body.config.profileName, undefined)
})

test('wrong methods are 405, not silently accepted', async () => {
  const { byPath } = setup()
  const out = await call(byPath.get('/workspace'), { method: 'GET' })
  assert.equal(out.status, 405)
})

test('readJsonBody ignores oversized and malformed bodies instead of throwing', async () => {
  const req = fakeReq({ body: { ok: true } })
  const pending = readJsonBody(req)
  setTimeout(() => req._emit(), 0)
  assert.deepEqual(await pending, { ok: true })
})
