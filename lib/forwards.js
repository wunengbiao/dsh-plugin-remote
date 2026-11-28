// dsh-plugin-remote — SSH local port forwarding (the Ports panel's host half).
//
// One definition is a local TCP listener on 127.0.0.1 that carries every
// accepted connection through the host's SSH connection to
// <remoteHost>:<remotePort> as seen from the remote machine. That is exactly
// what `ssh -L` does, and it is what a VS Code "Ports" row means.
//
// Definitions persist in $DSH_HOME/dsh-plugin-remote/forwards.json; listeners
// never survive a restart on their own. Re-opening a port on the user's machine
// without a click is the kind of convenience that turns into a stale tunnel
// nobody remembers starting, so the panel asks once and then keeps the state
// for the session.
//
// Concurrency rules that matter here:
//   • one start attempt per definition (a double click must not bind twice);
//   • a connection handler must never throw into the event loop — ssh2's
//     forwardOut throws synchronously on a dead client (forwardOutChannel
//     guards that) and an uncaught throw from a net.Server connection handler
//     kills the whole host process.
import net from 'node:net'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { forwardOutChannel } from './pool.js'
import { friendlyMessage } from './errors.js'

/** Local listeners always bind loopback: a forward is for this machine only. */
export const LOCAL_HOST = '127.0.0.1'

const MAX_FORWARDS = 64
const DETECT_TIMEOUT_MS = 12000

/** A route-facing failure: status drives the HTTP code, code drives the copy. */
function failure (message, status, code) {
  return Object.assign(new Error(message), { status, code: code || '' })
}

function intInRange (value, min, max) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) return null
  return number
}

/** One SSH command that lists listening TCP sockets, whatever the remote has. */
const DETECT_COMMAND = [
  'if command -v ss >/dev/null 2>&1; then ss -H -tlnp 2>/dev/null;',
  'elif command -v netstat >/dev/null 2>&1; then netstat -ltnp 2>/dev/null || netstat -ltn 2>/dev/null;',
  'elif command -v lsof >/dev/null 2>&1; then lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null;',
  'else echo __NO_TOOL__; fi',
].join(' ')

/** Extract { address, port } from one socket address token. */
export function socketAddressOf (token) {
  let value = String(token || '').trim()
  if (value === '') return null
  value = value.replace(/^\[|\]$/g, '')
  const colon = value.lastIndexOf(':')
  if (colon < 0) {
    // macOS netstat prints 127.0.0.1.8080
    const dot = value.lastIndexOf('.')
    if (dot < 0) return null
    const port = Number(value.slice(dot + 1))
    return Number.isInteger(port) && port > 0 ? { address: value.slice(0, dot), port } : null
  }
  const port = Number(value.slice(colon + 1))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  const address = value.slice(0, colon).replace(/^\[|\]$/g, '')
  return { address, port }
}

/**
 * Pull a process name out of one tool's line, using only THAT tool's shape.
 *
 * A shared "last word" fallback is how "LISTEN" once ended up in the process
 * column: ss lines start with the state, and one generic regex matched it.
 */
function processNameOf (line, kind) {
  if (kind === 'ss') {
    const users = line.match(/users:\(\("([^"]+)"/)
    return users ? users[1] : ''
  }
  if (kind === 'netstat') {
    const slashed = line.match(/(?:^|\s)(\d+)\/([^\s]+)\s*$/)
    return slashed ? slashed[2] : ''
  }
  const lsof = line.match(/^(\S+)\s+\d+/)
  return lsof ? lsof[1] : ''
}

/** Normalize one address for display: 0.0.0.0/:: become "all interfaces". */
function tidyAddress (address) {
  return String(address || '').replace(/^\[|\]$/g, '')
}

/**
 * Parse `ss -H -tlnp`, `netstat -ltnp` and `lsof -iTCP` output into one
 * deduplicated, port-sorted list. Unparseable lines are ignored — a remote
 * without the tools simply yields an empty list.
 */
export function parseListeningPorts (text) {
  const byPort = new Map()
  const remember = (address, port, process) => {
    if (!Number.isInteger(port) || port <= 0) return
    const previous = byPort.get(port)
    // Prefer the entry that names a process; keep the first address otherwise.
    if (previous !== undefined && (previous.process !== '' || process === '')) return
    byPort.set(port, { port, address: tidyAddress(address), process: process || '' })
  }
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    // ss: LISTEN 0 511 127.0.0.1:8080 0.0.0.0:* users:(("node",pid=1,fd=20))
    const ss = line.match(/^LISTEN\s+\d+\s+\d+\s+(\S+)\s+(\S+)/)
    if (ss) {
      const socket = socketAddressOf(ss[1])
      if (socket) remember(socket.address, socket.port, processNameOf(line, 'ss'))
      continue
    }
    // netstat: tcp 0 0 127.0.0.1:8080 0.0.0.0:* LISTEN 1234/node
    //      or: tcp4 0 0 127.0.0.1.8080 *.* LISTEN
    if (/^tcp\d*\s/.test(line)) {
      const parts = line.split(/\s+/)
      const listenAt = parts.indexOf('LISTEN')
      if (listenAt < 0) continue
      const local = parts[listenAt - 2]
      const socket = socketAddressOf(local)
      if (socket) remember(socket.address, socket.port, processNameOf(line, 'netstat'))
      continue
    }
    // lsof: node 4242 orion 20u IPv4 0x0 0t0 TCP 127.0.0.1:8080 (LISTEN)
    if (line.includes('(LISTEN)')) {
      const local = line.match(/TCP\s+(\S+)\s+\(LISTEN\)/)
      if (local) {
        const socket = socketAddressOf(local[1])
        if (socket) remember(socket.address, socket.port, processNameOf(line, 'lsof'))
      }
    }
  }
  return [...byPort.values()].sort((left, right) => left.port - right.port)
}

