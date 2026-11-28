import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { RecentStore } from '../lib/recent.js'

const file = () => path.join(mkdtempSync(path.join(tmpdir(), 'dpr-recent-')), 'recent.json')

test('remember keeps newest first, deduped, and caps at eight', () => {
  const store = new RecentStore(file())
  for (let i = 0; i < 10; i += 1) store.remember('h1', '/srv/p' + i)
  assert.equal(store.list('h1').length, 8)
  assert.equal(store.list('h1')[0], '/srv/p9')
  store.remember('h1', '/srv/p5')
  assert.equal(store.list('h1')[0], '/srv/p5')
  assert.equal(store.list('h1').length, 8)
})

test('recent directories are per host and survive a reload', () => {
  const target = file()
  const first = new RecentStore(target)
  first.remember('h1', '/srv/app')
  first.remember('h2', '/opt/x')
  const second = new RecentStore(target)
  assert.deepEqual(second.list('h1'), ['/srv/app'])
  assert.deepEqual(second.list('h2'), ['/opt/x'])
  assert.deepEqual(second.list('nope'), [])
})

test('forget drops one host only', () => {
  const store = new RecentStore(file())
  store.remember('h1', '/srv/app')
  store.remember('h2', '/opt/x')
  assert.equal(store.forget('h1'), true)
  assert.deepEqual(store.list('h1'), [])
  assert.deepEqual(store.list('h2'), ['/opt/x'])
})

test('the file is written 0600', () => {
  const target = file()
  const store = new RecentStore(target)
  store.remember('h1', '/srv/app')
  assert.match(readFileSync(target, 'utf8'), /"h1"/)
  assert.equal(statSync(target).mode & 0o777, 0o600)
})

test('a malformed file loads as empty instead of throwing', () => {
  const target = file()
  const store = new RecentStore(target)
  store.remember('h1', '/srv/app')
  writeFileSync(target, '{not json')
  const reloaded = new RecentStore(target)
  assert.deepEqual(reloaded.list('h1'), [])
})
