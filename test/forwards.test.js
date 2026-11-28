// SSH local port forwarding: text parsing for the suggestions list, then the
// real listener path (bind, carry bytes, stop) against a loopback echo server
// standing in for the SSH channel.
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createForwardManager, parseListeningPorts, socketAddressOf } from '../lib/forwards.js'

const hosts = { h1: { id: 'h1', name: 'prod', host: '10.0.0.5', port: 22 } }

function echoServer () {
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.pipe(socket)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}

/** A pool whose forwardOut opens a socket to the echo server instead of SSH. */
function echoPool (port) {
  const client = {
    forwardOut (_srcHost, _srcPort, dstHost, dstPort, callback) {
      assert.equal(dstHost, '127.0.0.1')
      assert.equal(dstPort, 8080)
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => callback(null, socket))
      socket.once('error', (error) => callback(error))
      return true
    },
  }
  return { client, connect: async () => client, exec: async () => ({ stdout: '' }) }
}

function makeManager (overrides = {}) {
  const file = overrides.file || path.join(mkdtempSync(path.join(tmpdir(), 'dpr-fwd-')), 'forwards.json')
  const manager = createForwardManager({
    file,
    resolveHost: (id) => hosts[id] || null,
    poolForHost: overrides.poolForHost,
    log: () => {},
  })
  return { manager, file }
}

function readLine (socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no reply within 2s')), 2000)
    socket.once('data', (chunk) => { clearTimeout(timer); resolve(String(chunk)) })
    socket.once('error', (error) => { clearTimeout(timer); reject(error) })
  })
}

async function waitFor (probe, label) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (probe()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting for ' + label)
}

test('socketAddressOf reads every shape ss, netstat and lsof print', () => {
  assert.deepEqual(socketAddressOf('0.0.0.0:8080'), { address: '0.0.0.0', port: 8080 })
  assert.deepEqual(socketAddressOf('[::]:8090'), { address: '::', port: 8090 })
  assert.deepEqual(socketAddressOf('127.0.0.1.8081'), { address: '127.0.0.1', port: 8081 })
  assert.deepEqual(socketAddressOf('*:3000'), { address: '*', port: 3000 })
  assert.equal(socketAddressOf('state'), null)
  assert.equal(socketAddressOf(':0'), null)
})

test('parseListeningPorts understands ss with and without process owners', () => {
  const ss = [
    'LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("node",pid=4242,fd=21))',
    'LISTEN 0 511 127.0.0.1:3000 0.0.0.0:*',
    'LISTEN 0 128 [::]:5432 [::]:*',
  ].join('\n')
  const ports = parseListeningPorts(ss)
  assert.deepEqual(ports.map((row) => row.port), [3000, 5432, 8080])
  assert.equal(ports[2].process, 'node')
  assert.equal(ports[2].address, '0.0.0.0')
  // A line without owners must not invent "LISTEN" as the process name.
  assert.equal(ports[0].process, '')
})

test('parseListeningPorts understands Linux netstat, macOS netstat and lsof', () => {
  const netstat = [
    'tcp        0      0 0.0.0.0:8080            0.0.0.0:*               LISTEN      5150/java',
    'tcp6       0      0 :::9090                 :::*                    LISTEN      5151/node',
  ].join('\n')
  assert.deepEqual(parseListeningPorts(netstat).map((row) => [row.port, row.process]), [[8080, 'java'], [9090, 'node']])

  const macNetstat = [
    'tcp4       0      0  127.0.0.1.7000         *.*                    LISTEN',
    'tcp46      0      0  *.8443                 *.*                    LISTEN',
  ].join('\n')
  assert.deepEqual(parseListeningPorts(macNetstat).map((row) => row.port), [7000, 8443])

  const lsof = 'node      4242 orion   20u  IPv4 0x1 0t0  TCP 127.0.0.1:8080 (LISTEN)'
  const fromLsof = parseListeningPorts(lsof)
  assert.deepEqual(fromLsof.map((row) => [row.port, row.process, row.address]), [[8080, 'node', '127.0.0.1']])
})

test('parseListeningPorts deduplicates one port and prefers the entry naming a process', () => {
  const text = [
    'LISTEN 0 511 0.0.0.0:8080 0.0.0.0:*',
    'LISTEN 0 511 0.0.0.0:8080 0.0.0.0:* users:(("node",pid=9,fd=3))',
    'not a socket line',
  ].join('\n')
  const ports = parseListeningPorts(text)
  assert.equal(ports.length, 1)
  assert.equal(ports[0].process, 'node')
})

