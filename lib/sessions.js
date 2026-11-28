// dsh-plugin-remote — read the REMOTE host's session list, in-process.
//
// This runs inside the remote DSH host (the remote half of this plugin), so it
// must degrade instead of throw: a minimal profile may lack the sessionQuery
// engine, and an older host may expose neither service. Three sources are
// tried in order and whatever answers wins.
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const isArray = Array.isArray

/** A stable display title when the log carries no title event. */
export function fallbackTitle(cwd, id) {
  const base = String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  if (base) return base
  return String(id || '').replace(/^session-/, '').slice(0, 8)
}

function pickTitle(snapshot) {
  const title = snapshot && snapshot.title
  if (typeof title === 'string') return title
  if (title && typeof title === 'object') {
    if (typeof title.text === 'string') return title.text
    if (typeof title.title === 'string') return title.title
  }
  return ''
}

/** Turn one service answer into a plain row list (shape-tolerant). */
function normalizeSummaries(value) {
  const items = isArray(value) ? value
    : isArray(value && value.items) ? value.items
      : isArray(value && value.sessions) ? value.sessions
        : []
  return items
    .map((s) => ({
      id: String((s && (s.sessionId || s.id)) || ''),
      cwd: (s && s.cwd) || '',
      updatedAt: Number(s && s.updatedAt) || 0,
      running: !!(s && s.running),
      parentSessionId: (s && s.parentSessionId) || undefined,
      origin: (s && s.origin) || undefined,
    }))
    .filter((s) => s.id)
}

async function listSummaries(ctx, signal) {
  const controller = ctx.get('sessionController')
  if (!controller || typeof controller.list !== 'function') return { rows: [], source: '' }
  try {
    const value = await controller.list({}, signal)
    const rows = normalizeSummaries(value)
    return { rows, source: rows.length ? 'sessionController' : '' }
  } catch {
    return { rows: [], source: '' }
  }
}

async function listCorpus(ctx, signal) {
  const query = ctx.get('sessionQuery')
  if (!query || typeof query.listSessions !== 'function') return { rows: [], source: '' }
  try {
    const records = await query.listSessions(signal)
    const rows = (isArray(records) ? records : []).map((r) => ({
      id: String((r && r.header && r.header.id) || ''),
      cwd: (r && r.header && r.header.cwd) || '',
      updatedAt: Number(r && r.header && r.header.createdAt) || 0,
      created: Number(r && r.header && r.header.createdAt) || 0,
    })).filter((r) => r.id)
    return { rows, source: rows.length ? 'sessionQuery' : '' }
  } catch {
    return { rows: [], source: '' }
  }
}

/** Last resort: the session directories on disk carry ids and mtimes. */
function listDiskSessions(home) {
  const root = path.join(home || '', '.dsh', 'sessions')
  const rows = []
  let projects = []
  try { projects = readdirSync(root, { withFileTypes: true }) } catch { return rows }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const projectDir = path.join(root, project.name)
    let entries = []
    try { entries = readdirSync(projectDir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue
      let stat
      try { stat = statSync(path.join(projectDir, entry.name)) } catch { continue }
      rows.push({ id: entry.name, cwd: '', updatedAt: stat.mtimeMs, created: stat.mtimeMs })
    }
  }
  return rows
}

async function readTitles(ctx, ids, signal) {
  const query = ctx.get('sessionQuery')
  if (!query || typeof query.readTitleSnapshots !== 'function' || ids.length === 0) return new Map()
  const map = new Map()
  try {
    const results = await query.readTitleSnapshots(ids, signal)
    for (const result of isArray(results) ? results : []) {
      if (!result || result.status !== 'fulfilled') continue
      const title = pickTitle(result.value)
      if (title) map.set(String(result.sessionId), title)
    }
  } catch { /* titles are decorative; never fail the list for them */ }
  return map
}

/**
 * Merge every available source into one newest-first row list.
 *
 * @param {object} ctx - the remote host's cordis context.
 * @param {object} opts
 * @param {string} opts.home - the remote login home (disk fallback root).
 * @param {number} [opts.limit] - maximum rows.
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{rows: object[], source: string}>}
 */
export async function collectSessions(ctx, { home, limit = 100, signal } = {}) {
  const [summaries, corpus] = await Promise.all([listSummaries(ctx, signal), listCorpus(ctx, signal)])
  const merged = new Map()
  const put = (row) => {
    const prev = merged.get(row.id)
    if (!prev) { merged.set(row.id, { ...row }); return }
    merged.set(row.id, {
      ...prev,
      ...row,
      cwd: prev.cwd || row.cwd,
      updatedAt: Math.max(prev.updatedAt || 0, row.updatedAt || 0),
      running: !!(prev.running || row.running),
    })
  }
  for (const row of summaries.rows) put(row)
  for (const row of corpus.rows) put(row)
  for (const row of listDiskSessions(home)) if (!merged.has(row.id)) put(row)
  const all = [...merged.values()]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, Math.max(1, Math.min(500, Number(limit) || 100)))
  const titles = await readTitles(ctx, all.map((r) => r.id), signal)
  const rows = all.map((r) => ({
    id: r.id,
    title: titles.get(r.id) || fallbackTitle(r.cwd, r.id),
    cwd: r.cwd || '',
    updatedAt: r.updatedAt || 0,
    running: !!r.running,
    parentSessionId: r.parentSessionId,
    isSubagent: r.origin === 'subagent' || !!r.parentSessionId,
  }))
  const source = summaries.source || corpus.source || (all.length ? 'disk' : '')
  return { rows, source }
}
