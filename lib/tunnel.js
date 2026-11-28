// dsh-plugin-remote — the INTERNAL loopback forward that carries one host's
// DSH web surface to this machine.
//
// Deliberately separate from lib/forwards.js: user-facing forwards are
// persisted definitions with labels and auto-reconnect, while this one is
// ephemeral infrastructure tied to one live runtime. Mixing them would put the
// runtime's port in the port panel, where "remove" would silently break the UI.
import net from 'node:net'
import { openForwardChannel } from './forward-channel.js'

/** One local listener backed by an SSH channel to a remote loopback port. */
export class RuntimeTunnel {
  /**
   * @param {object} opts
   * @param {object} opts.pool - SshPool for the host (needs connect()).
   * @param {number} opts.localPort - 0 lets the OS choose.
   * @param {number} opts.remotePort - the remote DSH web port.
   * @param {string} [opts.host] - local bind address (loopback only).
   * @param {object} [opts.net] - injectable module for tests.
   */
  constructor({ pool, localPort = 0, remotePort, host = '127.0.0.1', net: netModule }) {
    this.pool = pool
    this.requestedPort = localPort
    this.remotePort = remotePort
    this.host = host
    this.net = netModule || net
    this.server = null
    this.port = 0
  }

  /** Begin listening. Resolves with the bound local port. */
  async open() {
    if (this.server) return this.port
    const server = this.net.createServer((socket) => {
      this._handle(socket)
    })
    this.server = server
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        server.removeListener('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(this.requestedPort, this.host)
    })
    this.port = server.address().port
    return this.port
  }

  async _handle(socket) {
    socket.on('error', () => { /* the peer going away is normal */ })
    let channel
    try {
      const client = await this.pool.connect()
      channel = await openForwardChannel(client, { dstHost: '127.0.0.1', dstPort: this.remotePort })
    } catch {
      socket.destroy()
      return
    }
    channel.on('error', () => socket.destroy())
    socket.on('error', () => channel.destroy())
    socket.pipe(channel).pipe(socket)
    channel.on('close', () => socket.destroy())
  }

  /** Stop listening. Never touches the remote process. */
  close() {
    const server = this.server
    this.server = null
    if (!server) return
    try { server.close() } catch { /* already closed */ }
  }
}

/** Attach to the token exchange: turns a one-shot launch token into a cookie. */
export function tunnelOrigin(port) {
  return 'http://127.0.0.1:' + port
}
