// dsh-plugin-remote — one host's lifecycle, end to end.
//
// Connect → probe → (install if needed) → launch → tunnel → ready. Every step is
// idempotent so a second connect on an installed host costs one SSH dial and a
// ping, and a reconnect after a dropped link re-resolves the remote port instead
// of starting a second dsh.
import { randomBytes } from 'node:crypto'
import { SshPool } from './pool.js'
import { connectFields } from './hosts.js'
import { RuntimeTunnel } from './tunnel.js'
import { launchRuntime, stopRuntime } from './runtime-process.js'
import { installBundle, probeRemote, remotePaths, verifyInstalledDsh, uninstallRuntime } from './runtime-install.js'
import { bundleInputs, inputsHash, targetPlatform } from './runtime-bundle.js'
import { RC_PREFIX } from './rc.js'
import { execText, quotePosix as shq } from './shell.js'

/** Minimum Node the pushed DSH runtime needs. */
export const MIN_NODE_VERSION = '24.9.0'

/** Parse a dotted version into numeric parts ('' / garbage → zeros). */
export function versionParts(value) {
  return String(value || '').replace(/^v/, '').split('.').map((p) => Number(p) || 0).slice(0, 3)
}

/** True when `version` is at least `minimum`. */
export function versionAtLeast(version, minimum) {
  const a = versionParts(version)
  const b = versionParts(minimum)
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true
    if (a[i] < b[i]) return false
  }
  return true
}

const nowMs = () => Date.now()

/**
 * Per-host connection + runtime state.
 */
export class RuntimeManager {
  /**
   * @param {object} opts
   * @param {object} opts.config - resolved plugin config.
   * @param {object} opts.paths - local paths (dirs.js).
   * @param {object} opts.bundleBuilder - BundleBuilder.
   * @param {(hostId: string) => Array<{name: string, spec: string}>} opts.pluginsFor - enabled plugin set.
   * @param {Function} [opts.log]
   */
  constructor({ config, paths, bundleBuilder, pluginsFor, log = () => {}, deps = {} }) {
    this.config = config
    this.paths = paths
    this.bundleBuilder = bundleBuilder
    this.pluginsFor = pluginsFor
    this.log = log
    this.hosts = new Map()
    // Injection seams: the SSH transport, the remote launcher and the tunnel are
    // the three things a test cannot have for real, so they are replaceable
    // without mocking modules.
    this.deps = {
      createPool: deps.createPool || ((host) => this.createPool(host)),
      launch: deps.launch || launchRuntime,
      stop: deps.stop || stopRuntime,
      tunnel: deps.tunnel || ((args) => new RuntimeTunnel(args)),
    }
  }

  /** The mutable record for one host (created lazily). */
  state(hostId) {
    let entry = this.hosts.get(hostId)
    if (!entry) {
      entry = {
        id: hostId,
        pool: null,
        state: 'idle',
        error: '',
        probe: null,
        install: null,
        secret: '',
        runtime: null,
        tunnel: null,
        lastSessions: null,
        busy: null,
      }
      this.hosts.set(hostId, entry)
    }
    return entry
  }

  /** A browser-safe snapshot of one host's runtime state. */
  snapshot(hostId) {
    const entry = this.state(hostId)
    return {
      id: hostId,
      state: entry.state,
      error: entry.error,
      progress: Number.isFinite(entry.progress) ? entry.progress : 0,
      probe: entry.probe,
      install: entry.install,
      runtime: entry.runtime
        ? {
            pid: entry.runtime.pid,
            port: entry.runtime.port,
            bootId: entry.runtime.bootId,
            logPath: entry.runtime.logPath,
            // The remote UI requires the token from its startup line; without it the
            // embedded frame (and "open in new tab") got a 401.
            token: entry.runtime.token || '',
          }
        : null,
      tunnelPort: entry.tunnel ? entry.tunnel.port : 0,
      origin: entry.tunnel ? 'http://127.0.0.1:' + entry.tunnel.port : '',
      // Ready-to-open UI: the tunnel plus its access token.
      url: entry.tunnel && entry.runtime && entry.runtime.token
        ? 'http://127.0.0.1:' + entry.tunnel.port + '/?token=' + encodeURIComponent(entry.runtime.token)
        : '',
    }
  }

  /** Build a pool bound to one host record. */
  createPool(host) {
    const pool = new SshPool(
      {
        ...connectFields(host),
        workspace: '',
        commandTimeoutMs: this.config.commandTimeoutMs,
        connectTimeoutMs: this.config.connectTimeoutMs,
        maxOutputChars: this.config.maxOutputChars,
        encoding: 'utf-8',
      },
      { knownHostsFile: this.paths.knownHostsFile, opensshKnownHostsFile: this.paths.opensshKnownHostsFile },
    )
    return pool
  }

