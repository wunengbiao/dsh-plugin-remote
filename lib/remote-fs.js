// dsh-plugin-remote — read the remote filesystem for the in-app file browser.
//
// The browser half shows a workspace file explorer: list one directory, open one
// file. Both operations run through the same SFTP surface the rw_* tools use, so
// symlinks, permissions and both SSH backends behave exactly like a normal
// remote read — no mirror, no local copy, no second code path.
//
// Everything here is JSON-safe on purpose: the routes hand these objects
// straight to the browser, so no Buffer, Date or Error ever escapes.
import { browseErrorCode } from './browse.js'
import { joinRemoteRel, normalizeRemotePath, relPathUnder } from './paths.js'

/** The biggest directory listing one call returns. */
export const MAX_LIST_ENTRIES = 600

/** Head bytes of a text preview; the UI never renders more than this. */
export const MAX_TEXT_BYTES = 256 * 1024

/** Largest image the raw route will stream. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024

/** Largest text payload the editor will write back in one save. */
export const MAX_WRITE_BYTES = 1024 * 1024

/** Bytes inspected for a NUL when deciding text vs binary. */
const SNIFF_BYTES = 8000

const MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
}

/** One path segment's extension, lowercased and without the dot. */
export function extOf (name) {
  const value = String(name || '')
  const slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  const base = slash >= 0 ? value.slice(slash + 1) : value
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/** Content type for a previewable image, or '' when the name is not an image. */
export function imageMimeOf (name) {
  return MIME[extOf(name)] || ''
}

/**
 * Resolve a requested path against a workspace root.
 *
 * Absolute remote paths (POSIX, Windows drive, UNC) pass through: the user
 * already owns shell access to this host, and refusing to look at /etc would
 * only push the work back into a terminal. Relative paths — including '..' —
 * resolve under the root, and normalizeRemotePath collapses escapes.
 *
 * @param {string} root - the remote workspace root.
 * @param {string} [input] - requested path, '' meaning the root.
 * @returns {string} a normalized absolute remote path.
 */
export function resolveRemoteTarget (root, input) {
  const value = String(input === undefined || input === null ? '' : input).trim()
  const workspace = normalizeRemotePath(root || '/')
  if (value === '' || value === '.' || value === './') return workspace
  if (value === '~') return workspace
  if (value.startsWith('~/')) return normalizeRemotePath(joinRemoteRel(workspace, value.slice(2)))
  const absolute = value.startsWith('/') || value.startsWith('\\\\') || /^[a-zA-Z]:[\\/]/.test(value)
  if (absolute) return normalizeRemotePath(value)
  return normalizeRemotePath(joinRemoteRel(workspace, value))
}

/** A failure the route turns into a localized, actionable message. */
export function fsFailure (message, code, target) {
  const error = new Error(message)
  error.code = code
  error.path = target || ''
  return error
}

function sftpFailure (error, target) {
  const code = browseErrorCode(error)
  return fsFailure(String((error && error.message) || error), code, target)
}

function timeMs (attrs) {
  return typeof attrs.mtime === 'number' && attrs.mtime > 0 ? attrs.mtime * 1000 : 0
}

/**
 * List one directory on the host.
 *
 * @param {object} input
 * @param {object} input.pool - connected pool.
 * @param {string} input.root - workspace root used for relative paths.
 * @param {string} [input.path] - requested directory.
 * @param {number} [input.maxEntries] - cap on returned rows.
 * @returns {Promise<object>} JSON-safe listing.
 */
export async function listRemoteDir ({ pool, root, path: requested = '', maxEntries = MAX_LIST_ENTRIES }) {
  const target = resolveRemoteTarget(root, requested)
  const sftp = await pool.sftp()
  let stats
  try {
    stats = await sftp.stat(target)
  } catch (error) {
    throw sftpFailure(error, target)
  }
  if (!stats || typeof stats.isDirectory !== 'function' || !stats.isDirectory()) {
    throw fsFailure('not a directory: ' + target, 'not-directory', target)
  }
  let listing
  try {
    listing = await sftp.readdir(target)
  } catch (error) {
    throw sftpFailure(error, target)
  }
  const cap = Math.max(1, Math.min(Number(maxEntries) || MAX_LIST_ENTRIES, MAX_LIST_ENTRIES))
  const entries = []
  const links = []
  for (const item of listing || []) {
    const name = String(item && item.filename ? item.filename : '')
    if (name === '' || name === '.' || name === '..') continue
    const attrs = (item && item.attrs) || {}
    const isLink = typeof attrs.isSymbolicLink === 'function' && attrs.isSymbolicLink()
    const entry = {
      name,
      path: normalizeRemotePath(joinRemoteRel(target, name)),
      type: isLink ? 'file' : (typeof attrs.isDirectory === 'function' && attrs.isDirectory() ? 'dir' : 'file'),
      size: typeof attrs.size === 'number' ? attrs.size : 0,
      mtime: timeMs(attrs),
      ext: extOf(name),
    }
    if (isLink) { entry.link = true; links.push(entry) }
    entries.push(entry)
  }
  // A symlink to a directory must be enterable; a dangling one must not be
  // offered as a folder. stat() follows the link, which is the whole point.
  await Promise.all(links.map(async (entry) => {
    try {
      const targetStats = await sftp.stat(entry.path)
      if (targetStats && typeof targetStats.isDirectory === 'function' && targetStats.isDirectory()) entry.type = 'dir'
    } catch { entry.type = 'file' }
  }))
  entries.sort((left, right) => {
    if (left.type === 'dir' && right.type !== 'dir') return -1
    if (left.type !== 'dir' && right.type === 'dir') return 1
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
  })
  const visible = entries.slice(0, cap)
  return {
    root: normalizeRemotePath(root || '/'),
    path: target,
    parent: target === '/' ? '' : normalizeRemotePath(target.slice(0, Math.max(1, target.lastIndexOf('/')))),
    name: target === '/' ? '/' : (target.split(/[\\/]/).filter(Boolean).pop() || '/'),
    outsideRoot: relPathUnder(root || '/', target) === null,
    entries: visible,
    truncated: entries.length > visible.length,
    dirs: entries.filter((entry) => entry.type === 'dir').length,
    files: entries.length - entries.filter((entry) => entry.type === 'dir').length,
  }
}

/** Decode a text buffer, dropping a byte-order mark the editor would show. */
function decodeText (buffer) {
  const text = buffer.toString('utf8')
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
}

/** True when the bytes look like binary content (a NUL in the sniff window). */
export function looksBinary (buffer) {
  const limit = Math.min(buffer.length, SNIFF_BYTES)
  for (let index = 0; index < limit; index++) if (buffer[index] === 0) return true
  return false
}

/**
 * Read one file for preview.
 *
 * Images are described, not inlined: the browser loads them from the raw route
 * so a 4 MB screenshot never becomes JSON. Oversized text is head-truncated
 * through a range read, so a huge log opens instantly.
 *
 * @param {object} input
 * @param {object} input.pool - connected pool.
 * @param {string} input.root - workspace root.
 * @param {string} input.path - requested file.
 * @param {number} [input.maxBytes] - head limit for text.
 * @returns {Promise<object>} JSON-safe preview.
 */
export async function readRemoteFile ({ pool, root, path: requested = '', maxBytes = MAX_TEXT_BYTES }) {
  const target = resolveRemoteTarget(root, requested)
  if (target === normalizeRemotePath(root || '/')) throw fsFailure('is a directory: ' + target, 'is-directory', target)
  const sftp = await pool.sftp()
  let stats
  try {
    stats = await sftp.stat(target)
  } catch (error) {
    throw sftpFailure(error, target)
  }
  if (stats && typeof stats.isDirectory === 'function' && stats.isDirectory()) {
    throw fsFailure('is a directory: ' + target, 'is-directory', target)
  }
  if (!stats || typeof stats.isFile !== 'function' || !stats.isFile()) {
    throw fsFailure('not a regular file: ' + target, 'not-file', target)
  }
  const size = typeof stats.size === 'number' ? stats.size : 0
  const name = target.split(/[\\/]/).filter(Boolean).pop() || target
  const base = {
    path: target,
    name,
    size,
    mtime: timeMs(stats),
    ext: extOf(name),
    mime: imageMimeOf(name),
  }
  if (base.mime !== '') {
    if (size > MAX_IMAGE_BYTES) return { ...base, kind: 'binary', reason: 'too-large' }
    return { ...base, kind: 'image' }
  }
  const limit = Math.max(1024, Math.min(Number(maxBytes) || MAX_TEXT_BYTES, MAX_TEXT_BYTES))
  const truncated = size > limit
  let buffer
  try {
    if (truncated && typeof sftp.readPartial === 'function') {
      buffer = await sftp.readPartial(target, 0, limit)
    } else {
      buffer = await sftp.readFile(target)
      if (buffer.length > limit) buffer = buffer.subarray(0, limit)
    }
  } catch (error) {
    throw sftpFailure(error, target)
  }
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (looksBinary(bytes)) return { ...base, kind: 'binary', reason: 'binary' }
  return {
    ...base,
    kind: 'text',
    content: decodeText(bytes),
    truncated,
  }
}

/**
 * Write edited text back to the host.
 *
 * The browser's editor only ever loads MAX_TEXT_BYTES and disables editing on
 * truncated previews, so a save is a complete file. The route is the only
 * writer: there is no local mirror to sync and no stale copy to merge.
 *
 * @param {object} input
 * @param {object} input.pool - connected pool.
 * @param {string} input.root - workspace root.
 * @param {string} input.path - requested file.
 * @param {string} input.content - complete UTF-8 text.
 * @returns {Promise<object>} JSON-safe descriptor of the saved file.
 */
export async function writeRemoteFile ({ pool, root, path: requested = '', content = '' }) {
  const target = resolveRemoteTarget(root, requested)
  if (target === normalizeRemotePath(root || '/')) throw fsFailure('is a directory: ' + target, 'is-directory', target)
  const text = String(content === undefined || content === null ? '' : content)
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > MAX_WRITE_BYTES) throw fsFailure('file is too large to write', 'too-large', target)
  const sftp = await pool.sftp()
  let before = null
  try {
    before = await sftp.stat(target)
  } catch (error) {
    // A new file is fine; only a real stat failure (permission, timeout) stops.
    if (Number(error && error.code) !== 2) throw sftpFailure(error, target)
  }
  if (before) {
    if (typeof before.isDirectory === 'function' && before.isDirectory()) throw fsFailure('is a directory: ' + target, 'is-directory', target)
    if (typeof before.isFile === 'function' && !before.isFile()) throw fsFailure('not a regular file: ' + target, 'not-file', target)
  }
  try {
    await sftp.writeFile(target, bytes)
  } catch (error) {
    throw sftpFailure(error, target)
  }
  let after = null
  try { after = await sftp.stat(target) } catch { /* write succeeded; mtime is optional */ }
  const name = target.split(/[\\/]/).filter(Boolean).pop() || target
  return {
    path: target,
    name,
    size: bytes.length,
    mtime: after ? timeMs(after) : 0,
    ext: extOf(name),
    kind: 'text',
    content: text,
    truncated: false,
  }
}

