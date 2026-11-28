// Sending a prompt to a REMOTE session: the local manager must POST to the remote half's
// /rc/prompt with the per-install secret, and the route must reject an empty request.
import test from 'node:test'
import assert from 'node:assert/strict'

import { RuntimeManager } from '../lib/runtime-manager.js'

function managerWithHost() {
  const manager = new RuntimeManager({ config: {}, paths: {}, bundleBuilder: {}, pluginsFor: () => [], log: () => {} })
  manager.hosts.set('h1', { state: 'ready', tunnel: { port: 45678 }, secret: 's3cret' })
  return manager
}

test('manager.prompt posts the prompt to the remote control route', async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return { ok: true, status: 200, json: async () => ({ accepted: true }) }
  }
  try {
    const out = await managerWithHost().prompt('h1', 'session-abc-1', 'hello remote')
    assert.deepEqual(out, { accepted: true })
    assert.equal(calls.length, 1)
    assert.match(calls[0].url, /^http:\/\/127\.0\.0\.1:45678\/dsh-plugin-remote\/rc\/prompt$/)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers['x-dsr-secret'], 's3cret')
    assert.deepEqual(JSON.parse(calls[0].init.body), { session: 'session-abc-1', text: 'hello remote', mode: 'queue' })
  } finally {
    globalThis.fetch = original
  }
})

test('manager.prompt refuses an empty text or a bad session id before dialing', async () => {
  let dialed = 0
  const original = globalThis.fetch
  globalThis.fetch = async () => { dialed += 1; return { ok: true, status: 200, json: async () => ({}) } }
  try {
    await assert.rejects(() => managerWithHost().prompt('h1', 'session-abc-1', '   '), /text is required/)
    await assert.rejects(() => managerWithHost().prompt('h1', '../../etc/passwd', 'hi'), /session is required/)
    assert.equal(dialed, 0)
  } finally {
    globalThis.fetch = original
  }
})

test('ensureRuntime reuses the instance a previous connect left on the host', async () => {
  // The record lives on the HOST: a plugin reload loses entry.runtime, and launching a second
  // `dsh web` for the same profile is what leaked runtimes on a real host.
  const manager = managerWithHost()
  const entry = manager.state('h1')
  entry.pool = {
    exec: async (command) => {
      if (command.includes('cat ')) {
        return { code: 0, stdout: JSON.stringify({ pid: 4242, port: 1483, token: 'tok', logPath: '/tmp/web.log' }), stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
    sftp: async () => { throw new Error('no sftp') },
  }
  let launches = 0
  manager.deps.launch = async () => { launches += 1; return { pid: 1, port: 2000, token: 'x', logPath: '/tmp/x.log' } }
  manager.openTemporaryTunnel = async () => 5555
  manager.pingOnPort = async () => ({ bootId: 'b' })
  const runtime = await manager.ensureRuntime(entry, {}, { instanceFile: '/tmp/instance.json' }, { nodePath: '/usr/bin/node' }, '0.2.2-rc.5')
  assert.equal(runtime.pid, 4242)
  assert.equal(runtime.port, 1483)
  assert.equal(launches, 0, 'a live recorded runtime must not be replaced')
})

test('watchSession streams the remote control route through the tunnel', async () => {
  const manager = managerWithHost()
  const chunks = []
  const response = {
    headersSent: false,
    writeHead (status, headers) { this.headersSent = true; this.status = status; this.headers = headers },
    write (chunk) { chunks.push(Buffer.from(chunk).toString('utf8')) },
    end () { this.ended = true },
  }
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/dsh-plugin-remote\/rc\/watch\?session=session-abc-1$/)
    const body = (async function* () {
      yield Buffer.from('event: ready\ndata: {}\n\n')
      yield Buffer.from('event: message\ndata: {"seq":7,"role":"user"}\n\n')
    })()
    return { ok: true, status: 200, body }
  }
  try {
    await manager.watchSession('h1', 'session-abc-1', response, new AbortController().signal)
  } finally {
    globalThis.fetch = original
  }
  assert.equal(response.status, 200)
  assert.match(response.headers['content-type'], /text\/event-stream/)
  assert.match(chunks.join(''), /event: message/)
  assert.equal(response.ended, true)
})
