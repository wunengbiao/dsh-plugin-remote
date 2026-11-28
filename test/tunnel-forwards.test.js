import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { PassThrough } from 'node:stream'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { RuntimeTunnel } from '../lib/tunnel.js'
import { UserForwards } from '../lib/user-forwards.js'

/** A pool whose client forwards every channel to an in-memory echo peer. */
function fakePool(reply = 'pong') {
  const seen = []
  const client = {
    forwardOut(srcHost, srcPort, dstHost, dstPort, callback) {
      seen.push({ srcHost, srcPort, dstHost, dstPort })
      const channel = new PassThrough()
      channel.write(reply)
      callback(null, channel)
    },
  }
  return { seen, connect: async () => client, close() {} }
}

function readOnce(port, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout reading from local port')) }, timeoutMs)
    let data = ''
    socket.on('data', (chunk) => {
      data += chunk.toString()
      clearTimeout(timer)
      socket.destroy()
      resolve(data)
    })
    socket.on('error', (error) => { clearTimeout(timer); reject(error) })
  })
}

test('the runtime tunnel binds loopback and pipes to the remote port', async () => {
  const pool = fakePool('hello-from-remote')
  const tunnel = new RuntimeTunnel({ pool, localPort: 0, remotePort: 4242 })
  const port = await tunnel.open()
  assert.ok(port > 0)
  const got = await readOnce(port)
  assert.equal(got, 'hello-from-remote')
  assert.deepEqual(pool.seen[0], { srcHost: '127.0.0.1', srcPort: 0, dstHost: '127.0.0.1', dstPort: 4242 })
  tunnel.close()
})

test('closing the tunnel releases the port', async () => {
  const pool = fakePool()
  const tunnel = new RuntimeTunnel({ pool, localPort: 0, remotePort: 1 })
  const port = await tunnel.open()
  tunnel.close()
  await new Promise((resolve) => setTimeout(resolve, 30))
  await assert.rejects(() => readOnce(port, 500))
})

test('a forward definition round-trips and validates its ports', async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'dsr-fwd-')), 'forwards.json')
  const forwards = new UserForwards({ file })
  assert.throws(() => forwards.add({ hostId: 'h1', remotePort: 0 }), /remotePort/)
  assert.throws(() => forwards.add({ remotePort: 80 }), /hostId/)
  const def = forwards.add({ hostId: 'h1', remotePort: 8080, autoStart: true })
  assert.equal(forwards.list()[0].remotePort, 8080)
  assert.equal(forwards.list()[0].active, false)
  // A second instance reads the same file back.
  const reloaded = new UserForwards({ file })
  assert.equal(reloaded.list().length, 1)
  assert.equal(reloaded.defs[0].id, def.id)
})

test('starting a forward listens locally and targets the remote port', async () => {
  const forwards = new UserForwards({ file: null })
  const pool = fakePool('forwarded')
  const def = forwards.add({ hostId: 'h1', remotePort: 9090 })
  const live = await forwards.start(def.id, pool)
  assert.ok(live.port > 0 && live.port <= 65535)
  assert.equal(forwards.list()[0].active, true)
  const got = await readOnce(live.port)
  assert.equal(got, 'forwarded')
  assert.equal(pool.seen[0].dstPort, 9090)
  forwards.stop(def.id)
  assert.equal(forwards.list()[0].active, false)
})

test('restore only starts the auto-start definitions of that host', async () => {
  const forwards = new UserForwards({ file: null })
  const pool = fakePool()
  const auto = forwards.add({ hostId: 'h1', remotePort: 7001, autoStart: true })
  const manual = forwards.add({ hostId: 'h1', remotePort: 7002 })
  const other = forwards.add({ hostId: 'h2', remotePort: 7003, autoStart: true })
  const started = await forwards.restore('h1', pool)
  assert.equal(started.length, 1)
  assert.equal(started[0].id, auto.id)
  const active = forwards.list().filter((f) => f.active).map((f) => f.id)
  assert.deepEqual(active, [auto.id])
  assert.equal(active.includes(manual.id), false)
  assert.equal(active.includes(other.id), false)
  forwards.stopHost('h1')
  assert.equal(forwards.list().filter((f) => f.active).length, 0)
})

test('a forward for a host with no connection is refused', async () => {
  const forwards = new UserForwards({ file: null })
  const def = forwards.add({ hostId: 'h1', remotePort: 80 })
  await assert.rejects(() => forwards.start(def.id, null), /not connected/)
})