/**
 * Read image bytes for the raw route.
 *
 * @param {object} input
 * @param {object} input.pool - connected pool.
 * @param {string} input.root - workspace root.
 * @param {string} input.path - requested file.
 * @returns {Promise<{bytes: Buffer, mime: string, size: number, mtime: number}>}
 */
export async function readRemoteBytes ({ pool, root, path: requested = '' }) {
  const target = resolveRemoteTarget(root, requested)
  const sftp = await pool.sftp()
  let stats
  try {
    stats = await sftp.stat(target)
  } catch (error) {
    throw sftpFailure(error, target)
  }
  if (stats && typeof stats.isDirectory === 'function' && stats.isDirectory()) {
    throw fsFailure('is a directory: ' + target, 'is-directory', target)
  }
  if (!stats || typeof stats.isFile !== 'function' || !stats.isFile()) {
    throw fsFailure('not a regular file: ' + target, 'not-file', target)
  }
  const size = typeof stats.size === 'number' ? stats.size : 0
  if (size > MAX_IMAGE_BYTES) throw fsFailure('file is too large to preview', 'too-large', target)
  let buffer
  try {
    buffer = await sftp.readFile(target)
  } catch (error) {
    throw sftpFailure(error, target)
  }
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const name = target.split(/[\\/]/).filter(Boolean).pop() || target
  return { bytes, mime: imageMimeOf(name) || 'application/octet-stream', size, mtime: timeMs(stats) }
}
