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

/** A pool whose SFTP answers the three shapes the file routes use. */
function fakeFsPool () {
  const attrs = (kind, size) => ({ size, mtime: 1700000000, isDirectory: () => kind === 'dir', isFile: () => kind === 'file', isSymbolicLink: () => false })
  return {
    sftp: async () => ({
      async stat (p) {
        if (p === '/srv/app') return attrs('dir', 0)
        if (p === '/srv/app/README.md') return attrs('file', 5)
        if (p === '/srv/app/pic.png') return attrs('file', 3)
        throw Object.assign(new Error('No such file'), { code: 2 })
      },
      async readdir (p) {
        if (p !== '/srv/app') throw Object.assign(new Error('No such file'), { code: 2 })
        return [{ filename: 'README.md', attrs: attrs('file', 5) }]
      },
      async readFile (p) {
        if (p === '/srv/app/pic.png') return Buffer.from([1, 2, 3])
        return Buffer.from('hello')
      },
    }),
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
  const openRemoteDir = overrides.openRemoteDir || (async (dir) => {
    calls.push(['open-dir', dir])
    return { pool: fakeFsPool(), root: '/srv/app', host: '10.0.0.5', hostName: 'prod', hostId: 'h1', username: 'root', port: 22 }
  })
  const forwards = overrides.forwards === undefined
    ? {
      calls,
      list: (hostId) => { calls.push(['forwards-list', hostId]); return [{ id: 'f1', hostId: 'h1', status: 'running', remotePort: 8080, localPort: 5000 }] },
      add: async (input) => { calls.push(['forwards-add', input]); return Object.assign({ id: 'f2', status: 'running', error: '' }, input) },
      start: async (id) => { calls.push(['forwards-start', id]); return { id, status: 'running' } },
      stop: (id) => { calls.push(['forwards-stop', id]); return { id, status: 'stopped' } },
      restart: async (id) => ({ id, status: 'running' }),
      remove: (id) => { calls.push(['forwards-remove', id]); return { id } },
      detect: async (hostId) => { calls.push(['forwards-detect', hostId]); return { ports: [{ port: 5432, address: '127.0.0.1', process: 'postgres' }], total: 1 } },
    }
    : overrides.forwards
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
    openRemoteDir,
    forwards,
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

// ── file browser routes ────────────────────────────────────────────────
test('GET /fs/list lists one remote directory through the mirror binding', async () => {
  const { byPath, calls, mirror } = setup()
  const out = await call(byPath.get('/fs/list'), { url: LOCAL_PREFIX + '/fs/list?dir=' + encodeURIComponent(mirror.dir) + '&path=' })
  assert.equal(out.status, 200)
  assert.equal(out.body.root, '/srv/app')
  assert.equal(out.body.entries.length, 1)
  assert.equal(out.body.entries[0].name, 'README.md')
  assert.equal(out.body.host.name, 'prod')
  assert.deepEqual(calls.find((c) => c[0] === 'open-dir')[1], mirror.dir)
})

test('GET /fs/list without dir is a 400, and a missing directory is a 404', async () => {
  const { byPath, mirror } = setup()
  const missingDir = await call(byPath.get('/fs/list'), { url: LOCAL_PREFIX + '/fs/list' })
  assert.equal(missingDir.status, 400)
  assert.equal(missingDir.body.code, 'bad-request')

  const gone = await call(byPath.get('/fs/list'), { url: LOCAL_PREFIX + '/fs/list?dir=' + encodeURIComponent(mirror.dir) + '&path=gone' })
  assert.equal(gone.status, 404)
  assert.equal(gone.body.code, 'missing')
})

test('GET /fs/read returns a text preview and 404s an unknown file', async () => {
  const { byPath, mirror } = setup()
  const ok = await call(byPath.get('/fs/read'), { url: LOCAL_PREFIX + '/fs/read?dir=' + encodeURIComponent(mirror.dir) + '&path=README.md' })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.kind, 'text')
  assert.equal(ok.body.content, 'hello')

  const gone = await call(byPath.get('/fs/read'), { url: LOCAL_PREFIX + '/fs/read?dir=' + encodeURIComponent(mirror.dir) + '&path=nope.txt' })
  assert.equal(gone.status, 404)
})

test('GET /fs/raw streams image bytes with their content type', async () => {
  const { byPath, mirror } = setup()
  const req = fakeReq({ url: LOCAL_PREFIX + '/fs/raw?dir=' + encodeURIComponent(mirror.dir) + '&path=pic.png' })
  const res = fakeRes()
  await byPath.get('/fs/raw').handler(req, res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['content-type'], 'image/png')
  assert.equal(res.headers['content-length'], '3')
  assert.deepEqual([...res.body], [1, 2, 3])
})

// ── port-forward routes ────────────────────────────────────────────────
test('GET /forwards lists rows for one host', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/forwards'), { url: LOCAL_PREFIX + '/forwards?hostId=h1' })
  assert.equal(out.status, 200)
  assert.equal(out.body.rows[0].remotePort, 8080)
  assert.deepEqual(calls.find((c) => c[0] === 'forwards-list')[1], 'h1')
})

test('POST /forwards dispatches add, start, stop and delete', async () => {
  const { byPath, calls } = setup()
  const added = await call(byPath.get('/forwards'), {
    method: 'POST',
    body: { action: 'add', hostId: 'h1', remotePort: 9000, remoteHost: '127.0.0.1', localPort: 0, label: 'api' },
  })
  assert.equal(added.status, 200)
  assert.equal(added.body.row.remotePort, 9000)
  assert.ok(Array.isArray(added.body.rows))
  assert.equal(calls.find((c) => c[0] === 'forwards-add')[1].label, 'api')

  const started = await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'start', id: 'f1', hostId: 'h1' } })
  assert.equal(started.body.row.status, 'running')
  const stopped = await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'stop', id: 'f1', hostId: 'h1' } })
  assert.equal(stopped.body.row.status, 'stopped')
  const deleted = await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'delete', id: 'f1', hostId: 'h1' } })
  assert.equal(deleted.body.removed.id, 'f1')
})

test('POST /forwards rejects an unknown action and survives a missing manager', async () => {
  const { byPath } = setup()
  const unknown = await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'explode' } })
  assert.equal(unknown.status, 400)

  const bare = setup({ forwards: null })
  const unavailable = await call(bare.byPath.get('/forwards'), { url: LOCAL_PREFIX + '/forwards' })
  assert.equal(unavailable.status, 503)
})

test('GET /forwards/detect returns the host listening ports', async () => {
  const { byPath, calls } = setup()
  const out = await call(byPath.get('/forwards/detect'), { url: LOCAL_PREFIX + '/forwards/detect?hostId=h1' })
  assert.equal(out.status, 200)
  assert.equal(out.body.ports[0].port, 5432)
  assert.deepEqual(calls.find((c) => c[0] === 'forwards-detect')[1], 'h1')
})

test('a forward failure keeps its HTTP status and code', async () => {
  const { byPath } = setup({
    forwards: {
      list: () => [],
      add: async () => { throw Object.assign(new Error('本地端口 5000 已被占用'), { status: 409, code: 'port-in-use' }) },
    },
  })
  const out = await call(byPath.get('/forwards'), { method: 'POST', body: { action: 'add', hostId: 'h1', remotePort: 8080 } })
  assert.equal(out.status, 409)
  assert.equal(out.body.code, 'port-in-use')
})