  /**
   * Connect (or re-connect) one host and leave it ready, or throw with a
   * message the UI can show verbatim.
   *
   * @param {object} host - full host record (with secrets).
   * @returns {Promise<object>} the snapshot.
   */
  async connect(host) {
    const entry = this.state(host.id)
    if (entry.busy) return entry.busy
    entry.busy = this._connect(host, entry).finally(() => { entry.busy = null })
    return entry.busy
  }

  async _connect(host, entry) {
    const rp = remotePaths(entry.probe ? entry.probe.home : '~', this.config.profileName)
    entry.error = ''
    entry.progress = 0
    entry.state = 'connecting'
    try {
      if (!entry.pool) {
        entry.pool = this.deps.createPool(host)
      } else if (typeof entry.pool.setTarget === 'function') {
        // Editing a host (password, key, port) must reach the EXISTING pool:
        // reusing the object without re-pointing it kept the first attempt's
        // credentials, so a corrected password still reported "no credentials".
        entry.pool.setTarget(connectFields(host))
      }
      await entry.pool.connect()
      entry.state = 'probing'
      const probe = await probeRemote(entry.pool, rp)
      if (!probe.home) throw new Error('the remote shell did not report $HOME')
      const paths = remotePaths(probe.home, this.config.profileName)
      entry.probe = probe
      if (!probe.hasTar) throw new Error('the remote host has no tar; dsh-plugin-remote needs tar to unpack the runtime')
      // Node comes from the host (v0.1). The version gate is explicit because
      // the failure it prevents — "cannot start" — is otherwise unexplainable.
      if (!probe.nodePath) {
        throw Object.assign(new Error('node is not installed on this host (needs >= ' + (this.config.minNodeVersion || MIN_NODE_VERSION) + '). Install Node on the remote — the plugin pushes the DSH runtime, not a Node toolchain — or connect to a host that already has it.'), { code: 'NODE_MISSING' })
      }
      const minNode = this.config.minNodeVersion || MIN_NODE_VERSION
      if (!versionAtLeast(probe.nodeVersion, minNode)) {
        throw Object.assign(new Error('remote node ' + probe.nodeVersion + ' is older than the required ' + minNode), { code: 'NODE_OLD' })
      }
      entry.state = 'installing'
      const platform = targetPlatform(probe.os, probe.arch)
      const plugins = this.pluginsFor(host.id)
      const pluginSource = typeof this.deps.pluginSource === 'function' ? this.deps.pluginSource() : ''
      const wanted = inputsHash(bundleInputs({
        dshVersion: this.config.dshVersion,
        platform,
        plugins,
        pluginVersion: this.config.pluginVersion,
        pluginSource,
      }))
      const installed = probe.install
      const upToDate = installed && installed.inputsHash === wanted && probe.profilePresent
      if (!upToDate) {
        const bundle = await this.bundleBuilder.build({
          dshVersion: this.config.dshVersion,
          platform,
          plugins,
          pluginVersion: this.config.pluginVersion,
          pluginSource,
          force: false,
        })
        const done = await installBundle({
        pool: entry.pool,
        bundle,
        rp: paths,
        log: this.log,
        // Upload progress is the only phase long enough that a static "installing"
        // badge looks hung; it rides on the snapshot as a percentage.
        onProgress: (fraction) => { entry.progress = Math.max(0, Math.min(100, Math.round(fraction * 100))) },
      })
        entry.install = done.install
        entry.secret = done.secret
      } else {
        entry.install = installed
        entry.secret = await this.readSecret(entry.pool, paths)
      }
      const dshVersion = await verifyInstalledDsh(entry.pool, paths)
      if (!dshVersion) throw new Error('the pushed profile is incomplete: dsh/package.json is missing')
      entry.dshVersion = dshVersion
      entry.state = 'starting'
      entry.runtime = await this.ensureRuntime(entry, host, paths, probe, dshVersion)
      entry.tunnel = await this.ensureTunnel(entry, entry.runtime.port)
      // The ping goes through the TUNNEL on purpose: that is the exact path the
      // browser will use, so a broken forward fails here instead of in the tab.
      const ping = await this.ping(entry)
      entry.runtime.bootId = ping.bootId || entry.runtime.bootId
      entry.state = 'ready'
      return this.snapshot(host.id)
    } catch (error) {
      entry.state = 'error'
      entry.error = String((error && error.message) || error)
      throw error
    }
  }

  /** Reuse a live runtime when its recorded port still answers, else launch. */

