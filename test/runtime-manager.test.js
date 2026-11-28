// End-to-end orchestration test: connect → probe → install → launch → tunnel →
// ping, with a fake SSH transport and a REAL local HTTP server standing in for the
// remote control API. Everything except the SSH wire is production code.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { RuntimeManager } from '../lib/runtime-manager.js'
import { bundleInputs, inputsHash } from '../lib/runtime-bundle.js'

/** The probe table, reflecting whatever the fake remote currently has. */
function probeText(record = {}) {
  return [
    'HOME=/home/deploy',
    'NODE=/usr/local/bin/node',
    'NODEVER=v24.9.1',
    'UNAME=Linux',
    'MACH=x86_64',
    'TAR=/usr/bin/tar',
    'PROFILE=' + (record.installed ? 'yes' : 'no'),
    'INSTALLB64=' + (record.installJson ? Buffer.from(record.installJson, 'utf8').toString('base64') : ''),
  ].join('\n')
}

function fakePool({ installOutput = '__DSR_INSTALL_OK__', record } = {}) {
  // One remote filesystem per HOST, not per connection: a reconnect must still
  // see the secret and install.json the first connect wrote.
  const writes = record && record.writes ? record.writes : []
  const pool = {
    writes,
    closed: false,
    async connect() { return this },
    async exec(command) {
      if (command.includes('tar -xzf')) return installOutput
      if (command.includes('printf "HOME=')) return probeText(record)
      return ''
    },
    async sftp() {
      return {
        async fastPut() {},
        async writeFile(remote, data) {
          writes.push({ remote, data })
          // The install rotates the per-install secret; the fake remote API
          // must check whatever was actually written.
          if (record && remote.endsWith('/secret')) record.secret = String(data)
          // A real install leaves install.json behind; the next connect's probe
          // reads it, and that is what makes the cache decision possible.
          if (record && remote.endsWith('/install.json')) { record.installed = true; record.installJson = String(data) }
        },
        async readFile(remote) {
          // The installed dsh version is read back from the profile tree.
          if (remote.endsWith('/node_modules/@deepseek-ai/dsh/package.json')) {
            return JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' })
          }
          const hit = writes.find((w) => w.remote === remote)
          if (!hit) throw new Error('ENOENT ' + remote)
          return hit.data
        },
      }
    },
    close() { this.closed = true },
  }
  return pool
}

/** A stand-in for the remote half's /rc/* routes. */
async function rcServer(record) {
  const state = { sessions: [{ id: 'session-1', title: 'Build api', cwd: '/srv/api', updatedAt: Date.now(), running: true }] }
  const server = http.createServer((req, res) => {
    const auth = req.headers['x-dsr-secret']
    if (!record.secret || auth !== record.secret) { res.statusCode = 403; return res.end('{}') }
    const send = (body) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    if (req.url.startsWith('/dsh-plugin-remote/rc/ping')) return send({ bootId: 'boot-1', pid: 4242, pluginVersion: '0.1.0' })
    if (req.url.startsWith('/dsh-plugin-remote/rc/sessions')) return send({ bootId: 'boot-1', rows: state.sessions, source: 'test' })
    if (req.url.startsWith('/dsh-plugin-remote/rc/ports')) return send({ bootId: 'boot-1', rows: [{ port: 8080, process: 'node', pid: 9 }] })
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, port: server.address().port, state }
}

function pluginFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsr-mgr-plugin-'))
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-plugin-remote', version: '0.1.0' }))
  writeFileSync(path.join(dir, 'cordis.patch.yml'), '- insert: []\n')
  const lib = path.join(dir, 'lib')
  mkdirSync(lib)
  writeFileSync(path.join(lib, 'main.js'), '// main')
  return dir
}

