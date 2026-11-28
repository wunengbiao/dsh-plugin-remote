// Remote file browsing for the Files tab: path resolution, listing and
// previews, against an SFTP surface that answers the way ssh2 does.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_LIST_ENTRIES, MAX_TEXT_BYTES, MAX_WRITE_BYTES, extOf, imageMimeOf, listRemoteDir,
  looksBinary, readRemoteBytes, readRemoteFile, resolveRemoteTarget, writeRemoteFile,
} from '../lib/remote-fs.js'

const attrs = (kind, size) => ({
  size: size === undefined ? 0 : size,
  mtime: 1700000000,
  isDirectory: () => kind === 'dir',
  isFile: () => kind === 'file',
  isSymbolicLink: () => kind === 'link',
})

function fakePool ({ listings = {}, stats = {}, files = {}, partials = {} } = {}) {
  const calls = { readdir: [], stat: [], readFile: [], readPartial: [], writeFile: [] }
  const sftp = {
    async stat (p) {
      calls.stat.push(p)
      if (stats[p] !== undefined) return stats[p]
      if (listings[p] !== undefined) return attrs('dir')
      throw Object.assign(new Error('No such file'), { code: 2 })
    },
    async readdir (p) {
      calls.readdir.push(p)
      if (listings[p] === undefined) throw Object.assign(new Error('No such file'), { code: 2 })
      return listings[p]
    },
    async readFile (p) {
      calls.readFile.push(p)
      if (files[p] === undefined) throw Object.assign(new Error('No such file'), { code: 2 })
      return files[p]
    },
    async readPartial (p, offset, length) {
      calls.readPartial.push([p, offset, length])
      if (partials[p] === undefined) throw Object.assign(new Error('No such file'), { code: 2 })
      return partials[p]
    },
    async writeFile (p, data) {
      calls.writeFile.push([p, data])
      files[p] = data
      if (stats[p] !== undefined) stats[p] = { ...stats[p], size: data.length, mtime: 1700000100 }
    },
  }
  return { pool: { sftp: async () => sftp }, calls }
}

test('extOf reads the last suffix and reports none for a bare name', () => {
  assert.equal(extOf('main.go'), 'go')
  assert.equal(extOf('archive.tar.gz'), 'gz')
  // A name without a dot has no suffix; the browser badges those separately.
  assert.equal(extOf('Dockerfile'), '')
  assert.equal(extOf('.dockerignore'), '')
  assert.equal(extOf('dir/'), '')
})

test('imageMimeOf only claims the formats it can render', () => {
  assert.equal(imageMimeOf('shot.PNG'), 'image/png')
  assert.equal(imageMimeOf('a.jpeg'), 'image/jpeg')
  assert.equal(imageMimeOf('icon.svg'), 'image/svg+xml')
  assert.equal(imageMimeOf('main.go'), '')
})

test('resolveRemoteTarget keeps relative paths under the root and lets absolute paths through', () => {
  assert.equal(resolveRemoteTarget('/srv/app', ''), '/srv/app')
  assert.equal(resolveRemoteTarget('/srv/app', 'src/main.go'), '/srv/app/src/main.go')
  assert.equal(resolveRemoteTarget('/srv/app', './cmd'), '/srv/app/cmd')
  assert.equal(resolveRemoteTarget('/srv/app', '~'), '/srv/app')
  assert.equal(resolveRemoteTarget('/srv/app', '/etc/hosts'), '/etc/hosts')
  // '..' collapses; it can leave the workspace, which is allowed on purpose.
  assert.equal(resolveRemoteTarget('/srv/app', '../other'), '/srv/other')
})

test('looksBinary finds a NUL byte in the sniff window', () => {
  assert.equal(looksBinary(Buffer.from('hello\nworld')), false)
  assert.equal(looksBinary(Buffer.from([0x68, 0x00, 0x69])), true)
  assert.equal(looksBinary(Buffer.alloc(0)), false)
})

test('listRemoteDir sorts directories first and marks a symlinked directory enterable', async () => {
  const { pool } = fakePool({
    listings: {
      '/srv/app': [
        { filename: 'README.md', attrs: attrs('file', 12) },
        { filename: 'src', attrs: attrs('dir') },
        { filename: 'linked', attrs: attrs('link') },
        { filename: 'dangling', attrs: attrs('link') },
        { filename: '..', attrs: attrs('dir') },
      ],
    },
    stats: { '/srv/app/linked': attrs('dir') },
  })
  const out = await listRemoteDir({ pool, root: '/srv/app' })
  assert.equal(out.path, '/srv/app')
  assert.equal(out.root, '/srv/app')
  assert.equal(out.outsideRoot, false)
  assert.equal(out.dirs, 2)
  // Two enterable folders first, then files alphabetically (case-insensitive).
  assert.deepEqual(out.entries.map((entry) => entry.name), ['linked', 'src', 'dangling', 'README.md'])
  assert.equal(out.entries[0].type, 'dir')
  assert.equal(out.entries[0].link, true)
  assert.equal(out.entries[2].type, 'file')
  assert.equal(out.entries[3].ext, 'md')
  assert.equal(out.entries[3].size, 12)
  assert.equal(out.entries[3].mtime, 1700000000000)
})

