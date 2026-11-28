// dsh-plugin-remote — remote-backed `@file` completion.
//
// DSH resolves `@` candidates through `ctx.fileReferences`, whose shipped
// provider indexes the agent session's LOCAL cwd. A remote session's cwd is the
// empty mapping directory, so `@` listed nothing at all. The seam is a
// single-owner service, so this module WRAPS `fileReferences.list`: a query for
// an agent bound to a remote mapping is answered from the host over SFTP; every
// other agent is delegated to the original implementation untouched.
//
// Candidates are workspace-RELATIVE, POSIX-separated paths (`src/main.c`), the
// same shape the local provider returns. File contents are never read here; the
// model uses rw_* for that.

/** Directory names the traversal hides (same defaults as the local provider). */
export const DEFAULT_EXCLUDED_DIRECTORIES = [
  '.git', 'node_modules', 'dist', 'build', 'out', 'coverage', 'target',
  '.next', '.nuxt', '.turbo', '.venv', '__pycache__', '.pytest_cache',
  '.mypy_cache', '.gradle',
]

const DEFAULT_MAX_RESULTS = 20
const DEFAULT_MAX_ENTRIES = 3000
const DEFAULT_MAX_DIRS = 300
const DEFAULT_TIMEOUT_MS = 4000
const DEFAULT_CACHE_TTL_MS = 10000
const DEFAULT_FAILURE_COOLDOWN_MS = 30000

/** Rank candidates for a query (mirrors the local provider's ordering). */
export function rankCandidates (candidates, query, limit) {
  const ranked = []
  for (const candidate of candidates) {
    const score = scoreCandidate(candidate, query)
    if (score !== undefined) ranked.push({ candidate, score })
  }
  ranked.sort((left, right) =>
    right.score - left.score
    || kindRank(left.candidate.kind) - kindRank(right.candidate.kind)
    || (query === '' ? 0 : left.candidate.path.length - right.candidate.path.length)
    || compareText(left.candidate.path, right.candidate.path))
  return ranked.slice(0, limit).map((entry) => entry.candidate)
}

function scoreCandidate (candidate, query) {
  if (query === '') return 0
  const path = candidate.path.toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const needle = query.toLowerCase()
  const directoryBonus = candidate.kind === 'directory' ? 25 : 0
  if (name === needle) return 1000 + directoryBonus
  if (name.startsWith(needle)) return 900 + directoryBonus
  if (name.includes(needle)) return 700 + directoryBonus
  if (path.includes(needle)) return 500 + directoryBonus
  const subsequence = subsequenceScore(path, needle)
  return subsequence === undefined ? undefined : 300 + subsequence + directoryBonus
}

function subsequenceScore (target, query) {
  let targetIndex = 0
  let gap = 0
  for (const character of query) {
    const found = target.indexOf(character, targetIndex)
    if (found < 0) return undefined
    gap += found - targetIndex
    targetIndex = found + 1
  }
  return Math.max(0, 100 - gap)
}

const kindRank = (kind) => (kind === 'directory' ? 0 : 1)
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0)

function visibleForGlobalQuery (path, query) {
  if (query.startsWith('.') || query.includes('/.')) return true
  return !path.split('/').some((segment) => segment.startsWith('.'))
}

/** Whether a workspace-relative directory is safe (no escape, no absolute). */
export function isSafeRelativeDir (rel) {
  const value = String(rel || '')
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return false
  return !value.split('/').some((segment) => segment === '..')
}

/** Bounded, cached index of one remote tree. */
export class RemoteWorkspaceIndex {
  constructor ({
    listDir,
    maxResults = DEFAULT_MAX_RESULTS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxDirs = DEFAULT_MAX_DIRS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    excludedDirectories = DEFAULT_EXCLUDED_DIRECTORIES,
    onError,
    now = () => Date.now(),
  }) {
    this.listDir = listDir
    this.maxResults = maxResults
    this.maxEntries = maxEntries
    this.maxDirs = maxDirs
    this.timeoutMs = timeoutMs
    this.cacheTtlMs = cacheTtlMs
    this.excluded = new Set(excludedDirectories)
    this.onError = onError
    this.now = now
    this.settled = undefined
    this.generation = undefined
    this.invalidations = 0
    this.disposed = false
  }

  /** Candidates for the active `@` token. */
  async list (rawQuery, signal) {
    throwIfAborted(signal)
    if (this.disposed) return []
    const query = String(rawQuery ?? '').replaceAll('\\', '/')
    const slash = query.lastIndexOf('/')
    if (query === '' || slash >= 0) {
      const directory = slash < 0 ? '' : query.slice(0, slash + 1)
      const fragment = slash < 0 ? '' : query.slice(slash + 1)
      return this.listDirectory(directory, fragment, signal)
    }
    const entries = await this.indexFor(signal)
    throwIfAborted(signal)
    return rankCandidates(entries.filter((candidate) => visibleForGlobalQuery(candidate.path, query)), query, this.maxResults)
  }

  invalidate () {
    if (this.disposed) return
    this.invalidations += 1
  }

  dispose () {
    if (this.disposed) return
    this.disposed = true
    if (this.generation) this.generation.controller.abort(new Error('file-reference index disposed'))
    this.generation = undefined
    this.settled = undefined
  }

  async listDirectory (displayDirectory, fragment, signal) {
    throwIfAborted(signal)
    const rel = displayDirectory.replace(/\/+$/, '')
    if (!isSafeRelativeDir(rel)) return []
    if (rel.split('/').some((segment) => this.excluded.has(segment))) return []
    const items = await this.readDir(rel)
    throwIfAborted(signal)
    const candidates = []
    for (const item of items) {
      const name = String(item.name || '')
      if (!name || name === '.' || name === '..') continue
      if (name.startsWith('.') && !String(fragment).startsWith('.')) continue
      const kind = item.kind === 'directory' ? 'directory' : 'file'
      if (kind === 'directory' && this.excluded.has(name)) continue
      candidates.push({ path: displayDirectory + name, kind })
    }
    return rankCandidates(candidates, fragment, this.maxResults)
  }

