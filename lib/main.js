// dsh-plugin-remote — Host half.
//
// Turns a configured SSH host into a RUNNING DSH: the plugin pushes a complete
// profile tree (~/.dsh/profiles/<name>) on first use, starts it bound to the
// remote loopback, carries its port back over an SSH tunnel, and exposes the
// session list + listening ports through a small read-only control API.
//
// There is deliberately no mirror and no local file surface: the remote DSH
// works on its own files, and this machine is the client.
import z from '@deepseek-ai/schemastery'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

import { dshBase, localPaths } from './dirs.js'
import { SshPool } from './pool.js'
import { HostStore, connectFields } from './hosts.js'
import { createMirror, listMirrors, mirrorsRoot, removeMirror, resolveMirror } from './mirror.js'
import { createRemoteTools } from './remote-tools.js'
import { BundleBuilder, DEFAULT_DSH_VERSION, DEFAULT_PROFILE_NAME, pluginSourceFingerprint } from './runtime-bundle.js'
import { MIN_NODE_VERSION, RuntimeManager } from './runtime-manager.js'
import { UserForwards } from './user-forwards.js'
import { createLocalRoutes } from './routes.js'
import { createRemoteControl } from './rc.js'
import { registerHttpTransports } from './http-transport.js'
import { readEnabledPlugins } from './sync-set.js'

export const name = 'dsh-plugin-remote'

/** This plugin's own version, read from the package next to lib/. */
function readPluginVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return String(pkg.version || '0.0.0')
  } catch {
    return '0.0.0'
  }
}

function loggerOf(ctx) {
  try {
    const logger = typeof ctx.get === 'function' ? ctx.get('logger') : undefined
    if (logger && typeof logger.info === 'function') return logger
  } catch { /* logging is optional */ }
  return null
}

export const Config = z.object({
  /** DSH version pushed to every host. Bump it together with this plugin. */
  dshVersion: z.string().default(DEFAULT_DSH_VERSION),
  /** Profile directory name created under the remote ~/.dsh/profiles. */
  profileName: z.string().default(DEFAULT_PROFILE_NAME),
  /** Local profile whose enabled plugin set is mirrored to the remote. */
  localProfile: z.string().default('web'),
  /** Mirror the local plugin set. Off → only this plugin travels. */
  syncPlugins: z.boolean().default(true),
  /** Package names that must never travel (local-only plugins). */
  syncExclude: z.array(z.string()).default([]),
  /** Minimum Node on the host. dsh 0.2.x needs >= 24.9. */
  minNodeVersion: z.string().default(MIN_NODE_VERSION),
  /** How long to wait for the remote dsh to print its startup URL. */
  waitSeconds: z.number().step(1).min(5).max(300).default(45),
  /** Per-command timeout for SSH exec calls. */
  commandTimeoutMs: z.number().step(1).min(1000).default(20000),
  /** SSH dial timeout. */
  connectTimeoutMs: z.number().step(1).min(1000).default(15000),
  /** Ceiling on collected remote output per call. */
  maxOutputChars: z.number().step(1).min(1024).default(200000),
  /** Preferred local loopback port for a host's tunnel (0 = OS picks). */
  tunnelLocalPort: z.number().step(1).min(0).max(65535).default(0),
  /** Stop the remote process when the local session disconnects. */
  stopRuntimeOnDisconnect: z.boolean().default(false),
})

