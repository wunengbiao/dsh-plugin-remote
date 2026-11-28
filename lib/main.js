// dsh-plugin-remote — Host half.
//
// Turns a directory on an SSH host into a local DSH workspace. The local side
// is only a mapping: `$DSH_HOME/remote-workspaces/<host>-<port>/<name>` is an
// empty placeholder whose metadata names the host and the remote path, while
// every file operation goes over SFTP through the rw_* tools.
//
// There is no remote DSH, no runtime bundle, no port forwarding and no IDE in
// this plugin. One SSH connection pool per host serves the browser half (the
// directory picker) and the tools.
import z from '@deepseek-ai/schemastery'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { dshBase, localPaths } from './dirs.js'
import { SshPool } from './pool.js'
import { HostStore, connectFields } from './hosts.js'
import { browseRemote } from './browse.js'
import { RecentStore } from './recent.js'
import { resolveMachineSshConfig } from './sshconfig.js'
import { createMirror, mirrorsRoot, removeMirror, resolveMirror } from './mirror.js'
import { createRemoteTools } from './remote-tools.js'
import { createRemoteFileReference, installFileReferenceOverlay } from './file-reference.js'
import { createForwardManager } from './forwards.js'
import { createLocalRoutes } from './routes.js'
import { registerHttpTransports } from './http-transport.js'
import { installTerminalShell } from './terminal-shell.js'

export const name = 'dsh-plugin-remote'

/** This plugin's own version, read from the package next to lib/. */
function readPluginVersion () {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return String(pkg.version || '0.0.0')
  } catch {
    return '0.0.0'
  }
}

function loggerOf (ctx) {
  try {
    const logger = typeof ctx.get === 'function' ? ctx.get('logger') : undefined
    if (logger && typeof logger.info === 'function') return logger
  } catch { /* logging is optional */ }
  return null
}

export const Config = z.object({
  /** Per-command timeout for SSH exec calls. */
  commandTimeoutMs: z.number().step(1).min(1000).default(20000),
  /** SSH dial timeout. */
  connectTimeoutMs: z.number().step(1).min(1000).default(15000),
  /** Ceiling on collected remote output per call. */
  maxOutputChars: z.number().step(1).min(1024).default(200000),
})

/** Resolve config defaults for tests and for the apply body. */
export function resolveSettings (raw = {}) {
  return {
    commandTimeoutMs: Number(raw.commandTimeoutMs) || 20000,
    connectTimeoutMs: Number(raw.connectTimeoutMs) || 15000,
    maxOutputChars: Number(raw.maxOutputChars) || 200000,
  }
}