/** A start failure the panel can act on. */
function describeStartError (error, def, host) {
  const code = String((error && error.code) || '')
  if (code === 'EADDRINUSE') {
    return failure('本地端口 ' + (def.localPort || '') + ' 已被占用：换一个本地端口，或先关掉占用它的程序。', 409, 'port-in-use')
  }
  if (code === 'EACCES') {
    return failure('没有权限监听本地端口 ' + (def.localPort || '') + '（1024 以下的端口需要管理员权限）。', 400, 'port-denied')
  }
  const where = host ? { host: host.host, port: Number(host.port) || 22 } : {}
  return failure(friendlyMessage(error, where), 502, 'start-failed')
}

/**
 * Create the forward manager.
 *
 * @param {object} deps
 * @param {string} deps.file - forwards.json path.
 * @param {(id: string) => (object|null)} deps.resolveHost - host registry lookup.
 * @param {(host: object) => object} deps.poolForHost - connected-pool factory.
 * @param {(message: string) => void} [deps.log]
 */
export function createForwardManager ({ file, resolveHost, poolForHost, log = () => {} }) {
  /** Persisted definitions. */
  const defs = []
  /** id -> { server, sockets, connections, pool, host, since } */
  const runtime = new Map()
  /** id -> in-flight start promise (one attempt per definition). */
  const starting = new Map()
  /** id -> the last start failure, cleared by a successful start. */
  const errors = new Map()
  /** Set by closeAll(): a late start must not leave a listener behind. */
  let disposed = false

  const load = () => {
    if (!file) return
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const rows = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.defs) ? parsed.defs : []
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue
        if (typeof row.id !== 'string' || row.id === '') continue
        defs.push({
          id: row.id,
          hostId: String(row.hostId || ''),
          remoteHost: String(row.remoteHost || LOCAL_HOST),
          remotePort: Number(row.remotePort) || 0,
          localPort: Number(row.localPort) || 0,
          label: String(row.label || ''),
          createdAt: String(row.createdAt || ''),
        })
      }
    } catch { /* first run, or an unreadable file: start empty */ }
  }
  const save = () => {
    if (!file) return
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      const temp = file + '.tmp'
      writeFileSync(temp, JSON.stringify({ schema: 1, defs }, null, 2) + '\n')
      renameSync(temp, file)
    } catch (error) { log('forwards.json not saved: ' + String((error && error.message) || error)) }
  }
  load()

  const hostOf = (hostId) => {
    try {
      return typeof resolveHost === 'function' ? resolveHost(hostId) || null : null
    } catch { return null }
  }

  const rowOf = (def) => {
    const live = runtime.get(def.id)
    const host = hostOf(def.hostId)
    const failed = errors.get(def.id)
    const startingId = starting.has(def.id)
    return {
      id: def.id,
      hostId: def.hostId,
      hostName: host ? String(host.name || host.host) : String(def.hostId || ''),
      remoteHost: def.remoteHost,
      remotePort: def.remotePort,
      localHost: LOCAL_HOST,
      localPort: live ? live.port : def.localPort,
      label: def.label || (def.remoteHost + ':' + def.remotePort),
      createdAt: def.createdAt,
      status: live ? 'running' : startingId ? 'starting' : failed ? 'error' : 'stopped',
      error: live ? '' : (failed ? String((failed && failed.message) || failed) : ''),
      since: live ? live.since : 0,
      connections: live ? live.connections : 0,
    }
  }

  /** Rows for one host (or every host when hostId is empty). */
  const list = (hostId = '') => defs
    .filter((def) => hostId === '' || def.hostId === String(hostId))
    .map(rowOf)

  const teardown = (id) => {
    const live = runtime.get(id)
    if (!live) return
    runtime.delete(id)
    try { live.server.close() } catch { /* already closed */ }
    for (const socket of live.sockets) { try { socket.destroy() } catch { /* gone */ } }
    live.sockets.clear()
  }

  const start = (id) => {
    const def = defs.find((item) => item.id === id)
    if (!def) return Promise.reject(failure('unknown forward ' + id, 404, 'not-found'))
    const live = runtime.get(id)
    if (live && live.server.listening) return Promise.resolve(rowOf(def))
    const inflight = starting.get(id)
    if (inflight) return inflight
    const attempt = (async () => {
      const host = hostOf(def.hostId)
      if (!host) throw failure('转发所属的机器已被删除，请重新添加机器后再启动。', 404, 'host-missing')
      let pool
      try {
        pool = poolForHost(host)
        await pool.connect()
      } catch (error) {
        throw describeStartError(error, def, host)
      }
      // A previous attempt may have bound between the check and here.
      if (runtime.has(id)) return rowOf(def)
      const connectionHandler = (socket) => {
        socket.on('error', () => { /* a client that vanished is not our problem */ })
        const liveEntry = runtime.get(id)
        const attach = async () => {
          let client = pool.client
          if (!client) client = await pool.connect()
          return forwardOutChannel(client, { dstHost: def.remoteHost, dstPort: def.remotePort })
        }
        attach().then((channel) => {
          if (liveEntry === undefined || runtime.get(id) !== liveEntry) {
            try { channel.close() } catch { /* already gone */ }
            socket.destroy()
            return
          }
          liveEntry.sockets.add(socket)
          liveEntry.connections += 1
          let closed = false
          const close = () => {
            if (closed) return
            closed = true
            liveEntry.connections = Math.max(0, liveEntry.connections - 1)
            liveEntry.sockets.delete(socket)
            try { socket.destroy() } catch { /* gone */ }
            try { channel.close() } catch { /* gone */ }
          }
          socket.on('close', close)
          socket.on('error', close)
          channel.on('error', close)
          channel.on('close', close)
          socket.pipe(channel)
          channel.pipe(socket)
        }).catch((error) => {
          // A dead tunnel is a row state, never a process exit.
          errors.set(id, error)
          try { socket.destroy() } catch { /* gone */ }
        })
      }
      /** Bind one fresh server; a failed listen is discarded, never reused. */
      const listenOn = (port) => new Promise((resolve, reject) => {
        const candidate = net.createServer(connectionHandler)
        const onError = (error) => { candidate.removeListener('listening', onListening); reject(error) }
        const onListening = () => { candidate.removeListener('error', onError); resolve(candidate) }
        candidate.once('error', onError)
        candidate.once('listening', onListening)
        candidate.listen(port, LOCAL_HOST)
      })
      let server
      try {
        if (def.localPort > 0) {
          server = await listenOn(def.localPort)
        } else {
          // Prefer the remote port number, so a service on 8080 reads
          // localhost:8080 here (what a VS Code tunnel looks like). When this
          // machine already owns that port, fall back to an ephemeral one.
          try {
            server = await listenOn(def.remotePort)
          } catch (error) {
            if (!error || (error.code !== 'EADDRINUSE' && error.code !== 'EACCES')) throw error
            server = await listenOn(0)
          }
        }
      } catch (error) {
        throw describeStartError(error, def, host)
      }
      const address = server.address()
      runtime.set(id, {
        server,
        sockets: new Set(),
        connections: 0,
        pool,
        host,
        port: address && typeof address.port === 'number' ? address.port : def.localPort,
        since: Date.now(),
      })
      // A listener that dies on its own (port yanked, socket error) must not
      // stay in the map pretending to be healthy.
      server.on('error', (error) => {
        errors.set(id, error)
        teardown(id)
      })
      server.on('close', () => {
        if (runtime.has(id) && runtime.get(id)?.server === server) teardown(id)
      })
      errors.delete(id)
      log('forward ' + id + ' listening on ' + LOCAL_HOST + ':' + (address ? address.port : def.localPort) + ' -> ' + def.remoteHost + ':' + def.remotePort)
      return rowOf(def)
    })()
    starting.set(id, attempt)
    const clear = () => { if (starting.get(id) === attempt) starting.delete(id) }
    attempt.then(clear, (error) => {
      clear()
      errors.set(id, error)
    })
    return attempt
  }

  const stop = (id) => {
    const def = defs.find((item) => item.id === id)
    if (!def) throw failure('unknown forward ' + id, 404, 'not-found')
    teardown(id)
    errors.delete(id)
    return rowOf(def)
  }

  /**
   * Add (or reuse) one forward and start it.
   *
   * A duplicate host+remote port reuses the existing row instead of stacking a
   * second local listener: the panel's "forward this port" button is easy to
   * press twice.
   */
  const add = async (input = {}) => {
    const hostId = String(input.hostId || '').trim()
    if (hostId === '') throw failure('hostId is required', 400, 'bad-request')
    const host = hostOf(hostId)
    if (!host) throw failure('unknown host ' + hostId, 404, 'host-missing')
    const remotePort = intInRange(input.remotePort, 1, 65535)
    if (remotePort === null) throw failure('远端端口必须是 1–65535 之间的整数。', 400, 'bad-port')
    const rawLocal = input.localPort === undefined || input.localPort === null || input.localPort === ''
      ? 0
      : Number(input.localPort)
    const localPort = rawLocal === 0 ? 0 : intInRange(rawLocal, 1, 65535)
    if (localPort === null) throw failure('本地端口必须是 1–65535 之间的整数，留空表示自动分配。', 400, 'bad-port')
    const remoteHost = String(input.remoteHost || '').trim() || LOCAL_HOST
    const existing = defs.find((def) => def.hostId === hostId && def.remoteHost === remoteHost && def.remotePort === remotePort)
    if (existing) {
      if (localPort > 0 && existing.localPort !== localPort) {
        existing.localPort = localPort
        save()
      }
      if (runtime.has(existing.id)) return rowOf(existing)
      try { return await start(existing.id) } catch (error) {
        log('forward start failed: ' + String((error && error.message) || error))
        return rowOf(existing)
      }
    }
    if (defs.length >= MAX_FORWARDS) throw failure('转发数量已达上限（' + MAX_FORWARDS + '）。', 400, 'too-many')
    const def = {
      id: 'fwd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      hostId,
      remoteHost,
      remotePort,
      localPort,
      label: String(input.label || '').trim(),
      createdAt: new Date().toISOString(),
    }
    defs.push(def)
    save()
    try { return await start(def.id) } catch (error) {
      log('forward start failed: ' + String((error && error.message) || error))
      return rowOf(def)
    }
  }

  const remove = (id) => {
    const index = defs.findIndex((item) => item.id === id)
    if (index < 0) throw failure('unknown forward ' + id, 404, 'not-found')
    teardown(id)
    errors.delete(id)
    const [removed] = defs.splice(index, 1)
    save()
    return { id: removed.id }
  }

  const restart = async (id) => {
    teardown(id)
    errors.delete(id)
    return start(id)
  }

  /** Close every listener (plugin unload / host disposal). */
  const closeAll = () => {
    disposed = true
    for (const id of [...runtime.keys()]) teardown(id)
    for (const [id, attempt] of starting) {
      try { attempt.catch(() => {}) } catch { /* ignore */ }
      starting.delete(id)
    }
  }

  /**
   * Ask the host which TCP ports are listening, for the panel's suggestions.
   * Best effort: a remote without ss/netstat/lsof answers with an empty list.
   */
  const detect = async (hostId) => {
    const host = hostOf(String(hostId || ''))
    if (!host) throw failure('unknown host ' + hostId, 404, 'host-missing')
    const pool = poolForHost(host)
    let text = ''
    try {
      await pool.connect()
      const result = await pool.exec(DETECT_COMMAND, { timeoutMs: DETECT_TIMEOUT_MS })
      text = String((result && result.stdout) || '')
    } catch (error) {
      throw failure(friendlyMessage(error, { host: host.host, port: Number(host.port) || 22 }), 502, 'detect-failed')
    }
    if (text.includes('__NO_TOOL__')) {
      return { ports: [], unsupported: true }
    }
    const ports = parseListeningPorts(text)
    // Drop ports already forwarded on this host so the suggestion list is
    // actionable: every remaining row is one click away from working.
    const known = new Set(defs.filter((def) => def.hostId === String(hostId)).map((def) => def.remotePort))
    return { ports: ports.filter((row) => !known.has(row.port)), total: ports.length }
  }

  return { list, add, remove, start, stop, restart, detect, closeAll, hostOf }
}
