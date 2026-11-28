// dsh-plugin-remote — remote workspaces as local mirror directories.
//
// A remote workspace is a LOCAL directory the Harness can own
// (`$DSH_HOME/remote-workspaces/<host>-<port>/<basename>`) plus a metadata file that
// points back at the remote path. The directory stays empty on purpose: every file
// operation goes through the rw_* tools, which resolve the session's cwd back to the
// host + remote path through that metadata. No IDE, no file tree, no mirroring.
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Metadata file that marks a directory as a remote mirror. */
export const MIRROR_META = '.dsh-remote-meta.json'

/** The root that holds every remote mirror. */
export function mirrorsRoot(dshHome) {
  return path.join(String(dshHome || ''), 'remote-workspaces')
}

/** A short, filesystem-safe segment for a host name. */
export function hostSegment(host) {
  return String(host || '').trim().replace(/[^\w.@-]+/g, '_') || 'host'
}

/** `<root>/<host>-<port>/<basename>` for one remote directory. */
export function mirrorPathFor(root, { host, port = 22, remotePath }) {
  const base = String(remotePath || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'workspace'
  return path.join(String(root || ''), hostSegment(host) + '-' + String(Number(port) || 22), base)
}

/** Read the metadata of one existing mirror directory, or null. */
export function readMirrorMeta (dir) {
  try {
    const meta = JSON.parse(readFileSync(path.join(String(dir || ''), MIRROR_META), 'utf8'))
    if (meta === null || typeof meta !== 'object' || typeof meta.host !== 'string' || typeof meta.remotePath !== 'string') return null
    return meta
  } catch {
    return null
  }
}

/**
 * Create (or reuse) the mirror directory for one remote path.
 *
 * A mirror belongs to one host identity. If the natural directory name is
 * already taken by a DIFFERENT host (two machines exposing the same user, port
 * and basename), the new one gets a host-id suffix instead of overwriting the
 * other host's metadata.
 *
 * @param {{root: string, host: string, port?: number, remotePath: string, username?: string, title?: string, hostId?: string}} spec
 * @returns {{dir: string, meta: object}} the mirror directory and its record.
 */
export function createMirror ({ root, host, port = 22, remotePath, username = '', title = '', hostId = '' }) {
  if (!String(host || '').trim()) throw new Error('host is required')
  if (!/^[\\/]/.test(String(remotePath || ''))) throw new Error('remotePath must be absolute')
  const normalized = String(remotePath).replace(/[\\/]+$/, '') || '/'
  const natural = mirrorPathFor(root, { host, port, remotePath: normalized })
  let dir = natural
  const existing = readMirrorMeta(natural)
  if (existing !== null && hostId !== '' && existing.hostId && String(existing.hostId) !== String(hostId)) {
    const suffix = String(hostId).replace(/[^\w-]+/g, '').slice(-6) || 'host'
    dir = natural + '-' + suffix
  }
  mkdirSync(dir, { recursive: true })
  const meta = {
    host: String(host),
    port: Number(port) || 22,
    username: String(username || ''),
    remotePath: normalized,
    title: String(title || ''),
    createdAt: (existing && existing.createdAt) || new Date().toISOString(),
  }
  if (hostId !== '') meta.hostId = String(hostId)
  writeFileSync(path.join(dir, MIRROR_META), JSON.stringify(meta, null, 2) + '\n')
  return { dir, meta }
}

/**
 * Every mirror under one root.
 * @param {string} root - the remote-workspaces root.
 * @returns {Array<{dir: string, meta: object}>} mirrors sorted by host then path.
 */
export function listMirrors(root) {
  const out = []
  let hosts = []
  try { hosts = readdirSync(String(root || ''), { withFileTypes: true }) } catch { return out }
  for (const hostEntry of hosts) {
    if (!hostEntry.isDirectory()) continue
    const hostDir = path.join(root, hostEntry.name)
    let children = []
    try { children = readdirSync(hostDir, { withFileTypes: true }) } catch { continue }
    for (const child of children) {
      if (!child.isDirectory()) continue
      const dir = path.join(hostDir, child.name)
      const meta = readMirrorMeta(dir)
      if (meta !== null) out.push({ dir, meta })
    }
  }
  out.sort((left, right) => (left.meta.host + left.meta.remotePath).localeCompare(right.meta.host + right.meta.remotePath))
  return out
}

/** Whether `cwd` is inside `dir` (or equal to it). */
function isUnder(cwd, dir) {
  const rel = path.relative(dir, cwd)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** DSH canonicalizes a workspace path with realpath; compare like with like.
 *  A path that does not exist yet still gets its existing ancestors resolved,
 *  so /tmp/... and /private/tmp/... compare equal. */
function realPath(value) {
  const resolved = path.resolve(String(value || ''))
  const missing = []
  let current = resolved
  while (true) {
    try {
      const real = realpathSync(current)
      return missing.length === 0 ? real : path.join(real, ...missing.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return resolved
      missing.push(path.basename(current))
      current = parent
    }
  }
}

/**
 * Resolve a session cwd back to the mirror it belongs to.
 *
 * The deepest matching mirror wins, so a mirror nested inside another mirror resolves
 * to the nearer remote root.
 *
 * @param {string} cwd - the session's working directory.
 * @param {string} root - the remote-workspaces root.
 * @returns {{mirrorDir: string, remotePath: string, host: string, port: number, username: string, meta: object}|null}
 *   the binding, or null for a local session.
 */
export function resolveMirror(cwd, root) {
  const base = String(cwd || '')
  if (base === '' || String(root || '') === '') return null
  const target = realPath(base)
  let best = null
  let bestDir = ''
  let bestDepth = -1
  for (const mirror of listMirrors(root)) {
    const dir = realPath(mirror.dir)
    if (!isUnder(target, dir)) continue
    const depth = dir.split(path.sep).length
    if (depth <= bestDepth) continue
    bestDepth = depth
    best = mirror
    bestDir = dir
  }
  if (best === null) return null
  const rel = path.relative(bestDir, target)
  const remotePath = rel === ''
    ? best.meta.remotePath
    : path.posix.join(best.meta.remotePath.replace(/\\/g, '/'), rel.split(path.sep).join('/'))
  return {
    mirrorDir: best.dir,
    remotePath,
    host: best.meta.host,
    hostId: String(best.meta.hostId || ''),
    port: Number(best.meta.port) || 22,
    username: String(best.meta.username || ''),
    meta: best.meta,
  }
}

/** Remove one mirror registration (the directory itself is deleted). */
export function removeMirror(root, dir) {
  const target = path.resolve(String(dir || ''))
  const base = path.resolve(String(root || ''))
  if (!isUnder(target, base) || target === base) throw new Error('not a mirror directory')
  try { if (!statSync(target).isDirectory()) throw new Error('not a directory') } catch { return false }
  rmSync(target, { recursive: true, force: true })
  return true
}
