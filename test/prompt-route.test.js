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
