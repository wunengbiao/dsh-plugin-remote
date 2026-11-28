// dsh-plugin-remote — the local HTTP API the browser half talks to.
//
// There is no remote runtime to drive: every route here is about the mapping
// (hosts, remote directory browsing, workspace mirrors) or about reading the
// local state the mapping created. Reads are GETs with query parameters,
// mutations are POSTs with a small JSON body, and registerHttpTransports()
// applies DSH's own browser fence.
import { realpathSync } from 'node:fs'

import { readSshConfigText, listAliases, importableEntries } from './sshconfig.js'
import { listMirrors } from './mirror.js'

const MAX_BODY_BYTES = 1024 * 1024

export const LOCAL_PREFIX = '/dsh-plugin-remote'

function sendJson (res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Read a JSON body with a hard cap; a malformed body is an empty object. */
export function readJsonBody (req) {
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

/** HTTP status for a browse failure code (the browser localizes the code). */
const BROWSE_STATUS = { missing: 404, permission: 403, 'not-directory': 400, timeout: 504, auth: 502, failed: 502 }

/** The client-facing shape of one mirror row. */
function mirrorRow (mirror, registry, store) {
  const meta = mirror.meta
  const saved = meta.hostId ? store.raw(String(meta.hostId)) : null
  // DSH canonicalizes a workspace path with realpath, so $TMPDIR (or a
  // symlinked home) can make the registry path differ from the mirror spelling.
  let canonical = ''
  try { canonical = realpathSync(mirror.dir) } catch { /* gone */ }
  const workspace = registry && typeof registry.list === 'function'
    ? (registry.list().find((item) => item.path === mirror.dir || (canonical !== '' && item.path === canonical)) || null)
    : null
  return {
    dir: mirror.dir,
    hostId: meta.hostId || '',
    host: meta.host,
    hostName: saved ? (saved.name || saved.host) : meta.host,
    port: Number(meta.port) || 22,
    username: String(meta.username || ''),
    remotePath: String(meta.remotePath || ''),
    title: meta.title || '',
    createdAt: meta.createdAt || '',
    registered: workspace !== null,
    workspaceId: workspace === null ? '' : workspace.id,
    workspaceTitle: workspace === null ? '' : workspace.title,
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store - HostStore.
 * @param {object} deps.recent - RecentStore.
 * @param {object} deps.config
 * @param {string} deps.pluginVersion
 * @param {string} deps.dshHome
 * @param {string} deps.mirrorsRootPath
 * @param {Function} deps.createRemoteWorkspace
 * @param {Function} deps.removeRemoteWorkspace
 * @param {Function} deps.browseDirectory
 * @param {Function} deps.probeHost
 * @param {Function} [deps.forgetHost]
 * @param {Function} [deps.log]
 * @returns {object[]} route descriptors.
 */
export function createLocalRoutes ({
  store, recent, config, pluginVersion, dshHome, mirrorsRootPath,
  createRemoteWorkspace, removeRemoteWorkspace, browseDirectory, probeHost,
  registry = () => undefined,
  forgetHost = () => {}, log = () => {},
}) {
  const hostOr404 = (id) => {
    const host = store.raw(id)
    if (!host) throw Object.assign(new Error('unknown host ' + id), { status: 404 })
    return host
  }
  const fail = (res, error) => {
    const status = Number((error && (error.status || BROWSE_STATUS[error.code])) || 500)
    sendJson(res, status, {
      error: String((error && error.message) || error),
      code: String((error && error.code) || ''),
      path: String((error && error.path) || ''),
    })
  }

  const routes = [
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/hosts',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            return sendJson(res, 200, {
              hosts: store.list().map((host) => ({ ...host, recent: recent.list(host.id) })),
            })
          }
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
          const body = await readJsonBody(req)
          const action = String(body.action || 'update')
          if (action === 'add' || action === 'update') {
            const host = store.upsert(body.host || body)
            return sendJson(res, 200, { host: store.publicView(host), recent: recent.list(host.id) })
          }
          if (action === 'delete') {
            const id = String(body.id || '')
            hostOr404(id)
            store.remove(id)
            recent.forget(id)
            forgetHost(id)
            return sendJson(res, 200, { deleted: id })
          }
          return sendJson(res, 400, { error: 'unknown action ' + action })
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/test',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readJsonBody(req)
          hostOr404(String(body.id || ''))
          sendJson(res, 200, await probeHost(String(body.id || '')))
        } catch (error) { fail(res, error) }
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/browse',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        const hostId = String(q.get('hostId') || q.get('id') || '')
        if (!hostId) return sendJson(res, 400, { error: 'hostId is required', code: 'bad-request' })
        try {
          sendJson(res, 200, await browseDirectory({
            hostId,
            path: String(q.get('path') || ''),
            maxEntries: Number(q.get('maxEntries')) || undefined,
          }))
        } catch (error) { fail(res, error) }
      },
    },
    {
      // Remote workspaces: a local mirror directory per remote path, registered as a
      // real workspace. The rw_* tools resolve sessions back through these mirrors.
      kind: 'exact',
      path: LOCAL_PREFIX + '/workspaces',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        if (mirrorsRootPath === '') return sendJson(res, 200, { rows: [] })
        const workspaces = registry()
        sendJson(res, 200, {
          rows: listMirrors(mirrorsRootPath).map((mirror) => mirrorRow(mirror, workspaces, store)),
        })
      },
    },
    {
      kind: 'exact',
      path: LOCAL_PREFIX + '/workspace',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        const body = await readJsonBody(req)
        if (String(body.action || '') === 'delete') {
          try {
            const removed = await removeRemoteWorkspace(String(body.dir || ''))
            return sendJson(res, 200, { removed })
          } catch (error) { return fail(res, error) }
        }
        try {
          const created = await createRemoteWorkspace({
            hostId: String(body.hostId || ''),
            host: String(body.host || ''),
            remotePath: String(body.remotePath || ''),
            title: String(body.title || ''),
          })
          sendJson(res, 200, created)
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
            commandTimeoutMs: config.commandTimeoutMs,
            connectTimeoutMs: config.connectTimeoutMs,
          },
          dshHome,
          mirrorsRoot: mirrorsRootPath,
          knownHosts: store.list().length,
        })
      },
    },
  ]
  return routes
}
