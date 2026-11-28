// Remote workspaces: a local mirror directory + metadata that maps a session cwd back to
// the host and remote path. No content mirroring — the rw_* tools use this mapping.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { MIRROR_META, createMirror, listMirrors, mirrorPathFor, mirrorsRoot, readMirrorMeta, removeMirror, resolveMirror } from '../lib/mirror.js'

const home = () => mkdtempSync(path.join(tmpdir(), 'dsr-mirror-'))

test('mirrorPathFor keeps host, port and the remote basename', () => {
  const root = '/tmp/rw'
  assert.equal(mirrorPathFor(root, { host: 'awalife-cn1', port: 22, remotePath: '/home/orion/app' }), path.join(root, 'awalife-cn1-22', 'app'))
  assert.equal(mirrorPathFor(root, { host: '10.0.0.5', port: 2222, remotePath: '/srv/www/' }), path.join(root, '10.0.0.5-2222', 'www'))
})

test('createMirror writes metadata and is idempotent', () => {
  const dirHome = home()
  const root = mirrorsRoot(dirHome)
  const first = createMirror({ root, host: 'Awalife-CN1', port: 22, remotePath: '/home/orion/wecom-archive-poller-go' })
  assert.ok(existsSync(path.join(first.dir, MIRROR_META)))
  assert.equal(first.meta.remotePath, '/home/orion/wecom-archive-poller-go')
  const second = createMirror({ root, host: 'Awalife-CN1', port: 22, remotePath: '/home/orion/wecom-archive-poller-go/' })
  assert.equal(second.dir, first.dir, 'the same remote path reuses one mirror')
  assert.equal(listMirrors(root).length, 1)
})

test('a mirror records the host id that owns it', () => {
  const root = mirrorsRoot(home())
  const { dir, meta } = createMirror({ root, host: 'prod', port: 22, remotePath: '/srv/app', hostId: 'h1' })
  assert.equal(meta.hostId, 'h1')
  assert.equal(readMirrorMeta(dir).hostId, 'h1')
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  assert.equal(resolveMirror(path.join(dir, 'src'), root).hostId, 'h1')
})

test('two host records exposing the same host/port/path do not take over one mirror', () => {
  const root = mirrorsRoot(home())
  const first = createMirror({ root, host: 'prod', port: 22, remotePath: '/srv/app', hostId: 'h1' })
  const second = createMirror({ root, host: 'prod', port: 22, remotePath: '/srv/app', hostId: 'h2' })
  assert.notEqual(second.dir, first.dir)
  assert.equal(readMirrorMeta(first.dir).hostId, 'h1')
  assert.equal(readMirrorMeta(second.dir).hostId, 'h2')
  assert.equal(listMirrors(root).length, 2)
})

test('resolveMirror maps a cwd under the mirror back to the remote path', () => {
  const root = mirrorsRoot(home())
  const { dir } = createMirror({ root, host: 'Awalife-CN1', port: 22, remotePath: '/home/orion/wecom-archive-poller-go' })
  const inside = path.join(dir, 'cmd', 'server')
  mkdirSync(inside, { recursive: true })
  const binding = resolveMirror(inside, root)
  assert.equal(binding.host, 'Awalife-CN1')
  assert.equal(binding.remotePath, '/home/orion/wecom-archive-poller-go/cmd/server')
  assert.equal(resolveMirror(dir, root).remotePath, '/home/orion/wecom-archive-poller-go')
  assert.equal(resolveMirror(path.dirname(dir), root), null, 'the host folder itself is not a workspace')
  assert.equal(resolveMirror('/Users/orion/Coding/research', root), null)
})

test('the deepest mirror wins when one mirror nests inside another', () => {
  const root = mirrorsRoot(home())
  const outer = createMirror({ root, host: 'h1', port: 22, remotePath: '/srv/app' })
  const inner = createMirror({ root, host: 'h1', port: 22, remotePath: '/srv/app/vendor/lib' })
  const deep = path.join(inner.dir, 'src')
  mkdirSync(deep, { recursive: true })
  // The outer mirror's directory is …/app; put the inner mirror physically inside it.
  const nested = path.join(outer.dir, 'vendor-lib')
  mkdirSync(nested, { recursive: true })
  writeFileSync(path.join(nested, MIRROR_META), JSON.stringify({ host: 'h1', port: 22, remotePath: '/srv/app/vendor-lib' }))
  const binding = resolveMirror(path.join(nested, 'x'), root)
  assert.equal(binding.remotePath, '/srv/app/vendor-lib/x')
})

test('a symlinked home still resolves sessions whose cwd is the real path', () => {
  const base = home()
  const link = base + '-link'
  symlinkSync(base, link)
  const root = mirrorsRoot(link)
  const { dir } = createMirror({ root, host: 'h1', port: 22, remotePath: '/srv/app', hostId: 'h1' })
  const realDir = realpathSync(dir)
  const inside = path.join(realDir, 'src')
  const binding = resolveMirror(inside, root)
  assert.ok(binding, 'the canonical cwd must resolve through the symlinked root')
  assert.equal(binding.remotePath, '/srv/app/src')
})

test('removeMirror refuses anything outside the root', () => {
  const root = mirrorsRoot(home())
  assert.throws(() => removeMirror(root, '/etc'), /not a mirror directory/)
  const { dir } = createMirror({ root, host: 'h1', port: 22, remotePath: '/srv/x' })
  assert.equal(removeMirror(root, dir), true)
  assert.equal(existsSync(dir), false)
})