async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'dsr-mgr-'))
  const paths = {
    root,
    hostsFile: path.join(root, 'hosts.json'),
    knownHostsFile: path.join(root, 'known_hosts.json'),
    opensshKnownHostsFile: path.join(root, 'known_hosts'),
    forwardsFile: path.join(root, 'forwards.json'),
    logsDir: path.join(root, 'logs'),
    buildRoot: path.join(root, 'build'),
    cacheRoot: path.join(root, 'cache'),
  }
  const record = { secret: '', writes: [] }
  const rc = await rcServer(record)
  const bundleCalls = []
  const builder = {
    async build(spec) {
      bundleCalls.push(spec)
      const tar = path.join(root, 'bundle.tar.gz')
      writeFileSync(tar, 'tarball')
      return {
        tarPath: tar,
        key: 'linux-x64',
        cached: false,
        manifest: {
          // The real hash the manager compares on the next connect.
          inputsHash: inputsHash(bundleInputs(spec)),
          pluginVersion: '0.1.0',
          dshVersion: spec.dshVersion,
          platform: 'linux-x64',
          sha256: 'sha',
          bundles: ['@deepseek-ai/dsh-base'],
        },
      }
    },
  }
  const launched = []
  const tunneled = []
  const manager = new RuntimeManager({
    config: {
      dshVersion: '0.2.2-rc.5',
      profileName: 'dsh-remote',
      minNodeVersion: '24.9.0',
      waitSeconds: 5,
      commandTimeoutMs: 20000,
      connectTimeoutMs: 15000,
      maxOutputChars: 200000,
      tunnelLocalPort: 0,
      pluginVersion: '0.1.0',
    },
    paths,
    bundleBuilder: builder,
    pluginsFor: () => [],
    deps: {
      createPool: () => fakePool({ record }),
      launch: async (spec) => { launched.push(spec); return { pid: 4242, port: 5555, token: 'tok', url: 'http://127.0.0.1:5555/?token=tok', logPath: '/home/deploy/.dsh/dsh-plugin-remote/logs/web-1.log' } },
      tunnel: (args) => {
        tunneled.push(args)
        return { remotePort: args.remotePort, port: rc.port, open: async () => rc.port, close() {} }
      },
      stop: async () => 'stopped',
    },
  })
  return { manager, rc, root, bundleCalls, launched, tunneled, paths, record }
}

const host = { id: 'h1', host: '10.0.0.5', username: 'deploy', port: 22, password: '' }

test('first connect installs, launches and reaches ready', async () => {
  const { manager, rc, bundleCalls, launched, tunneled } = await setup()
  try {
    const snapshot = await manager.connect(host)
    assert.equal(snapshot.state, 'ready')
    assert.equal(bundleCalls.length, 1, 'the first connect builds a bundle')
    assert.equal(launched.length, 1)
    assert.equal(tunneled[0].remotePort, 5555)
    assert.equal(snapshot.runtime.port, 5555)
    assert.equal(snapshot.runtime.bootId, 'boot-1')
    assert.equal(snapshot.tunnelPort, rc.port)
    assert.equal(snapshot.origin, 'http://127.0.0.1:' + rc.port)
  } finally { rc.server.close() }
})

test('a second connect reuses the installed runtime (no rebuild, no relaunch)', async () => {
  const { manager, rc, bundleCalls, launched, root, record } = await setup()
  try {
    await manager.connect(host)
    // The install record now matches the wanted inputs hash, so the second
    // connect must not build again. Force the recorded hash to match what the
    // manager computes by re-connecting against the same install.json.
    const before = bundleCalls.length
    const entry = manager.state('h1')
    entry.pool = null // the local side went away; the remote install stays
    await manager.connect(host)
    assert.equal(bundleCalls.length, before, 'the cached install must be reused')
    assert.equal(launched.length, 1, 'the running remote must not be relaunched')
    assert.ok(root)
  } finally { rc.server.close() }
})

test('sessions and ports come back through the tunnel with the secret', async () => {
  const { manager, rc } = await setup()
  try {
    await manager.connect(host)
    const sessions = await manager.sessions('h1', { limit: 5 })
    assert.equal(sessions.rows.length, 1)
    assert.equal(sessions.rows[0].title, 'Build api')
    const ports = await manager.ports('h1')
    assert.equal(ports.rows[0].port, 8080)
  } finally { rc.server.close() }
})

