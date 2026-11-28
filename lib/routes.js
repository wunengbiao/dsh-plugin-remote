// dsh-plugin-remote — the local HTTP API the browser half talks to.
//
// Every mutating call is a POST with a small JSON body, and every read is a GET
// with query parameters. The routes are registered through
// registerHttpTransports(), which applies DSH's own browser fence, so a
// cross-site page cannot reach them.
import { readSshConfigText, listAliases, importableEntries, resolveMachineSshConfig } from './sshconfig.js'
import { connectFields } from './hosts.js'

const MAX_BODY_BYTES = 1024 * 1024

export const LOCAL_PREFIX = '/dsh-plugin-remote'

function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Read a JSON body with a hard cap; a malformed body is an empty object. */
export function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let total = 0
    let done = false
    const finish = (value) => { if (!done) { done = true; resolve(value) } }
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) { finish({}); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) return finish({})
      try { finish(JSON.parse(text)) } catch { finish({}) }
    })
    req.on('error', () => finish({}))
  })
}

const queryOf = (req) => new URL(req.url || '/', 'http://127.0.0.1').searchParams

/**
 * @param {object} deps
 * @param {object} deps.store - HostStore.
 * @param {object} deps.manager - RuntimeManager.
 * @param {object} deps.forwards - UserForwards.
 * @param {object} deps.config
 * @param {string} deps.pluginVersion
 * @param {Function} [deps.log]
 * @returns {object[]} route descriptors.
 */