  /**
   * The runtime record the previous connect left on the host.
   *
   * `entry.runtime` lives only in this process: after a plugin reload or an app restart the
   * manager has no memory of the runtime it launched, so every connect used to start ANOTHER
   * `dsh web`, leaving the old ones running (six leaked processes on one host). The record is
   * persisted in `~/.dsh/dsh-plugin-remote/instance.json` and reused instead.
   */
  async readInstance(entry, paths) {
    try {
      const out = execText(await entry.pool.exec('cat ' + shq(paths.instanceFile) + ' 2>/dev/null || true', { timeoutMs: 15000 }))
      if (out.trim() === '') return null
      const parsed = JSON.parse(out)
      return parsed && Number(parsed.port) > 0 ? parsed : null
    } catch { return null }
  }

  /** Persist (or clear) that record on the host. */
  async writeInstance(entry, paths, instance) {
    try {
      const body = instance === null ? '' : JSON.stringify(instance)
      const encoded = Buffer.from(body, 'utf8').toString('base64')
      await entry.pool.exec('printf %s ' + shq(encoded) + ' | base64 -d > ' + shq(paths.instanceFile)
        + ' 2>/dev/null; chmod 600 ' + shq(paths.instanceFile) + ' 2>/dev/null || true', { timeoutMs: 15000 })
    } catch { /* best effort: the record is an optimisation, not the truth */ }
  }

  async ensureRuntime(entry, host, paths, probe, dshVersion) {
    // Prefer the live runtime this process knows about, then the one a previous connect left
    // on the host: launching a second `dsh web` for the same profile is what leaked them.
    let existing = entry.runtime
    if (!existing || !existing.port) existing = await this.readInstance(entry, paths)
    if (existing && existing.port) {
      try {
        const port = await this.openTemporaryTunnel(entry, existing.port)
        await this.pingOnPort(entry, port)
        return existing
      } catch { /* stale record: fall through to a fresh launch */ }
    }
    const started = await this.deps.launch({
      pool: entry.pool,
      rp: paths,
      nodePath: probe.nodePath,
      profileName: this.config.profileName,
      dshVersion,
      waitSeconds: this.config.waitSeconds,
    })
    const runtime = { ...started, bootId: randomBytes(6).toString('hex') }
    await this.writeInstance(entry, paths, {
      pid: runtime.pid,
      port: runtime.port,
      token: runtime.token || '',
      logPath: runtime.logPath || '',
      startedAt: Date.now(),
    })
    return runtime
  }

  async ensureTunnel(entry, remotePort) {
    if (entry.tunnel && entry.tunnel.remotePort === remotePort && entry.tunnel.server) return entry.tunnel
    if (entry.tunnel) entry.tunnel.close()
    const tunnel = this.deps.tunnel({
      pool: entry.pool,
      localPort: this.config.tunnelLocalPort || 0,
      remotePort,
    })
    await tunnel.open()
    return tunnel
  }

  async openTemporaryTunnel(entry, remotePort) {
    const tunnel = this.deps.tunnel({ pool: entry.pool, localPort: 0, remotePort })
    const port = await tunnel.open()
    setTimeout(() => tunnel.close(), 15000).unref?.()
    return port
  }

  async readSecret(pool, rp) {
    try {
      const sftp = await pool.sftp()
      return String(await sftp.readFile(rp.secretFile)).trim()
    } catch {
      return ''
    }
  }