  async indexFor (signal) {
    const settled = this.settled
    if (settled === undefined) return waitFor(this.ensureIndex(), signal)
    if (settled.version < this.invalidations || this.now() - settled.builtAt > this.cacheTtlMs) {
      this.ensureIndex().catch(() => {})
    }
    return settled.entries
  }

  ensureIndex () {
    if (this.disposed) return Promise.resolve([])
    if (this.generation !== undefined) return this.generation.promise
    const controller = new AbortController()
    const version = this.invalidations
    const generation = { controller, promise: Promise.resolve([]) }
    generation.promise = this.scan(controller.signal).then((entries) => {
      if (this.disposed) return entries
      this.generation = undefined
      this.settled = { entries, version, builtAt: this.now() }
      return entries
    }, (error) => {
      if (this.generation === generation) this.generation = undefined
      throw error
    })
    this.generation = generation
    return generation.promise
  }

  /** Breadth-first bounded traversal of the remote tree. */
  async scan (signal) {
    const entries = []
    const deadline = this.now() + this.timeoutMs
    const directories = ['']
    let visited = 0
    for (let cursor = 0; cursor < directories.length; cursor += 1) {
      throwIfAborted(signal)
      if (entries.length >= this.maxEntries || visited >= this.maxDirs) break
      if (this.now() > deadline) break
      const rel = directories[cursor]
      visited += 1
      let items
      try {
        items = await this.readDir(rel)
      } catch (error) {
        // Only an unreachable ROOT is a connection failure; a missing subtree
        // is just skipped.
        if (rel === '') throw error
        this.onError?.(error)
        continue
      }
      for (const item of items) {
        throwIfAborted(signal)
        const name = String(item.name || '')
        if (!name || name === '.' || name === '..') continue
        const path = rel === '' ? name : rel + '/' + name
        if (item.kind === 'directory') {
          if (this.excluded.has(name)) continue
          entries.push({ path, kind: 'directory' })
          directories.push(path)
        } else {
          entries.push({ path, kind: 'file' })
        }
        if (entries.length >= this.maxEntries) break
      }
    }
    return entries
  }

  async readDir (rel) {
    const items = await this.listDir(rel)
    return Array.isArray(items) ? items : []
  }
}

function throwIfAborted (signal) {
  if (signal && signal.aborted) throw abortError(signal.reason)
}

function abortError (reason) {
  if (reason instanceof Error) return reason
  const error = new Error('file-reference query aborted')
  error.name = 'AbortError'
  return error
}

function waitFor (promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortError(signal.reason))
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(abortError(signal.reason))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolvePromise(value) },
      (error) => { signal.removeEventListener('abort', onAbort); rejectPromise(error) },
    )
  })
}

/**
 * One workspace's provider with a failure circuit breaker. `list()` returns
 * null when the breaker is open or the remote listing failed, telling the
 * overlay to fall back to the local provider.
 */
export function createRemoteFileReference ({ listDir, config = {}, onError, now }) {
  const index = new RemoteWorkspaceIndex({ listDir, ...config, onError, now })
  const clock = now || (() => Date.now())
  const cooldownMs = config.failureCooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS
  let downUntil = 0
  return {
    root: config.root || '',
    ready: () => clock() >= downUntil,
    markDown: () => { downUntil = clock() + cooldownMs },
    async list (query, signal) {
      try {
        return await index.list(query, signal)
      } catch (error) {
        if (signal && signal.aborted) throw error
        onError?.(error)
        return null
      }
    },
    invalidate: () => index.invalidate(),
    dispose: () => index.dispose(),
  }
}

/**
 * Wrap `ctx.fileReferences.list` so remote-bound agents are served from the
 * host. `resolve(agent)` returns a provider or null; null keeps the original
 * local implementation for that agent.
 */
export function installFileReferenceOverlay (ctx, { resolve, onError } = {}) {
  if (!ctx || typeof ctx.inject !== 'function' || typeof resolve !== 'function') return undefined
  const report = (error) => { try { onError?.(error) } catch { /* logging must not break completion */ } }
  let restore = null
  const fiber = ctx.inject(['fileReferences'], (inner) => {
    const service = inner.fileReferences
    if (!service || typeof service.list !== 'function') return
    const original = service.list
    const patched = function (agent, query, signal) {
      let remote = null
      try { remote = resolve(agent) } catch (error) { report(error); remote = null }
      if (!remote || (typeof remote.ready === 'function' && !remote.ready())) {
        return original.call(service, agent, query, signal)
      }
      const fallback = () => original.call(service, agent, query, signal)
      try {
        return Promise.resolve(remote.list(String(query ?? ''), signal)).then(
          (candidates) => {
            if (candidates === null) { remote.markDown?.(); return fallback() }
            return candidates
          },
          (error) => {
            if (signal && signal.aborted) throw error
            report(error)
            remote.markDown?.()
            return fallback()
          },
        )
      } catch (error) {
        report(error)
        remote.markDown?.()
        return fallback()
      }
    }
    service.list = patched
    restore = () => { if (service.list === patched) service.list = original }
    try {
      inner.effect(() => () => { if (restore) restore() }, 'dsh-plugin-remote: file-reference overlay')
    } catch { /* returned handle still unpatches */ }
  })
  return {
    dispose () {
      try { if (restore) restore() } catch { /* already restored */ }
      restore = null
      try { fiber?.dispose?.() } catch { /* already torn down */ }
    },
  }
}
