// dsh-plugin-remote — browse directories on a host over SFTP.
//
// The workspace picker needs one thing from the host that the local harness
// cannot answer: which directories exist there. Everything is done through the
// same SFTP surface the rw_* tools use, so symlinks, permissions and the two
// SSH backends behave exactly like a normal remote read.
//
// Returned paths are always POSIX-style and realpath-resolved: a picker that
// hands back "../app" or a symlink alias would create a workspace whose
// resolver disagrees with what the user saw.
import path from 'node:path'
import { execText } from './shell.js'

/** The biggest listing one call will return (the UI paginates by folder). */
export const MAX_ENTRIES = 400

const posix = path.posix

/** Resolve `~`, `~/x` and plain relative paths against the login home. */
export function expandRemotePath (home, input) {
  const value = String(input === undefined || input === null ? '' : input).trim()
  if (value === '') return home || '/'
  if (value === '~') return home || '/'
  if (value.startsWith('~/')) return posix.join(home || '/', value.slice(2))
  if (value.startsWith('/')) return posix.normalize(value)
  return posix.join(home || '/', value)
}

/** Drop trailing slashes without turning '/' into ''. */
export function normalizeRemoteDir (value) {
  const text = String(value === undefined || value === null ? '' : value).trim()
  if (text === '') return '/'
  const normalized = posix.normalize(text)
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

/** `/` has no parent; every other directory points at its dirname. */
export function parentOf (dir) {
  const value = normalizeRemoteDir(dir)
  if (value === '/') return ''
  return posix.dirname(value)
}

/** How the path reads next to the home shortcut: `~/src/app` or `/srv/app`. */
export function displayPath (home, dir) {
  const base = normalizeRemoteDir(home || '/')
  const value = normalizeRemoteDir(dir)
  if (base !== '/' && (value === base || value.startsWith(base + '/'))) {
    return '~' + (value === base ? '' : value.slice(base.length))
  }
  return value
}

/** Map one SFTP failure onto a code the browser can localize. */
export function browseErrorCode (error) {
  const message = String((error && error.message) || error)
  if (/no such file|not found|does not exist|ENOENT/i.test(message)) return 'missing'
  if (/permission denied|EACCES/i.test(message)) return 'permission'
  if (/not a directory|ENOTDIR/i.test(message)) return 'not-directory'
  if (/timed out|timeout/i.test(message)) return 'timeout'
  if (/auth|credential|password|key/i.test(message)) return 'auth'
  return 'failed'
}

/** A short, stable display name for one directory (`app` or `/`). */
export function baseNameOf (dir) {
  const value = normalizeRemoteDir(dir)
  if (value === '/') return '/'
  return posix.basename(value)
}

/**
 * List one directory level on the host.
 *
 * @param {object} input
 * @param {object} input.pool - connected SshPool (native or OpenSSH).
 * @param {string} [input.path] - requested directory; empty means the login home.
 * @param {number} [input.maxEntries] - cap on returned entries.
 * @returns {Promise<object>} { home, path, parent, display, entries, truncated }
 */
export async function browseRemote ({ pool, path: requested = '', maxEntries = MAX_ENTRIES }) {
  const sftp = await pool.sftp()
  let home = '/'
  // SFTP's realpath('.') resolves against the server root on OpenSSH, so it
  // answers '/' instead of the login home. Ask the shell first; the SFTP
  // fallback keeps test doubles and exotic servers working.
  try {
    if (typeof pool.exec === 'function') {
      const text = execText(await pool.exec('printf %s "$HOME"', { timeoutMs: 8000 })).trim()
      if (text.startsWith('/')) home = normalizeRemoteDir(text)
    }
  } catch { /* fall through to SFTP */ }
  if (home === '/') {
    try { home = normalizeRemoteDir(await sftp.realpath('.')) } catch { /* home is a nicety; keep '/' */ }
  }
  const wanted = expandRemotePath(home, requested)
  let real
  try {
    real = normalizeRemoteDir(await sftp.realpath(wanted))
  } catch (error) {
    const failure = new Error(String((error && error.message) || error))
    failure.code = browseErrorCode(error)
    failure.path = wanted
    throw failure
  }
  let stats
  try {
    stats = await sftp.stat(real)
  } catch (error) {
    const failure = new Error(String((error && error.message) || error))
    failure.code = browseErrorCode(error)
    failure.path = real
    throw failure
  }
  if (!stats || typeof stats.isDirectory !== 'function' || !stats.isDirectory()) {
    const failure = new Error('not a directory: ' + real)
    failure.code = 'not-directory'
    failure.path = real
    throw failure
  }
  let listing
  try {
    listing = await sftp.readdir(real)
  } catch (error) {
    const failure = new Error(String((error && error.message) || error))
    failure.code = browseErrorCode(error)
    failure.path = real
    throw failure
  }
  const cap = Math.max(1, Math.min(Number(maxEntries) || MAX_ENTRIES, MAX_ENTRIES))
  const entries = []
  const symlinks = []
  for (const item of listing || []) {
    const name = String(item && item.filename ? item.filename : '')
    if (name === '' || name === '.' || name === '..') continue
    const attrs = (item && item.attrs) || {}
    const type = attrs.isSymbolicLink && attrs.isSymbolicLink()
      ? 'link'
      : attrs.isDirectory && attrs.isDirectory() ? 'dir' : 'file'
    const entry = {
      name,
      path: posix.join(real, name),
      type,
      size: typeof attrs.size === 'number' ? attrs.size : 0,
      mtime: typeof attrs.mtime === 'number' ? attrs.mtime * 1000 : 0,
    }
    if (type === 'link') symlinks.push(entry)
    entries.push(entry)
  }
  // A symlink to a directory must be enterable (a project is often a link), and a
  // dangling one must not be offered as a folder.
  await Promise.all(symlinks.map(async (entry) => {
    try {
      const target = await sftp.stat(entry.path)
      entry.type = target && target.isDirectory && target.isDirectory() ? 'dir' : 'file'
      entry.link = true
    } catch { entry.type = 'file' }
  }))
  entries.sort((left, right) => {
    if (left.type === 'dir' && right.type !== 'dir') return -1
    if (left.type !== 'dir' && right.type === 'dir') return 1
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
  })
  const visible = entries.slice(0, cap)
  return {
    home,
    path: real,
    parent: parentOf(real),
    display: displayPath(home, real),
    name: baseNameOf(real),
    entries: visible,
    truncated: entries.length > visible.length,
  }
}