export async function apply(ctx, config) {
  const raw = config || {}
  const settings = {
    dshVersion: raw.dshVersion || DEFAULT_DSH_VERSION,
    profileName: raw.profileName || DEFAULT_PROFILE_NAME,
    localProfile: raw.localProfile || 'web',
    syncPlugins: raw.syncPlugins !== false,
    syncExclude: Array.isArray(raw.syncExclude) ? raw.syncExclude : [],
    minNodeVersion: raw.minNodeVersion || MIN_NODE_VERSION,
    waitSeconds: Number(raw.waitSeconds) || 45,
    commandTimeoutMs: Number(raw.commandTimeoutMs) || 20000,
    connectTimeoutMs: Number(raw.connectTimeoutMs) || 15000,
    maxOutputChars: Number(raw.maxOutputChars) || 200000,
    tunnelLocalPort: Number(raw.tunnelLocalPort) || 0,
    stopRuntimeOnDisconnect: !!raw.stopRuntimeOnDisconnect,
  }
  const pluginVersion = readPluginVersion()
  settings.pluginVersion = pluginVersion

  const paths = localPaths()
  try { mkdirSync(paths.root, { recursive: true }) } catch { /* a read-only home still boots; installs will fail loudly */ }
  try { mkdirSync(paths.logsDir, { recursive: true }) } catch { /* same */ }

  const logger = loggerOf(ctx)
  const log = (message) => {
    try { if (logger) logger.info('[dsh-plugin-remote] ' + message) } catch { /* best effort */ }
  }
  const role = process.env.DSR_ROLE === 'remote' ? 'remote' : 'local'

  const store = new HostStore(paths.hostsFile)
  const bundleBuilder = new BundleBuilder({
    paths,
    pluginRoot: fileURLToPath(new URL('..', import.meta.url)),
    log,
  })
  const pluginsFor = () => (settings.syncPlugins
    ? readEnabledPlugins({ dshHome: dshBase(), profileName: settings.localProfile, exclude: settings.syncExclude })
    : [])
  const manager = new RuntimeManager({
    config: settings,
    paths,
    bundleBuilder,
    pluginsFor,
    log,
    // Editing this plugin must invalidate the pushed copy: the bundle ships its lib/.
    deps: { pluginSource: () => pluginSourceFingerprint(pluginRoot) },
  })
  const forwards = new UserForwards({ file: paths.forwardsFile })

  // ── remote workspaces (SSH only, no remote DSH) ──────────────────────────
  // A remote workspace is a local mirror directory whose metadata names the host and
  // remote path; the rw_* tools resolve a session's cwd back through it. Pools are per
  // host:port so several sessions on one host share a connection.
  const mirrorsRootPath = mirrorsRoot(dshBase())
  const remotePools = new Map()
  const remotePoolFor = (mirror) => {
    const key = mirror.host + ':' + mirror.port + ':' + (mirror.username || '')
    const existing = remotePools.get(key)
    if (existing !== undefined) return existing
    const saved = store.list().find((host) => host.host === mirror.host && Number(host.port) === Number(mirror.port))
    const pool = new SshPool({
      ...(saved === undefined
        // No saved credentials: let the system ssh read ~/.ssh/config (keys, agent,
        // ProxyJump), which is the only auth a bare mirror has.
        ? { host: mirror.host, port: mirror.port, username: mirror.username || '', backend: 'openssh', hostKeyMode: 'accept-new' }
        : connectFields(saved)),
      commandTimeoutMs: settings.commandTimeoutMs,
      connectTimeoutMs: settings.connectTimeoutMs,
      maxOutputChars: settings.maxOutputChars,
    })
    remotePools.set(key, pool)
    return pool
  }
  /** Map a tool-run context onto its remote workspace and a connected pool. */
  const bindingFor = async (exec) => {
    const agent = exec && exec.agent ? exec.agent : null
    const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : ''
    if (!cwd) return null
    const mirror = resolveMirror(String(cwd), mirrorsRootPath)
    if (mirror === null) return null
    const pool = remotePoolFor(mirror)
    await pool.connect()
    return { pool, root: mirror.remotePath, host: mirror.host, username: mirror.username, port: mirror.port }
  }

  /** Create a remote workspace: mirror directory + registry entry. */
  const createRemoteWorkspace = async ({ host, port, username, remotePath, title }) => {
    if (!String(host || '').trim()) throw new Error('host is required')
    if (!/^[\/]/.test(String(remotePath || ''))) throw new Error('remotePath must be an absolute path')
    const created = createMirror({ root: mirrorsRootPath, host, port, username, remotePath, title })
    let workspace = null
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
    if (registry && typeof registry.create === 'function') {
      // The mirror directory exists, so the registry accepts it as a real workspace.
      workspace = await registry.create(created.dir, title || (host + ' · ' + created.meta.remotePath))
    }
    return { dir: created.dir, mirror: created.meta, workspace: workspace === null ? null : { id: workspace.id, title: workspace.title, path: workspace.path } }
  }

  const removeRemoteWorkspace = async (dir) => {
    const target = String(dir || '')
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
    if (registry && typeof registry.list === 'function') {
      const match = registry.list().find((workspace) => workspace.path === target)
      if (match && typeof registry.delete === 'function') await registry.delete(match.id)
    }
    return removeMirror(mirrorsRootPath, target)
  }

  const localRoutes = createLocalRoutes({
    store,
    manager,
    forwards,
    config: settings,
    pluginVersion,
    dshHome: dshBase(),
    log,
    mirrorsRootPath,
    createRemoteWorkspace,
    removeRemoteWorkspace,
  })
  const rcRoutes = createRemoteControl({
    ctx,
    role,
    secretFile: process.env.DSR_SECRET_FILE || join(paths.root, 'secret'),
    pluginVersion,
    startedAt: Date.now(),
  })
  registerHttpTransports(ctx, [...localRoutes, ...rcRoutes])

  // The tools and the prompt section are scoped to a session whose cwd is a mirror, so
  // they only exist once the services they need are available.
  ctx.inject(['tools', 'systemPrompt'], (inner) => {
    const tools = createRemoteTools({ bindingFor, log: (level, message) => log(level + ' ' + message) })
    for (const tool of tools) {
      try { inner.tools.register(tool) } catch (error) { log('tool ' + tool.name + ' refused: ' + ((error && error.message) || error)) }
    }
    // The model must know the local mirror is empty and that rw_* owns the remote files.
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
          '本机目录 ' + mirror.mirrorDir + ' 只是占位镜像（为空），内置的 read / write / edit / grep / bash 看到的都是本机，不会改动远端。',
          '相对路径一律按远端工作区根解析（例如 src/main.c = ' + mirror.remotePath + '/src/main.c）。',
        ].join('\n')
      },
    })
  })

  // Cleanup is best-effort and never blocks shutdown: a host that already went
  // away must not turn a normal plugin reload into a hanging promise.
  ctx.effect(() => () => {
    try { forwards.stopAll() } catch { /* already stopped */ }
    for (const pool of remotePools.values()) { try { pool.close() } catch { /* gone */ } }
    remotePools.clear()
    for (const hostId of manager.hosts.keys()) {
      const entry = manager.state(hostId)
      try { if (entry.tunnel) entry.tunnel.close() } catch { /* gone */ }
      try { if (entry.pool) entry.pool.close() } catch { /* gone */ }
      if (settings.stopRuntimeOnDisconnect && entry.pool && entry.runtime) {
        import('./runtime-process.js').then(({ stopRuntime }) =>
          import('./runtime-install.js').then(({ remotePaths }) =>
            stopRuntime({ pool: entry.pool, rp: remotePaths(entry.probe ? entry.probe.home : '', settings.profileName), pid: entry.runtime.pid })))
          .catch(() => {})
      }
    }
  }, 'dsh-plugin-remote.lifecycle')

  log('loaded as ' + role + ' (dsh ' + settings.dshVersion + ', plugin ' + pluginVersion + ')')
}

/** Exported for tests: the settings resolution above is a pure function of input. */
export function resolveSettings(raw = {}) {
  return {
    dshVersion: raw.dshVersion || DEFAULT_DSH_VERSION,
    profileName: raw.profileName || DEFAULT_PROFILE_NAME,
    localProfile: raw.localProfile || 'web',
    syncPlugins: raw.syncPlugins !== false,
    syncExclude: Array.isArray(raw.syncExclude) ? raw.syncExclude : [],
    minNodeVersion: raw.minNodeVersion || MIN_NODE_VERSION,
    waitSeconds: Number(raw.waitSeconds) || 45,
    commandTimeoutMs: Number(raw.commandTimeoutMs) || 20000,
    connectTimeoutMs: Number(raw.connectTimeoutMs) || 15000,
    maxOutputChars: Number(raw.maxOutputChars) || 200000,
    tunnelLocalPort: Number(raw.tunnelLocalPort) || 0,
    stopRuntimeOnDisconnect: !!raw.stopRuntimeOnDisconnect,
  }
}
