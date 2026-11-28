// Remote directory browsing: pure path helpers plus one SFTP walk. The fake
// surface answers as ssh2 does, including symlink attributes.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_ENTRIES, baseNameOf, browseErrorCode, browseRemote, displayPath,
  expandRemotePath, normalizeRemoteDir, parentOf,
} from '../lib/browse.js'

const attrs = (kind, size) => ({
  size: size || 0,
  mtime: 1700000000,
  isDirectory: () => kind === 'dir',
  isSymbolicLink: () => kind === 'link',
})

function fakePool ({ home = '/home/orion', listings = {}, stats = {} } = {}) {
  const calls = { realpath: [], stat: [], readdir: [] }
  const sftp = {
    async realpath (p) {
      calls.realpath.push(p)
      if (p === '.') return home
      const found = listings[p]
      if (!found) throw Object.assign(new Error('No such file'), { code: 2 })
      return p
    },
    async stat (p) {
      calls.stat.push(p)
      if (stats[p] !== undefined) return stats[p]
      if (listings[p] !== undefined) return { isDirectory: () => true, size: 0 }
      throw Object.assign(new Error('No such file'), { code: 2 })
    },
    async readdir (p) {
      calls.readdir.push(p)
      const found = listings[p]
      if (!found) throw Object.assign(new Error('No such file'), { code: 2 })
      return found
    },
  }
  return { pool: { sftp: async () => sftp }, calls }
}

test('expandRemotePath resolves ~, ~/x and relative paths against home', () => {
  assert.equal(expandRemotePath('/home/orion', ''), '/home/orion')
  assert.equal(expandRemotePath('/home/orion', '~'), '/home/orion')
  assert.equal(expandRemotePath('/home/orion', '~/app'), '/home/orion/app')
  assert.equal(expandRemotePath('/home/orion', 'app'), '/home/orion/app')
  assert.equal(expandRemotePath('/home/orion', '/srv/app'), '/srv/app')
})

test('normalizeRemoteDir and parentOf keep the root stable', () => {
  assert.equal(normalizeRemoteDir('/srv/app/'), '/srv/app')
  assert.equal(normalizeRemoteDir('/'), '/')
  assert.equal(normalizeRemoteDir(''), '/')
  assert.equal(parentOf('/srv/app'), '/srv')
  assert.equal(parentOf('/srv'), '/')
  assert.equal(parentOf('/'), '')
})

test('displayPath shortens paths under the home directory', () => {
  assert.equal(displayPath('/home/orion', '/home/orion'), '~')
  assert.equal(displayPath('/home/orion', '/home/orion/app'), '~/app')
  assert.equal(displayPath('/home/orion', '/srv/app'), '/srv/app')
})

test('baseNameOf returns the last segment', () => {
  assert.equal(baseNameOf('/srv/app'), 'app')
  assert.equal(baseNameOf('/'), '/')
})

test('browseErrorCode classifies the SFTP failure text', () => {
  assert.equal(browseErrorCode(new Error('No such file')), 'missing')
  assert.equal(browseErrorCode(new Error('Permission denied')), 'permission')
  assert.equal(browseErrorCode(new Error('not a directory')), 'not-directory')
  assert.equal(browseErrorCode(new Error('sftp operation timed out')), 'timeout')
  assert.equal(browseErrorCode(new Error('All configured authentication methods failed')), 'auth')
  assert.equal(browseErrorCode(new Error('weird')), 'failed')
})

test('browseRemote lists the home directory and sorts folders first', async () => {
  const { pool, calls } = fakePool({
    listings: {
      '/home/orion': [
        { filename: 'README.md', attrs: attrs('file', 12) },
        { filename: 'src', attrs: attrs('dir') },
        { filename: '.config', attrs: attrs('dir') },
        { filename: '..', attrs: attrs('dir') },
      ],
    },
  })
  const out = await browseRemote({ pool })
  assert.equal(out.home, '/home/orion')
  assert.equal(out.path, '/home/orion')
  assert.equal(out.display, '~')
  assert.equal(out.name, 'orion')
  assert.deepEqual(out.entries.map((entry) => entry.name), ['.config', 'src', 'README.md'])
  assert.equal(out.entries[0].type, 'dir')
  assert.equal(out.entries[2].type, 'file')
  assert.equal(calls.readdir[0], '/home/orion')
})

test('a symlink to a directory is enterable; a dangling one is not', async () => {
  const { pool } = fakePool({
    listings: {
      '/home/orion': [
        { filename: 'app', attrs: attrs('link') },
        { filename: 'gone', attrs: attrs('link') },
      ],
    },
    stats: {
      '/home/orion/app': { isDirectory: () => true },
    },
  })
  const out = await browseRemote({ pool, path: '/home/orion' })
  const app = out.entries.find((entry) => entry.name === 'app')
  const gone = out.entries.find((entry) => entry.name === 'gone')
  assert.equal(app.type, 'dir')
  assert.equal(app.link, true)
  assert.equal(gone.type, 'file')
})

test('a parent listing and display name describe one level', async () => {
  const { pool } = fakePool({
    listings: {
      '/home/orion/app': [{ filename: 'src', attrs: attrs('dir') }],
    },
  })
  const out = await browseRemote({ pool, path: '/home/orion/app' })
  assert.equal(out.parent, '/home/orion')
  assert.equal(out.display, '~/app')
  assert.equal(out.name, 'app')
})

test('a missing directory fails with the missing code and the attempted path', async () => {
  const { pool } = fakePool({})
  await assert.rejects(
    () => browseRemote({ pool, path: '/nope' }),
    (error) => error.code === 'missing' && error.path === '/nope',
  )
})

test('MAX_ENTRIES caps a listing and reports truncation', async () => {
  const many = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => ({ filename: 'd' + String(i).padStart(3, '0'), attrs: attrs('dir') }))
  const { pool } = fakePool({ listings: { '/home/orion': many } })
  const out = await browseRemote({ pool })
  assert.equal(out.entries.length, MAX_ENTRIES)
  assert.equal(out.truncated, true)
})