test('listRemoteDir reports a missing directory with the attempted path', async () => {
  const { pool } = fakePool({})
  await assert.rejects(
    () => listRemoteDir({ pool, root: '/srv/app', path: 'gone' }),
    (error) => error.code === 'missing' && error.path === '/srv/app/gone',
  )
})

test('listRemoteDir refuses a file path and caps a huge directory', async () => {
  const many = Array.from({ length: MAX_LIST_ENTRIES + 3 }, (_, index) => ({ filename: 'f' + index, attrs: attrs('file') }))
  const { pool } = fakePool({ listings: { '/srv/big': many } })
  const out = await listRemoteDir({ pool, root: '/srv/big' })
  assert.equal(out.entries.length, MAX_LIST_ENTRIES)
  assert.equal(out.truncated, true)

  const filePool = fakePool({ stats: { '/srv/app/README.md': attrs('file', 4) } })
  await assert.rejects(
    () => listRemoteDir({ pool: filePool.pool, root: '/srv/app', path: 'README.md' }),
    (error) => error.code === 'not-directory',
  )
})

test('readRemoteFile returns text head and truncates a large file with a range read', async () => {
  const { pool, calls } = fakePool({
    stats: { '/srv/app/small.txt': attrs('file', 11), '/srv/app/big.log': attrs('file', MAX_TEXT_BYTES * 3) },
    files: { '/srv/app/small.txt': Buffer.from('hello world') },
    partials: { '/srv/app/big.log': Buffer.from('line one\nline two\n') },
  })
  const small = await readRemoteFile({ pool, root: '/srv/app', path: 'small.txt' })
  assert.equal(small.kind, 'text')
  assert.equal(small.content, 'hello world')
  assert.equal(small.truncated, false)
  assert.equal(small.name, 'small.txt')

  const big = await readRemoteFile({ pool, root: '/srv/app', path: 'big.log' })
  assert.equal(big.kind, 'text')
  assert.equal(big.truncated, true)
  assert.match(big.content, /line one/)
  assert.deepEqual(calls.readPartial[0].slice(1), [0, MAX_TEXT_BYTES])
})

test('readRemoteFile describes images and binaries instead of inlining them', async () => {
  const binary = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])
  const { pool, calls } = fakePool({
    stats: {
      '/srv/app/logo.png': attrs('file', 2048),
      '/srv/app/build.bin': attrs('file', binary.length),
    },
    files: { '/srv/app/build.bin': binary },
  })
  const image = await readRemoteFile({ pool, root: '/srv/app', path: 'logo.png' })
  assert.equal(image.kind, 'image')
  assert.equal(image.mime, 'image/png')
  assert.equal(image.size, 2048)
  // The bytes are never read for an image descriptor.
  assert.equal(calls.readFile.length, 0)

  const bin = await readRemoteFile({ pool, root: '/srv/app', path: 'build.bin' })
  assert.equal(bin.kind, 'binary')
  assert.equal(bin.reason, 'binary')
})

test('writeRemoteFile writes the complete text and reports the saved file', async () => {
  const { pool, calls } = fakePool({ stats: { '/srv/app/a.txt': attrs('file', 3) } })
  const out = await writeRemoteFile({ pool, root: '/srv/app', path: 'a.txt', content: 'hello\nworld' })
  assert.equal(out.path, '/srv/app/a.txt')
  assert.equal(out.name, 'a.txt')
  assert.equal(out.content, 'hello\nworld')
  assert.equal(out.size, 11)
  assert.equal(out.truncated, false)
  assert.equal(out.ext, 'txt')
  assert.equal(calls.writeFile.length, 1)
  assert.equal(calls.writeFile[0][0], '/srv/app/a.txt')
  assert.equal(calls.writeFile[0][1].toString('utf8'), 'hello\nworld')
})

test('writeRemoteFile refuses the workspace root, a directory and an oversized draft', async () => {
  const { pool, calls } = fakePool({ stats: { '/srv/app/src': attrs('dir'), '/srv/app/a.txt': attrs('file', 3) } })
  await assert.rejects(
    () => writeRemoteFile({ pool, root: '/srv/app', path: '', content: 'x' }),
    (error) => error.code === 'is-directory',
  )
  await assert.rejects(
    () => writeRemoteFile({ pool, root: '/srv/app', path: 'src', content: 'x' }),
    (error) => error.code === 'is-directory',
  )
  await assert.rejects(
    () => writeRemoteFile({ pool, root: '/srv/app', path: 'a.txt', content: 'x'.repeat(MAX_WRITE_BYTES + 1) }),
    (error) => error.code === 'too-large',
  )
  assert.equal(calls.writeFile.length, 0)
})

test('readRemoteFile refuses a directory and readRemoteBytes streams a known image', async () => {
  const { pool } = fakePool({
    stats: { '/srv/app/src': attrs('dir'), '/srv/app/pic.webp': attrs('file', 3) },
    files: { '/srv/app/pic.webp': Buffer.from([1, 2, 3]) },
  })
  await assert.rejects(
    () => readRemoteFile({ pool, root: '/srv/app', path: 'src' }),
    (error) => error.code === 'is-directory',
  )
  const raw = await readRemoteBytes({ pool, root: '/srv/app', path: 'pic.webp' })
  assert.equal(raw.mime, 'image/webp')
  assert.deepEqual([...raw.bytes], [1, 2, 3])
  assert.equal(raw.size, 3)
})