export async function apply (ctx, config) {
  const settings = resolveSettings(config || {})
  const pluginVersion = readPluginVersion()
  const paths = localPaths()
  try { mkdirSync(paths.root, { recursive: true }) } catch { /* a read-only home still boots; writes fail loudly */ }

  const logger = loggerOf(ctx)
  const log = (message) => {
    try { if (logger) logger.info('[dsh-plugin-remote] ' + message) } catch { /* best effort */ }
  }
  const role = process.env.DSR_ROLE === 'remote' ? 'remote' : 'local'

  const store = new HostStore(paths.hostsFile)
  const recent = new RecentStore(paths.recentFile)
  const mirrorsRootPath = mirrorsRoot(dshBase())
  /** The host-side Workspace registry (absent in minimal embeddings). */
  const registry = () => (typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined)

  /** Connected pools, keyed by host id (or by dial fields for a bare mirror). */
  const pools = new Map()
  /** Fields a host edit changes; an edit replaces the pool instead of silently reusing it. */
  const poolStamp = (host) => [host.updatedAt, host.host, host.port, host.username, host.backend,
    host.privateKeyPath, host.useAgent ? 'agent' : '', host.password ? 'pw' : '', host.proxy && host.proxy.host].join('|')
  const poolForFields = (fields, key, stamp) => {
    const existing = pools.get(key)
    if (existing !== undefined && existing.stamp === stamp) return existing.pool
    if (existing !== undefined) { try { existing.pool.close() } catch { /* gone */ } }
    const pool = new SshPool({
      ...fields,
      commandTimeoutMs: settings.commandTimeoutMs,
      connectTimeoutMs: settings.connectTimeoutMs,
      maxOutputChars: settings.maxOutputChars,
    })
    pools.set(key, { pool, stamp })
    return pool
  }
  /** The pool for a configured host, reused across picker and tool calls. */
  const poolForHost = (host) => poolForFields(connectFields(host), 'host:' + host.id, poolStamp(host))
  /** The pool for a mirror whose host was removed from the registry. */
  const poolForMirror = (mirror) => {
    if (mirror.hostId) {
      const host = store.raw(mirror.hostId)
      if (host) return poolForHost(host)
    }
    const saved = store.hosts.find((host) => host.host === mirror.host && Number(host.port) === Number(mirror.port))
    if (saved) return poolForHost(saved)
    // No saved credentials: let the system ssh read ~/.ssh/config (keys, agent,
    // ProxyJump), which is the only auth a bare mirror has.
    const key = 'mirror:' + mirror.host + ':' + mirror.port + ':' + (mirror.username || '')
    return poolForFields(
      { host: mirror.host, port: mirror.port, username: mirror.username || '', backend: 'openssh', hostKeyMode: 'accept-new' },
      key,
      key,
    )
  }

  /**
   * Resolve one local mirror directory into a connected remote binding.
   *
   * The file browser names its workspace by the mirror path (the same path DSH
   * registered), so the host half — not the browser — decides which host and
   * credentials that directory stands for.
   */
  const openRemoteDir = async (dir) => {
    const mirror = resolveMirror(String(dir || ''), mirrorsRootPath)
    if (mirror === null) throw Object.assign(new Error('不是远程工作区目录：' + dir), { status: 404, code: 'not-remote' })
    const pool = poolForMirror(mirror)
    await pool.connect()
    const saved = mirror.hostId ? store.raw(mirror.hostId) : null
    return {
      pool,
      root: mirror.remotePath,
      host: mirror.host,
      hostName: saved ? String(saved.name || saved.host) : mirror.host,
      hostId: mirror.hostId,
      username: mirror.username,
      port: mirror.port,
    }
  }

  /** Map a tool-run context onto its remote workspace and a connected pool. */
  const bindingFor = async (exec) => {
    const agent = exec && exec.agent ? exec.agent : null
    const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : ''
    if (!cwd) return null
    const mirror = resolveMirror(String(cwd), mirrorsRootPath)
    if (mirror === null) return null
    const pool = poolForMirror(mirror)
    await pool.connect()
    return { pool, root: mirror.remotePath, host: mirror.host, username: mirror.username, port: mirror.port }
  }

  /** Resolve the host record a picker request names (hostId first, legacy host field second). */
  const hostForRequest = ({ hostId, host }) => {
    if (hostId !== undefined && hostId !== null && String(hostId).trim() !== '') {
      const saved = store.raw(String(hostId))
      if (!saved) throw Object.assign(new Error('unknown host ' + hostId), { status: 404 })
      return saved
    }
    if (host !== undefined && host !== null && String(host) !== '') {
      const saved = store.hosts.find((item) => item.host === String(host))
      if (!saved) throw Object.assign(new Error('unknown host ' + host), { status: 404 })
      return saved
    }
    throw Object.assign(new Error('hostId is required'), { status: 400 })
  }

  /** List one remote directory for the workspace picker. */
  const browseDirectory = async ({ hostId, path: dir, maxEntries }) => {
    const saved = hostForRequest({ hostId })
    const pool = poolForHost(saved)
    await pool.connect()
    const listing = await browseRemote({ pool, path: dir, maxEntries: Number(maxEntries) || undefined })
    try { store.touchConnected(saved.id) } catch { /* best effort */ }
    return {
      ...listing,
      host: { id: saved.id, name: saved.name, host: saved.host, port: saved.port, username: saved.username },
      recent: recent.list(saved.id),
    }
  }

  /** Dial a host and report latency + home; the picker's "test" action. */
  const probeHost = async (hostId) => {
    const host = store.raw(String(hostId || ''))
    if (!host) throw Object.assign(new Error('unknown host ' + hostId), { status: 404 })
    const pool = poolForHost(host)
    const started = Date.now()
    await pool.connect()
    let home = ''
    try { home = await (await pool.sftp()).realpath('.') } catch { /* latency is still useful */ }
    try { store.touchConnected(host.id) } catch { /* best effort */ }
    return { ok: true, latencyMs: Date.now() - started, home }
  }

  /** Create a remote workspace: mirror directory + registry entry. */
  const createRemoteWorkspace = async ({ hostId, host, remotePath, title }) => {
    const remote = String(remotePath || '').trim().replace(/\/+$/, '')
    if (!remote.startsWith('/')) throw Object.assign(new Error('remotePath must be an absolute path'), { status: 400 })
    const saved = hostForRequest({ hostId, host })
    const resolved = resolveMachineSshConfig(saved) || {}
    const label = saved.sshConfigName || saved.host
    const base = remote === '/' ? '/' : (remote.split('/').pop() || remote)
    const displayTitle = String(title || '').trim() || (label + ' · ' + base)
    const created = createMirror({
      root: mirrorsRootPath,
      host: label,
      port: Number(saved.port) || Number(resolved.port) || 22,
      username: saved.username || resolved.username || '',
      remotePath: remote,
      title: displayTitle,
      hostId: saved.id,
    })
    let workspace = null
    let registryError = ''
    const workspaces = registry()
    if (workspaces && typeof workspaces.create === 'function') {
      try {
        // The mirror directory exists, so the registry accepts it as a real workspace.
        workspace = await workspaces.create(created.dir, displayTitle)
      } catch (error) {
        // The mapping is still usable (tools resolve by metadata); surface the
        // registry failure instead of deleting the user's new mapping.
        registryError = String((error && error.message) || error)
      }
    }
    recent.remember(saved.id, remote)
    return {
      dir: created.dir,
      mirror: created.meta,
      workspace: workspace === null ? null : { id: workspace.id, title: workspace.title, path: workspace.path },
      registryError,
    }
  }

  const removeRemoteWorkspace = async (dir) => {
    const target = String(dir || '')
    // The registry stores the realpath; a symlinked home (or /tmp) makes the
    // spelling differ from the mirror path, and an un-matched entry would be
    // left behind after the mirror itself is gone.
    let canonical = ''
    try { canonical = realpathSync(target) } catch { /* already deleted */ }
    const workspaces = registry()
    if (workspaces && typeof workspaces.list === 'function') {
      const match = workspaces.list().find((workspace) => workspace.path === target || (canonical !== '' && workspace.path === canonical))
      if (match && typeof workspaces.delete === 'function') await workspaces.delete(match.id)
    }
    return removeMirror(mirrorsRootPath, target)
  }

  // ── remote `@` completion ────────────────────────────────────────────────
  // `ctx.fileReferences` is a single-owner service whose shipped provider
  // indexes the (empty) local mapping. Wrap it so a remote-bound agent lists
  // the host over SFTP, while every local session keeps the original behavior.
  const fileReferenceProviders = new Map()
  const FILE_REFERENCE_PROVIDER_CAP = 32
  const fileReferenceLog = (message) => {
    try {
      const logger = typeof ctx.get === 'function' ? ctx.get('logger') : undefined
      if (logger && typeof logger.warn === 'function') logger.warn('[dsh-plugin-remote] ' + message)
    } catch { /* best effort */ }
  }
  const remoteFileReferenceFor = (agent) => {
    const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : ''
    if (!cwd) return null
    const mirror = resolveMirror(String(cwd), mirrorsRootPath)
    if (mirror === null) return null
    const root = String(mirror.remotePath || '').replace(/\/+$/, '') || '/'
    const key = (mirror.hostId || mirror.host) + '\u0000' + mirror.mirrorDir + '\u0000' + root
    const cached = fileReferenceProviders.get(key)
    if (cached !== undefined) return cached
    const provider = createRemoteFileReference({
      root,
      listDir: async (rel) => {
        const pool = poolForMirror(mirror)
        await pool.connect()
        const sftp = await pool.sftp()
        const dir = rel === '' ? root : root + '/' + String(rel).replace(/^\/+/, '')
        const listing = await sftp.readdir(dir)
        const entries = []
        const links = []
        for (const item of listing || []) {
          const name = String((item && item.filename) || '')
          if (name === '' || name === '.' || name === '..') continue
          const attrs = (item && item.attrs) || {}
          const entry = {
            name,
            kind: attrs.isDirectory && attrs.isDirectory() ? 'directory' : 'file',
          }
          entries.push(entry)
          if (attrs.isSymbolicLink && attrs.isSymbolicLink()) links.push({ entry, path: dir + '/' + name })
        }
        await Promise.all(links.map(async (link) => {
          try {
            const stats = await sftp.stat(link.path)
            if (stats && stats.isDirectory && stats.isDirectory()) link.entry.kind = 'directory'
          } catch { /* dangling link stays a file */ }
        }))
        return entries
      },
      onError: (error) => fileReferenceLog('@ listing failed for ' + mirror.host + ':' + root + ': ' + ((error && error.message) || error)),
    })
    if (fileReferenceProviders.size >= FILE_REFERENCE_PROVIDER_CAP) {
      const oldest = fileReferenceProviders.keys().next().value
      try { fileReferenceProviders.get(oldest)?.dispose() } catch { /* already disposed */ }
      fileReferenceProviders.delete(oldest)
    }
    fileReferenceProviders.set(key, provider)
    return provider
  }
  const fileReferenceOverlay = installFileReferenceOverlay(ctx, {
    resolve: remoteFileReferenceFor,
    onError: (error) => fileReferenceLog('@ overlay: ' + ((error && error.message) || error)),
  })
  ctx.effect(() => () => {
    try { fileReferenceOverlay?.dispose?.() } catch { /* already disposed */ }
    for (const provider of fileReferenceProviders.values()) {
      try { provider.dispose() } catch { /* already disposed */ }
    }
    fileReferenceProviders.clear()
  }, 'dsh-plugin-remote.file-reference')

  /** Close a host's connection and drop its recent-directory history. */
  const forgetHost = (id) => {
    const entry = pools.get('host:' + id)
    if (entry !== undefined) {
      try { entry.pool.close() } catch { /* gone */ }
      pools.delete('host:' + id)
    }
    recent.forget(id)
  }

  // Local TCP listeners carried over each host's SSH connection. The manager
  // owns its own persistence and never survives a reload on its own: a forward
  // is started by the user, in the Ports panel.
  const forwards = createForwardManager({
    file: paths.forwardsFile,
    resolveHost: (id) => store.raw(String(id || '')),
    poolForHost,
    log: (message) => log(message),
  })

  const localRoutes = createLocalRoutes({
    store,
    recent,
    config: settings,
    pluginVersion,
    dshHome: dshBase(),
    log,
    mirrorsRootPath,
    registry,
    createRemoteWorkspace,
    removeRemoteWorkspace,
    browseDirectory,
    probeHost,
    openRemoteDir,
    forwards,
    forgetHost,
  })
  registerHttpTransports(ctx, localRoutes)

  // The tools and the prompt section are scoped to a session whose cwd is a mirror.
  ctx.inject(['tools', 'systemPrompt'], (inner) => {
    const tools = createRemoteTools({ bindingFor, log: (level, message) => log(level + ' ' + message) })
    for (const tool of tools) {
      try { inner.tools.register(tool) } catch (error) { log('tool ' + tool.name + ' refused: ' + ((error && error.message) || error)) }
    }
    inner.systemPrompt.section({
      name: 'dsh-plugin-remote',
      order: 88,
      text: (promptContext) => {
        const agent = promptContext && promptContext.agent
        const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : ''
        if (!cwd) return ''
        const mirror = resolveMirror(String(cwd), mirrorsRootPath)
        if (mirror === null) return ''
        return [
          '## 远程工作区（SSH）',
          '当前会话绑定远程工作区：' + (mirror.username ? mirror.username + '@' : '') + mirror.host + ':' + mirror.remotePath,
          '远端文件只能通过 rw_* 工具操作：rw_list_dir / rw_read_file / rw_write_file / rw_edit / rw_exec / rw_search。',
          '本机目录 ' + mirror.mirrorDir + ' 只是占位映射（为空），内置的 read / write / edit / grep / bash 看到的都是本机，不会改动远端。',
          '相对路径一律按远端工作区根解析（例如 src/main.c = ' + mirror.remotePath + '/src/main.c）。',
        ].join('\n')
      },
    })
  })

  // Native terminal integration: make the "新建终端" card open an interactive
  // SSH session when the Session cwd is a remote mirror, and a local shell
  // otherwise. The terminal controller's shell list is the only supported
  // extension point, so this contributes a generated launcher and claims the
  // default slot only when the user has not chosen a shell.
  ctx.inject(['terminalController'], (inner) => {
    try {
      installTerminalShell(ctx, inner.get('terminalController'), {
        dir: path.join(paths.root, 'terminal'),
        logger,
      })
    } catch (error) {
      log('terminal shell unavailable: ' + ((error && error.message) || error))
    }
  })

  // Best-effort cleanup: a host that went away must not turn a reload into a hang.
  ctx.effect(() => () => {
    try { forwards.closeAll() } catch { /* listeners already gone */ }
    for (const entry of pools.values()) { try { entry.pool.close() } catch { /* gone */ } }
    pools.clear()
  }, 'dsh-plugin-remote.lifecycle')

  log('loaded as ' + role + ' (plugin ' + pluginVersion + ', ' + store.hosts.length + ' hosts)')
}