test('a forward carries bytes to the remote port and reports its connections', async () => {
  const echo = await echoServer()
  const { manager, file } = makeManager({ poolForHost: () => echoPool(echo.port) })
  try {
    const row = await manager.add({ hostId: 'h1', remotePort: 8080 })
    assert.equal(row.status, 'running')
    assert.ok(row.localPort > 0)
    assert.equal(row.remoteHost, '127.0.0.1')

    const socket = net.connect(row.localPort, '127.0.0.1')
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    socket.write('ping\n')
    assert.equal(await readLine(socket), 'ping\n')
    await waitFor(() => manager.list('h1')[0].connections === 1, 'one active connection')
    socket.destroy()
    await waitFor(() => manager.list('h1')[0].connections === 0, 'connection closed')

    const stopped = manager.stop(row.id)
    assert.equal(stopped.status, 'stopped')
    assert.equal(manager.list('h1')[0].status, 'stopped')

    // The persisted definition survives; only the listener is gone.
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(saved.defs.length, 1)
    assert.equal(saved.defs[0].remotePort, 8080)
  } finally {
    manager.closeAll()
    await echo.close()
  }
})

test('adding the same remote port twice reuses the row instead of stacking listeners', async () => {
  const echo = await echoServer()
  const { manager } = makeManager({ poolForHost: () => echoPool(echo.port) })
  try {
    const first = await manager.add({ hostId: 'h1', remotePort: 8080 })
    const second = await manager.add({ hostId: 'h1', remotePort: 8080 })
    assert.equal(second.id, first.id)
    assert.equal(manager.list().length, 1)
  } finally {
    manager.closeAll()
    await echo.close()
  }
})

test('an occupied local port becomes a row error, not a crash', async () => {
  const echo = await echoServer()
  const blocker = net.createServer()
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
  const busyPort = blocker.address().port
  const { manager } = makeManager({ poolForHost: () => echoPool(echo.port) })
  try {
    const row = await manager.add({ hostId: 'h1', remotePort: 8080, localPort: busyPort })
    assert.equal(row.status, 'error')
    assert.match(row.error, /已被占用/)
    assert.equal(manager.list().length, 1)
  } finally {
    manager.closeAll()
    await new Promise((resolve) => blocker.close(resolve))
    await echo.close()
  }
})

test('ports and hosts are validated before anything binds', async () => {
  const { manager } = makeManager({ poolForHost: () => { throw new Error('must not connect') } })
  await assert.rejects(() => manager.add({ hostId: 'h1', remotePort: 0 }), (error) => error.status === 400)
  await assert.rejects(() => manager.add({ hostId: 'h1', remotePort: 70000 }), (error) => error.status === 400)
  await assert.rejects(() => manager.add({ hostId: 'h1' }), (error) => error.status === 400)
  await assert.rejects(() => manager.add({ hostId: 'nope', remotePort: 8080 }), (error) => error.status === 404)
  assert.equal(manager.list().length, 0)
})

test('a persisted definition comes back stopped after a restart', async () => {
  const echo = await echoServer()
  const first = makeManager({ poolForHost: () => echoPool(echo.port) })
  const row = await first.manager.add({ hostId: 'h1', remotePort: 8080, label: 'api' })
  first.manager.closeAll()

  // Same file, fresh process-like manager: only the definition comes back.
  const second = makeManager({ poolForHost: () => echoPool(echo.port), file: first.file })
  try {
    const rows = second.manager.list('h1')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, row.id)
    assert.equal(rows[0].label, 'api')
    assert.equal(rows[0].status, 'stopped')
  } finally {
    second.manager.closeAll()
    await echo.close()
  }
})

test('remove stops the listener and forgets the definition', async () => {
  const echo = await echoServer()
  const { manager } = makeManager({ poolForHost: () => echoPool(echo.port) })
  try {
    const row = await manager.add({ hostId: 'h1', remotePort: 8080 })
    const removed = manager.remove(row.id)
    assert.equal(removed.id, row.id)
    assert.equal(manager.list().length, 0)
    await assert.rejects(
      () => new Promise((resolve, reject) => {
        const socket = net.connect(row.localPort, '127.0.0.1')
        socket.once('connect', () => { socket.destroy(); resolve() })
        socket.once('error', reject)
      }),
      /ECONNREFUSED/,
    )
  } finally {
    manager.closeAll()
    await echo.close()
  }
})

test('detect lists the host ports and hides ones already forwarded', async () => {
  const echo = await echoServer()
  const pool = echoPool(echo.port)
  pool.exec = async () => ({
    stdout: [
      'LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("node",pid=1,fd=3))',
      'LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:*',
    ].join('\n'),
  })
  const { manager } = makeManager({ poolForHost: () => pool })
  try {
    const before = await manager.detect('h1')
    assert.deepEqual(before.ports.map((row) => row.port), [5432, 8080])

    await manager.add({ hostId: 'h1', remotePort: 8080 })
    const after = await manager.detect('h1')
    assert.deepEqual(after.ports.map((row) => row.port), [5432])
    assert.equal(after.total, 2)
  } finally {
    manager.closeAll()
    await echo.close()
  }
})

test('detect reports a host without ss, netstat or lsof as unsupported', async () => {
  const pool = echoPool(1)
  pool.exec = async () => ({ stdout: '__NO_TOOL__' })
  const { manager } = makeManager({ poolForHost: () => pool })
  try {
    const result = await manager.detect('h1')
    assert.deepEqual(result, { ports: [], unsupported: true })
  } finally {
    manager.closeAll()
  }
})