test('editing a host re-points the EXISTING pool instead of reusing stale credentials', async () => {
  const { manager, rc, record } = await setup()
  const targetCalls = []
  const pool = fakePool({ record })
  pool.setTarget = (fields) => targetCalls.push(fields)
  manager.deps.createPool = () => pool
  try {
    await manager.connect(host)
    // A retry after the user edits the password must reach the live pool.
    await manager.connect({ ...host, password: 'new-secret' })
    assert.ok(targetCalls.length >= 1, 'setTarget must be called on a reused pool')
    assert.equal(targetCalls[targetCalls.length - 1].password, 'new-secret')
  } finally { rc.server.close() }
})

test('a runtime that cannot answer /ping leaves the host in the error state', async () => {
  const { manager, rc } = await setup()
  rc.server.close() // nothing will answer
  await assert.rejects(() => manager.connect(host))
  const snapshot = manager.snapshot('h1')
  assert.equal(snapshot.state, 'error')
  assert.ok(snapshot.error.length > 0)
})

test('the install record carries the inputs hash the next connect compares against', async () => {
  const { manager, rc, bundleCalls } = await setup()
  try {
    await manager.connect(host)
    const installFile = path.join('/home/deploy', '.dsh', 'dsh-plugin-remote', 'install.json')
    const entry = manager.state('h1')
    assert.ok(entry.install, 'install metadata is kept in memory')
    assert.equal(entry.install.inputsHash, inputsHash(bundleInputs({ dshVersion: '0.2.2-rc.5', platform: { os: 'linux', cpu: 'x64', key: 'linux-x64' }, plugins: [], pluginVersion: '0.1.0' })))
    assert.ok(bundleCalls.length === 1)
    assert.ok(installFile)
  } finally { rc.server.close() }
})

test('disconnect drops the tunnel and the pool', async () => {
  const { manager, rc } = await setup()
  try {
    await manager.connect(host)
    const snapshot = await manager.disconnect(host, {})
    assert.equal(snapshot.state, 'disconnected')
    assert.equal(manager.state('h1').tunnel, null)
    assert.equal(manager.state('h1').pool, null)
  } finally { rc.server.close() }
})

test('a host with no tar is refused before any upload', async () => {
  const { manager, rc } = await setup()
  // The probe answer is produced by the fake pool; no tar means no install.
  manager.deps.createPool = () => {
    const pool = fakePool()
    pool.exec = async (command) => (command.includes('printf "HOME=') ? probeText().replace('TAR=/usr/bin/tar', 'TAR=') : '')
    return pool
  }
  try {
    await assert.rejects(() => manager.connect(host), /no tar/)
    assert.equal(manager.snapshot('h1').state, 'error')
  } finally { rc.server.close() }
})

test('an old remote node is refused with an actionable message', async () => {
  const { manager, rc } = await setup()
  manager.deps.createPool = () => {
    const pool = fakePool()
    pool.exec = async (command) => (command.includes('printf "HOME=') ? probeText().replace('NODEVER=v24.9.1', 'NODEVER=v20.11.0') : '')
    return pool
  }
  try {
    await assert.rejects(() => manager.connect(host), /older than the required 24\.9\.0/)
  } finally { rc.server.close() }
})

test('a remote without node is refused', async () => {
  const { manager, rc } = await setup()
  manager.deps.createPool = () => {
    const pool = fakePool()
    pool.exec = async (command) => (command.includes('printf "HOME=') ? probeText().replace('NODE=/usr/local/bin/node', 'NODE=').replace('NODEVER=v24.9.1', 'NODEVER=') : '')
    return pool
  }
  try {
    await assert.rejects(() => manager.connect(host), /node is not installed/)
  } finally { rc.server.close() }
})