  /** GET one remote-control endpoint through this host's tunnel. */
  async rc(hostId, path, { timeoutMs = 8000, method = 'GET', body } = {}) {
    const entry = this.state(hostId)
    if (!entry.tunnel || !entry.tunnel.port) throw new Error('host is not connected')
    const url = 'http://127.0.0.1:' + entry.tunnel.port + RC_PREFIX + path
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const headers = entry.secret ? { 'x-dsr-secret': entry.secret } : {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      const res = await fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      })
      if (!res.ok) throw Object.assign(new Error('remote control returned ' + res.status), { status: res.status })
      return await res.json()
    } finally {
      clearTimeout(timer)
    }
  }

  async ping(entry) {
    if (!entry.tunnel) throw new Error('no tunnel')
    return this.pingOnPort(entry, entry.tunnel.port)
  }

  async pingOnPort(entry, port) {
    return this.pingOnPortVia(port, entry)
  }

  async pingOnPortVia(port, entry) {
    const url = 'http://127.0.0.1:' + port + RC_PREFIX + '/ping'
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const res = await fetch(url, { headers: entry.secret ? { 'x-dsr-secret': entry.secret } : {}, signal: controller.signal })
      if (!res.ok) throw new Error('ping failed: ' + res.status)
      return await res.json()
    } finally {
      clearTimeout(timer)
    }
  }

  /** Session rows for one host (empty list when the remote cannot answer). */
  /** One remote session's transcript, proxied from the remote half. */
  async transcript(hostId, sessionId, { limit = 200 } = {}) {
    if (!/^session-[A-Za-z0-9-]+$/.test(String(sessionId || ''))) throw new Error('session is required')
    return this.rc(hostId, '/transcript?session=' + encodeURIComponent(String(sessionId)) + '&limit=' + encodeURIComponent(String(limit)), { timeoutMs: 20000 })
  }


  /**
   * Stream one remote session's events to a local HTTP response (SSE passthrough).
   *
   * The remote half owns the log and emits one `message` event per new transcript entry;
   * this only forwards bytes over the tunnel, so the browser sees the turn as it happens.
   *
   * @param {string} hostId - connected host.
   * @param {string} sessionId - remote session id.
   * @param {import('node:http').ServerResponse} response - the local response to stream to.
   * @param {AbortSignal} signal - cancelled when the local client disconnects.
   */
  async watchSession(hostId, sessionId, response, signal) {
    if (!/^session-[A-Za-z0-9-]+$/.test(String(sessionId || ''))) throw new Error('session is required')
    const entry = this.state(hostId)
    if (!entry.tunnel || !entry.tunnel.port) throw new Error('host is not connected')
    const url = 'http://127.0.0.1:' + entry.tunnel.port + RC_PREFIX + '/watch?session=' + encodeURIComponent(String(sessionId))
    const upstream = await fetch(url, {
      headers: {
        ...(entry.secret ? { 'x-dsr-secret': entry.secret } : {}),
        accept: 'text/event-stream',
      },
      signal,
    })
    if (!upstream.ok) throw new Error('remote control returned ' + upstream.status)
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    if (upstream.body === null) { response.end(); return }
    try {
      for await (const chunk of upstream.body) {
        if (signal.aborted) break
        response.write(Buffer.from(chunk))
      }
    } catch { /* the client or the tunnel closed */ } finally {
      try { response.end() } catch { /* already gone */ }
    }
  }

  /** Admit a prompt into a remote session (the agent runs on that host). */
  async prompt(hostId, sessionId, text, { mode = 'queue' } = {}) {
    if (!/^session-[A-Za-z0-9-]+$/.test(String(sessionId || ''))) throw new Error('session is required')
    if (String(text || '').trim() === '') throw new Error('text is required')
    return this.rc(hostId, '/prompt', { method: 'POST', body: { session: sessionId, text: String(text), mode }, timeoutMs: 20000 })
  }

  async sessions(hostId, { limit = 100 } = {}) {
    const entry = this.state(hostId)
    const value = await this.rc(hostId, '/sessions?limit=' + encodeURIComponent(String(limit)))
    entry.lastSessions = { at: nowMs(), rows: value.rows || [], bootId: value.bootId }
    return value
  }

  async ports(hostId) {
    return this.rc(hostId, '/ports')
  }

  async logs(hostId, lines = 200) {
    const entry = this.state(hostId)
    if (!entry.runtime || !entry.runtime.logPath) return { lines: [], path: '' }
    const rp = remotePaths(entry.probe.home, this.config.profileName)
    const out = await entry.pool.exec('tail -n ' + Math.max(1, Math.min(2000, Number(lines) || 200)) + ' ' + shq(entry.runtime.logPath), { timeoutMs: 8000 })
    return { path: entry.runtime.logPath, lines: String(out || '').split('\n') }
  }

  /** Stop the tunnel (and optionally the remote process) for one host. */
  async disconnect(host, { stop = false } = {}) {
    const entry = this.state(host.id)
    if (entry.tunnel) { entry.tunnel.close(); entry.tunnel = null }
    if (stop && entry.pool) {
      const rp = remotePaths(entry.probe === null || entry.probe === undefined ? '~' : entry.probe.home, this.config.profileName)
      const runtime = entry.runtime || await this.readInstance(entry, rp)
      if (runtime && runtime.pid) {
        try { await this.deps.stop({ pool: entry.pool, rp, pid: runtime.pid }) } catch { /* best effort */ }
      }
      entry.runtime = null
      await this.writeInstance(entry, rp, null)
    }
    entry.state = 'disconnected'
    if (entry.pool) { try { entry.pool.close() } catch { /* already closed */ } }
    entry.pool = null
    return this.snapshot(host.id)
  }

  async uninstall(host) {
    const entry = this.state(host.id)
    if (!entry.pool) throw new Error('connect first')
    entry.probe = entry.probe || await probeRemote(entry.pool, remotePaths('~', this.config.profileName))
    await uninstallRuntime(entry.pool, remotePaths(entry.probe.home, this.config.profileName))
    entry.install = null
    return this.snapshot(host.id)
  }
}
