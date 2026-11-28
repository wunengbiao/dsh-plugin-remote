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
import { listRemoteDir, readRemoteBytes, readRemoteFile, writeRemoteFile } from './remote-fs.js'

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

/** HTTP status for a browse/forward failure code (the browser localizes the code). */
const BROWSE_STATUS = {
  missing: 404,
  permission: 403,
  'not-directory': 400,
  'is-directory': 400,
  'not-file': 400,
  'too-large': 413,
  timeout: 504,
  auth: 502,
  failed: 502,
  'not-remote': 404,
  'bad-request': 400,
  'bad-port': 400,
  'too-many': 400,
  'port-in-use': 409,
  'port-denied': 400,
  'host-missing': 404,
  'start-failed': 502,
  'detect-failed': 502,
  disposed: 503,
}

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
    // DSH canonicalizes a workspace path with realpath, so a Session cwd can
    // be /private/tmp/... while the mirror was created under /tmp/... The
    // browser matches Session cwd against this canonical spelling.
    realDir: canonical !== '' ? canonical : mirror.dir,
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
  openRemoteDir = null,
  forwards = null,
  registry = () => undefined,
  forgetHost = () => {}, log = () => {},
}) {
  /** Resolve the mirror a file-browser request names, then connect its host. */
  const dirBinding = async (dir) => {
    if (typeof openRemoteDir !== 'function') throw Object.assign(new Error('文件浏览不可用'), { status: 503, code: 'not-remote' })
    const wanted = String(dir || '').trim()
    if (wanted === '') throw Object.assign(new Error('dir is required'), { status: 400, code: 'bad-request' })
    return openRemoteDir(wanted)
  }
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
    {
      // One directory of a remote workspace, for the in-app file browser.
      kind: 'exact',
      path: LOCAL_PREFIX + '/fs/list',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        try {
          const binding = await dirBinding(q.get('dir'))
          const listing = await listRemoteDir({
            pool: binding.pool,
            root: binding.root,
            path: String(q.get('path') || ''),
            maxEntries: Number(q.get('maxEntries')) || undefined,
          })
          sendJson(res, 200, {
            ...listing,
            host: {
              id: String(binding.hostId || ''),
              name: String(binding.hostName || binding.host || ''),
              host: String(binding.host || ''),
              port: Number(binding.port) || 22,
              username: String(binding.username || ''),
            },
          })
        } catch (error) { fail(res, error) }
      },
    },
    {
      // One file, described for preview (text head, image descriptor, or binary).
      kind: 'exact',
      path: LOCAL_PREFIX + '/fs/read',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        try {
          const binding = await dirBinding(q.get('dir'))
          sendJson(res, 200, await readRemoteFile({
            pool: binding.pool,
            root: binding.root,
            path: String(q.get('path') || ''),
            maxBytes: Number(q.get('maxBytes')) || undefined,
          }))
        } catch (error) { fail(res, error) }
      },
    },
    {
      // Save the complete text of one file from the browser editor.
      kind: 'exact',
      path: LOCAL_PREFIX + '/fs/write',
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
        const body = await readJsonBody(req)
        try {
          const binding = await dirBinding(String(body.dir || ''))
          const saved = await writeRemoteFile({
            pool: binding.pool,
            root: binding.root,
            path: String(body.path || ''),
            content: String(body.content === undefined || body.content === null ? '' : body.content),
          })
          sendJson(res, 200, saved)
        } catch (error) { fail(res, error) }
      },
    },
    {
      // The bytes of one file (images); the browser uses this as an <img> source.
      kind: 'exact',
      path: LOCAL_PREFIX + '/fs/raw',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        const q = queryOf(req)
        try {
          const binding = await dirBinding(q.get('dir'))
          const file = await readRemoteBytes({
            pool: binding.pool,
            root: binding.root,
            path: String(q.get('path') || ''),
          })
          res.statusCode = 200
          res.setHeader('content-type', file.mime)
          res.setHeader('content-length', String(file.bytes.length))
          res.setHeader('cache-control', 'no-store')
          res.end(file.bytes)
        } catch (error) { fail(res, error) }
      },
    },
    {
      // SSH local port forwarding: the Ports panel's whole API.
      kind: 'exact',
      path: LOCAL_PREFIX + '/forwards',
      handler: async (req, res) => {
        try {
          if (forwards === null) return sendJson(res, 503, { error: '端口转发不可用', code: 'not-available' })
          if (req.method === 'GET') {
            const q = queryOf(req)
            return sendJson(res, 200, { rows: forwards.list(String(q.get('hostId') || '')) })
          }
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
          const body = await readJsonBody(req)
          const action = String(body.action || 'add')
          const hostId = String(body.hostId || '')
          if (action === 'add') {
            const row = await forwards.add({
              hostId,
              remoteHost: String(body.remoteHost || ''),
              remotePort: body.remotePort,
              localPort: body.localPort,
              label: String(body.label || ''),
            })
            return sendJson(res, 200, { row, rows: forwards.list(hostId) })
          }
          const id = String(body.id || '')
          if (action === 'start') return sendJson(res, 200, { row: await forwards.start(id), rows: forwards.list(hostId) })
          if (action === 'stop') return sendJson(res, 200, { row: forwards.stop(id), rows: forwards.list(hostId) })
          if (action === 'restart') return sendJson(res, 200, { row: await forwards.restart(id), rows: forwards.list(hostId) })
          if (action === 'delete') {
            const removed = forwards.remove(id)
            return sendJson(res, 200, { removed, rows: forwards.list(hostId) })
          }
          return sendJson(res, 400, { error: 'unknown action ' + action, code: 'bad-request' })
        } catch (error) { fail(res, error) }
      },
    },
    {
      // Listening TCP ports on a host, so the panel can offer one-click forwards.
      kind: 'exact',
      path: LOCAL_PREFIX + '/forwards/detect',
      handler: async (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' })
        try {
          if (forwards === null) return sendJson(res, 503, { error: '端口转发不可用', code: 'not-available' })
          const q = queryOf(req)
          sendJson(res, 200, await forwards.detect(String(q.get('hostId') || '')))
        } catch (error) { fail(res, error) }
      },
    },
  ]
  return routes
}
