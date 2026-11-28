// Remote @ completion: bounded traversal, ranking, the failure breaker and the
// fileReferences overlay (local agents must keep the original provider).
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_EXCLUDED_DIRECTORIES, RemoteWorkspaceIndex, createRemoteFileReference,
  installFileReferenceOverlay, isSafeRelativeDir, rankCandidates,
} from '../lib/file-reference.js'

test('rankCandidates prefers exact names, then prefixes, then directories', () => {
  const candidates = [
    { path: 'src/main.c', kind: 'file' },
    { path: 'cmd/main.c', kind: 'file' },
    { path: 'main', kind: 'directory' },
    { path: 'docs/maintenance.md', kind: 'file' },
    { path: 'other.txt', kind: 'file' },
  ]
  const ranked = rankCandidates(candidates, 'main', 10)
  assert.deepEqual(ranked.map((c) => c.path), ['main', 'cmd/main.c', 'src/main.c', 'docs/maintenance.md'])
})

test('isSafeRelativeDir rejects absolute paths and dot-dot segments', () => {
  assert.equal(isSafeRelativeDir('src/app'), true)
  assert.equal(isSafeRelativeDir(''), true)
  assert.equal(isSafeRelativeDir('/etc'), false)
  assert.equal(isSafeRelativeDir('C:\\Windows'), false)
  assert.equal(isSafeRelativeDir('src/../etc'), false)
})

function fakeTree (tree) {
  const calls = []
  const listDir = async (rel) => {
    calls.push(rel)
    if (!(rel in tree)) throw Object.assign(new Error('no such dir'), { code: 'ENOENT' })
    return tree[rel]
  }
  return { listDir, calls }
}

test('RemoteWorkspaceIndex lists one directory and hides excluded noise', async () => {
  const { listDir } = fakeTree({
    '': [
      { name: 'src', kind: 'directory' },
      { name: 'node_modules', kind: 'directory' },
      { name: 'README.md', kind: 'file' },
      { name: '.env', kind: 'file' },
    ],
    src: [{ name: 'main.c', kind: 'file' }],
  })
  const index = new RemoteWorkspaceIndex({ listDir })
  const root = await index.list('', new AbortController().signal)
  assert.deepEqual(root.map((c) => c.path), ['src', 'README.md'])
  const src = await index.list('src/', new AbortController().signal)
  assert.deepEqual(src, [{ path: 'src/main.c', kind: 'file' }])
})

test('a bare query builds one bounded index and reuses it', async () => {
  const { listDir, calls } = fakeTree({
    '': [{ name: 'src', kind: 'directory' }, { name: 'README.md', kind: 'file' }],
    src: [{ name: 'ma', kind: 'file' }, { name: 'main.c', kind: 'file' }],
  })
  const index = new RemoteWorkspaceIndex({ listDir, maxEntries: 10 })
  const first = await index.list('main', new AbortController().signal)
  assert.deepEqual(first.map((c) => c.path), ['src/main.c'])
  const count = calls.length
  const second = await index.list('read', new AbortController().signal)
  assert.deepEqual(second.map((c) => c.path), ['README.md'])
  assert.equal(calls.length, count, 'the settled index answers without re-listing')
})

test('invalidate makes the next bare query rebuild', async () => {
  const { listDir, calls } = fakeTree({ '': [{ name: 'a.txt', kind: 'file' }] })
  const index = new RemoteWorkspaceIndex({ listDir })
  await index.list('a', new AbortController().signal)
  const before = calls.length
  index.invalidate()
  await index.list('a', new AbortController().signal)
  assert.ok(calls.length > before)
})

test('excluded directories are never traversed', async () => {
  const excluded = [...DEFAULT_EXCLUDED_DIRECTORIES]
  const { listDir, calls } = fakeTree({
    '': [{ name: 'node_modules', kind: 'directory' }, { name: 'src', kind: 'directory' }],
    src: [{ name: 'main.c', kind: 'file' }],
  })
  const index = new RemoteWorkspaceIndex({ listDir, excludedDirectories: excluded })
  const out = await index.list('main', new AbortController().signal)
  assert.deepEqual(out.map((c) => c.path), ['src/main.c'])
  assert.ok(!calls.includes('node_modules'))
})

test('the failure breaker opens for a failed listing and later recovers', async () => {
  let now = 1000
  let fail = true
  const provider = createRemoteFileReference({
    listDir: async () => { if (fail) throw new Error('offline'); return [{ name: 'a.txt', kind: 'file' }] },
    config: { failureCooldownMs: 500 },
    now: () => now,
  })
  assert.equal(await provider.list('', new AbortController().signal), null)
  provider.markDown()
  assert.equal(provider.ready(), false)
  now += 600
  assert.equal(provider.ready(), true)
  fail = false
  const out = await provider.list('', new AbortController().signal)
  assert.deepEqual(out.map((c) => c.path), ['a.txt'])
})

test('the overlay answers remote agents and delegates every other agent', async () => {
  const local = [{ path: 'local.txt', kind: 'file' }]
  const remote = [{ path: 'remote.txt', kind: 'file' }]
  const service = { list: async () => local }
  const inner = {
    fileReferences: service,
    effect: () => {},
  }
  const ctx = {
    inject: (names, factory) => { factory(inner); return { dispose: () => {} } },
  }
  const provider = { list: async () => remote, ready: () => true, markDown: () => {}, dispose: () => {} }
  const overlay = installFileReferenceOverlay(ctx, {
    resolve: (agent) => (agent && agent.remote ? provider : null),
  })
  assert.deepEqual(await service.list({ remote: true }, '', new AbortController().signal), remote)
  assert.deepEqual(await service.list({ remote: false }, '', new AbortController().signal), local)
  overlay.dispose()
  assert.deepEqual(await service.list({ remote: true }, '', new AbortController().signal), local)
})

test('a remote listing failure falls back to the local provider', async () => {
  const local = [{ path: 'local.txt', kind: 'file' }]
  const service = { list: async () => local }
  const ctx = { inject: (names, factory) => { factory({ fileReferences: service, effect: () => {} }); return { dispose: () => {} } } }
  let marked = false
  const provider = { list: async () => null, ready: () => true, markDown: () => { marked = true }, dispose: () => {} }
  installFileReferenceOverlay(ctx, { resolve: () => provider })
  assert.deepEqual(await service.list({ remote: true }, '', new AbortController().signal), local)
  assert.equal(marked, true)
})

test('an aborted query propagates instead of falling back', async () => {
  const service = { list: async () => [{ path: 'local', kind: 'file' }] }
  const ctx = { inject: (names, factory) => { factory({ fileReferences: service, effect: () => {} }); return { dispose: () => {} } } }
  const controller = new AbortController()
  controller.abort(new Error('aborted'))
  const provider = {
    list: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }) },
    ready: () => true,
    markDown: () => {},
    dispose: () => {},
  }
  installFileReferenceOverlay(ctx, { resolve: () => provider })
  await assert.rejects(() => service.list({ remote: true }, '', controller.signal), /aborted/)
})
