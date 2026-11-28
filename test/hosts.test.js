import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { HostStore, sanitizeHost, connectFields, newHostId } from '../lib/hosts.js'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'dsr-hosts-'))

test('sanitizeHost fills defaults and drops unknown fields', () => {
  const host = sanitizeHost({ host: '10.0.0.5', username: 'root', evil: 'x', port: '2200' })
  assert.equal(host.host, '10.0.0.5')
  assert.equal(host.port, 2200)
  assert.equal(host.username, 'root')
  assert.equal(host.backend, 'native')
  assert.equal(host.hostKeyMode, 'accept-new')
  assert.equal(host.evil, undefined)
  assert.ok(host.id)
})

test('sanitizeHost rejects nonsense ports and modes', () => {
  const host = sanitizeHost({ host: 'h', port: 99999, backend: 'telnet', hostKeyMode: 'trust-me' })
  assert.equal(host.port, 22)
  assert.equal(host.backend, 'native')
  assert.equal(host.hostKeyMode, 'accept-new')
})

test('updating a host keeps its id, password and createdAt', () => {
  const store = new HostStore(path.join(tmp(), 'hosts.json'))
  const first = store.upsert({ host: 'a.example', username: 'u', password: 'secret' })
  const updated = store.upsert({ id: first.id, host: 'a.example', username: 'v' })
  assert.equal(updated.id, first.id)
  assert.equal(updated.username, 'v')
  assert.equal(updated.password, 'secret', 'a blank password field must not erase the stored one')
  assert.equal(updated.createdAt, first.createdAt)
})

test('the browser view never carries the password or the passphrase', () => {
  const store = new HostStore(path.join(tmp(), 'hosts.json'))
  store.upsert({ host: 'b.example', password: 'pw', passphrase: 'pp' })
  const [view] = store.list()
  assert.equal(view.password, undefined)
  assert.equal(view.passphrase, undefined)
  assert.equal(view.hasPassword, true)
})

test('the registry file is written with mode 0600', () => {
  const file = path.join(tmp(), 'hosts.json')
  const store = new HostStore(file)
  store.upsert({ host: 'c.example', password: 'pw' })
  const mode = statSync(file).mode & 0o777
  assert.equal(mode, 0o600)
  assert.ok(readFileSync(file, 'utf8').includes('c.example'))
})

test('remove() only reports removal when something was removed', () => {
  const store = new HostStore(path.join(tmp(), 'hosts.json'))
  const host = store.upsert({ host: 'd.example' })
  assert.equal(store.remove(host.id), true)
  assert.equal(store.remove(host.id), false)
})

test('connectFields exposes only transport inputs', () => {
  const host = sanitizeHost({ host: 'e.example', group: 'prod', port: 22 })
  const fields = connectFields(host)
  assert.equal(fields.host, 'e.example')
  assert.equal(fields.group, undefined)
  assert.equal(newHostId().startsWith('h'), true)
})