export function createLocalRoutes({ store, manager, forwards, config, pluginVersion, dshHome, log = () => {}, mirrorsRootPath = '', createRemoteWorkspace, removeRemoteWorkspace }) {
  const hostOr404 = (id) => {
    const host = store.raw(id)
    if (!host) throw Object.assign(new Error('unknown host ' + id), { status: 404 })
    return host
  }
  const fail = (res, error) => {
    const status = Number((error && error.status) || 500)
    sendJson(res, status, { error: String((error && error.message) || error) })
  }

  const routes = [
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/hosts',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            return sendJson(res, 200, {
              hosts: store.list().map((h) => ({ ...h, runtime: manager.snapshot(h.id) })),
            })
          }
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
          const body = await readJsonBody(req)
          const action = String(body.action || 'update')
          if (action === 'add' || action === 'update') {
            const host = store.upsert(body.host || body)
            return sendJson(res, 200, { host: store.publicView(host) })
          }
          if (action === 'delete') {
            const id = String(body.id || '')
            const host = hostOr404(id)
            await manager.disconnect(host, { stop: !!body.stopRuntime }).catch(() => {})
            forwards.stopHost(id)
            store.remove(id)
            return sendJson(res, 200, { deleted: id })
          }
          return sendJson(res, 400, { error: 'unknown action ' + action })
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/connect',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readJsonBody(req)
          const host = hostOr404(String(body.id || ''))
          const snapshot = await manager.connect(host)
          store.touchConnected(host.id)
          // Auto-start forwards only after a successful connect: starting them
          // against a dead pool would just produce refused connections.
          await forwards.restore(host.id, manager.state(host.id).pool)
          sendJson(res, 200, { runtime: snapshot, forwards: forwards.list().filter((f) => f.hostId === host.id) })
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/disconnect',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readJsonBody(req)
          const host = hostOr404(String(body.id || ''))
          forwards.stopHost(host.id)
          const snapshot = await manager.disconnect(host, { stop: !!body.stopRuntime })
          sendJson(res, 200, { runtime: snapshot })
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/uninstall',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readJsonBody(req)
          const host = hostOr404(String(body.id || ''))
          sendJson(res, 200, { runtime: await manager.uninstall(host) })
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/status',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const id = String(queryOf(req).get('id') || '')
        if (!id) return sendJson(res, 400, { error: 'id is required' })
        sendJson(res, 200, { runtime: manager.snapshot(id) })
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/sessions',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        const id = String(q.get('id') || '')
        if (!id) return sendJson(res, 400, { error: 'id is required' })
        try {
          const limit = Number(q.get('limit')) || 100
          sendJson(res, 200, await manager.sessions(id, { limit }))
        } catch (error) {
          // A host whose runtime cannot answer is not an error page: the panel
          // shows the reason inline and keeps the rest of the list usable.
          sendJson(res, 200, { stale: true, error: String((error && error.message) || error), rows: [] })
        }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/transcript',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        const id = String(q.get('id') || '')
        const session = String(q.get('session') || '')
        if (!id || !session) return sendJson(res, 400, { error: 'id and session are required' })
        try {
          sendJson(res, 200, await manager.transcript(id, session, { limit: Number(q.get('limit')) || 200 }))
        } catch (error) {
          sendJson(res, 200, { stale: true, error: String((error && error.message) || error), messages: [] })
        }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/watch',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        const id = String(q.get('id') || '')
        const session = String(q.get('session') || '')
        if (!id || !session) return sendJson(res, 400, { error: 'id and session are required' })
        const controller = new AbortController()
        req.on('close', () => controller.abort())
        try {
          await manager.watchSession(id, session, res, controller.signal)
        } catch (error) {
          if (!res.headersSent) sendJson(res, 200, { stale: true, error: String((error && error.message) || error) })
          else { try { res.end() } catch { /* already gone */ } }
        }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/prompt',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        const id = String(q.get('id') || '')
        const session = String(q.get('session') || '')
        const body = await readJsonBody(req)
        if (!id || !session) return sendJson(res, 400, { error: 'id and session are required' })
        try {
          sendJson(res, 200, await manager.prompt(id, session, String(body.text || ''), { mode: body.mode }))
        } catch (error) {
          sendJson(res, 502, { error: String((error && error.message) || error) })
        }
      },
    },
    {
      // Remote workspaces: a local mirror directory per remote path, registered as a real
      // workspace. The rw_* tools resolve sessions back through these mirrors.
      kind: 'exact',
      path: LOCAL_PREFIX + '/workspaces',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        if (mirrorsRootPath === '') return sendJson(res, 200, { rows: [] })
        const { listMirrors } = await import('./mirror.js')
        sendJson(res, 200, {
          rows: listMirrors(mirrorsRootPath).map((mirror) => ({
            dir: mirror.dir,
            host: mirror.meta.host,
            port: mirror.meta.port,
            username: mirror.meta.username,
            remotePath: mirror.meta.remotePath,
            title: mirror.meta.title || '',
            createdAt: mirror.meta.createdAt,
          })),
        })
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/workspace',
      handler: async (req, res) => {
        if (req.method === 'DELETE') {
          const body = await readJsonBody(req)
          try {
            const removed = await removeRemoteWorkspace(String(body.dir || ''))
            return sendJson(res, 200, { removed })
          } catch (error) { return fail(res, error) }
        }
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        const body = await readJsonBody(req)
        try {
          const created = await createRemoteWorkspace({
            host: String(body.host || ''),
            port: Number(body.port) || 22,
            username: String(body.username || ''),
            remotePath: String(body.remotePath || ''),
            title: String(body.title || ''),
          })
          sendJson(res, 200, created)
        } catch (error) {
          sendJson(res, 400, { error: String((error && error.message) || error) })
        }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/ports',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const id = String(queryOf(req).get('id') || '')
        if (!id) return sendJson(res, 400, { error: 'id is required' })
        try {
          sendJson(res, 200, await manager.ports(id))
        } catch (error) {
          sendJson(res, 200, { stale: true, error: String((error && error.message) || error), rows: [] })
        }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/logs',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        try {
          sendJson(res, 200, await manager.logs(String(q.get('id') || ''), Number(q.get('lines')) || 200))
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/forwards',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') return sendJson(res, 200, { forwards: forwards.list() })
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
          const body = await readJsonBody(req)
          const action = String(body.action || '')
          if (action === 'add') {
            const def = forwards.add({ hostId: String(body.hostId || ''), remotePort: body.remotePort, localPort: body.localPort, autoStart: !!body.autoStart })
            return sendJson(res, 200, { forward: def, forwards: forwards.list() })
          }
          if (action === 'remove') {
            forwards.remove(String(body.id || ''))
            return sendJson(res, 200, { forwards: forwards.list() })
          }
          if (action === 'start') {
            const id = String(body.id || '')
            const def = forwards.defs.find((d) => d.id === id)
            if (!def) return sendJson(res, 404, { error: 'unknown forward ' + id })
            const pool = manager.state(def.hostId).pool
            if (!pool) return sendJson(res, 409, { error: 'connect the host first' })
            const live = await forwards.start(id, pool)
            return sendJson(res, 200, { forward: { id, localPort: live.port }, forwards: forwards.list() })
          }
          if (action === 'stop') {
            forwards.stop(String(body.id || ''))
            return sendJson(res, 200, { forwards: forwards.list() })
          }
          return sendJson(res, 400, { error: 'unknown action ' + action })
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/ssh-config',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          const text = readSshConfigText()
          sendJson(res, 200, {
            aliases: listAliases(text),
            entries: importableEntries(text),
            managed: store.list().filter((h) => h.useSshConfig).map((h) => h.sshConfigName || h.host),
          })
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/info',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        sendJson(res, 200, {
          role: process.env.DSR_ROLE === 'remote' ? 'remote' : 'local',
          pluginVersion,
          config: {
            dshVersion: config.dshVersion,
            profileName: config.profileName,
            minNodeVersion: config.minNodeVersion,
            tunnelLocalPort: config.tunnelLocalPort || 0,
          },
          dshHome,
          knownHosts: !!store.list().length,
        })
      },
    },
  ]
  return routes
}
