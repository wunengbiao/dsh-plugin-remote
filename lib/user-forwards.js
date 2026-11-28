// dsh-plugin-remote — user-defined local port forwards (`ssh -L`).
//
// Kept separate from the runtime tunnel: these are user intent (persisted, with
// auto-start), the runtime tunnel is infrastructure. One JSON file, one writer,
// one net listener per definition.
import net from 'node:net'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { openForwardChannel } from './forward-channel.js'

const newId = () => 'f' + randomBytes(4).toString('hex')

/**
 * Manages `hostId → listening local port → remote target` forwards.
 */
export class UserForwards {
  /**
   * @param {object} opts
   * @param {string} [opts.file] - forwards.json path (null → memory only).
   * @param {object} [opts.net] - injectable net module for tests.
   */
  constructor({ file = null, net: netModule } = {}) {
    this.file = file
    this.net = netModule || net
    this.defs = []
    this.active = new Map() // id → { server, port, sockets:Set }
    this.load()
  }

  load() {
    if (!this.file) return
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      const list = Array.isArray(parsed) ? parsed : parsed && parsed.defs
      this.defs = (Array.isArray(list) ? list : []).filter((d) => d && d.id && d.hostId && d.remotePort)
    } catch {
      this.defs = []
    }
  }

  save() {
    if (!this.file) return
    mkdirSync(path.dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify({ schema: 1, defs: this.defs }, null, 2))
  }

  /** Definitions plus their live state, newest first. */
  list() {
    return this.defs.map((d) => {
      const live = this.active.get(d.id)
      return {
        id: d.id,
        hostId: d.hostId,
        remotePort: d.remotePort,
        requestedLocalPort: d.localPort || 0,
        localPort: live ? live.port : 0,
        active: !!live,
        autoStart: !!d.autoStart,
        url: live ? 'http://127.0.0.1:' + live.port : '',
      }
    })
  }

  /**
   * Add one definition.
   *
   * @param {object} spec - {hostId, remotePort, localPort?, autoStart?}
   * @returns {object} the definition.
   */
  add({ hostId, remotePort, localPort = 0, autoStart = false }) {
    const port = Number(remotePort)
    if (!hostId) throw Object.assign(new Error('hostId is required'), { status: 400 })
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Object.assign(new Error('remotePort must be 1..65535'), { status: 400 })
    const local = Number(localPort) || 0
    if (local && (local < 1 || local > 65535)) throw Object.assign(new Error('localPort must be 1..65535'), { status: 400 })
    const def = { id: newId(), hostId, remotePort: port, localPort: local, autoStart: !!autoStart, createdAt: new Date().toISOString() }
    this.defs.push(def)
    this.save()
    return def
  }

  remove(id) {
    this.stop(id)
    const before = this.defs.length
    this.defs = this.defs.filter((d) => d.id !== id)
    if (before !== this.defs.length) this.save()
    return before !== this.defs.length
  }

  /**
   * Start listening locally and pipe every connection through `pool`.
   *
   * @returns {Promise<object>} the live entry ({port}).
   */
  async start(id, pool) {
    const def = this.defs.find((d) => d.id === id)
    if (!def) throw Object.assign(new Error('unknown forward ' + id), { status: 404 })
    const live = this.active.get(id)
    if (live) return live
    if (!pool) throw new Error('host is not connected')
    const sockets = new Set()
    const server = this.net.createServer((socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => { /* client went away */ })
      Promise.resolve(pool.connect())
        .then((client) => openForwardChannel(client, { dstHost: '127.0.0.1', dstPort: def.remotePort }))
        .then((channel) => {
          channel.on('error', () => socket.destroy())
          channel.on('close', () => socket.destroy())
          socket.pipe(channel).pipe(socket)
        })
        .catch(() => socket.destroy())
    })
    await new Promise((resolve, reject) => {
      const onError = (err) => { server.removeListener('listening', onListening); reject(err) }
      const onListening = () => { server.removeListener('error', onError); resolve() }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(def.localPort || def.remotePort, '127.0.0.1')
    })
    const entry = { server, port: server.address().port, sockets }
    this.active.set(id, entry)
    return entry
  }

  stop(id) {
    const live = this.active.get(id)
    if (!live) return false
    this.active.delete(id)
    try { live.server.close() } catch { /* already closed */ }
    for (const socket of live.sockets) { try { socket.destroy() } catch { /* gone */ } }
    return true
  }

  /** (Re)start every auto-start definition belonging to one host. */
  async restore(hostId, pool) {
    const started = []
    for (const def of this.defs) {
      if (def.hostId !== hostId || !def.autoStart) continue
      try {
        const live = await this.start(def.id, pool)
        started.push({ id: def.id, port: live.port })
      } catch { /* one bad forward must not block the others */ }
    }
    return started
  }

  /** Stop every live forward belonging to one host (used on disconnect). */
  stopHost(hostId) {
    for (const def of this.defs) {
      if (def.hostId === hostId) this.stop(def.id)
    }
  }

  stopAll() {
    for (const id of [...this.active.keys()]) this.stop(id)
  }
}
