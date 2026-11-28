// dsh-plugin-remote — read a REMOTE session's transcript, in-process.
//
// This runs inside the remote DSH host (the remote half), so the local UI can render the
// conversation natively instead of showing an <iframe> of the remote web app.
//
// The session log is `session.v4.jsonl.zstd`: JSONL, but written as ONE ZSTD FRAME PER
// APPEND (the app appends events as they happen). Node's zstd decompressor stops after the
// first frame, which is why a 14 MB log decodes to a single 200-byte "session" event; the
// frames are therefore located by the zstd magic and decoded one by one.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { zstdDecompressSync, zstdCompressSync } from 'node:zlib'


/**
 * Drop the harness's injected context.
 *
 * Every real user turn is preceded by a `<system-reminder>` block (cwd, file policy,
 * approvals). It is in the log, but it is not what the user typed — a native transcript
 * that shows it buries the conversation.
 *
 * @param {string} text - one block's text.
 * @returns {string} the text without reminder blocks (possibly '').
 */
export function stripSystemReminders(text) {
  return String(text || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '').trim()
}

/** The harness's per-step runtime context ("Time sampled while preparing turn N, step M"). */
const RUNTIME_CONTEXT = /^Time sampled while preparing turn \d+, step \d+:/

/**
 * Whether a user text block is injected context rather than something the user typed.
 * @param {string} text - one block's text.
 * @returns {boolean} true when the harness wrote it.
 */
export function isInjectedContext(text) {
  return RUNTIME_CONTEXT.test(String(text || '').trim())
}

const FRAME_MAGIC = [0x28, 0xb5, 0x2f, 0xfd]

/** Compress one frame (only the tests and fixtures need this). */
export function frame(text) {
  return zstdCompressSync(Buffer.from(text, 'utf8'))
}

/**
 * Decode a log made of concatenated zstd frames.
 *
 * A magic sequence can also occur inside compressed bytes, so a decode that throws is
 * treated as a false positive and skipped.
 *
 * @param {Buffer} buffer - the whole file.
 * @returns {Buffer} the concatenated plain text.
 */
/** How many lines of `text` parse as JSON objects. */
function jsonLineCount(text) {
  let count = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try { JSON.parse(trimmed); count += 1 } catch { return 0 }
  }
  return count
}

/**
 * Decode a log made of concatenated zstd frames.
 *
 * Node's zstd decoder has changed shape across releases: Node 26 returns every concatenated
 * frame from one call, while Node 24 stops after the first one — and, on a buffer it fully
 * understands, walking the frame magics would decode every suffix again and duplicate the
 * whole transcript. So: take the single-shot decode when it yields JSONL, and otherwise fall
 * back to the magic scan, de-duplicated by (seq, type).
 *
 * @param {Buffer} buffer - the whole file.
 * @returns {Buffer} the concatenated plain text.
 */
export function decodeSessionLog(buffer) {
  try {
    const whole = zstdDecompressSync(buffer)
    if (jsonLineCount(whole.toString('utf8')) > 1) return whole
  } catch { /* older decoder: fall through to the scan */ }
  const starts = []
  for (let i = 0; i + 4 <= buffer.length; i += 1) {
    if (
      buffer[i] === FRAME_MAGIC[0] && buffer[i + 1] === FRAME_MAGIC[1]
      && buffer[i + 2] === FRAME_MAGIC[2] && buffer[i + 3] === FRAME_MAGIC[3]
    ) starts.push(i)
  }
  const seen = new Set()
  const parts = []
  for (const start of starts) {
    let chunk
    try { chunk = zstdDecompressSync(buffer.subarray(start)).toString('utf8') } catch { continue }
    for (const line of chunk.split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try { JSON.parse(trimmed) } catch { continue }
      // Suffix re-decodes reproduce the very same lines; real events have unique seqs, so an
      // exact line match is a duplicate.
      if (seen.has(trimmed)) continue
      seen.add(trimmed)
      parts.push(trimmed + '\n')
    }
  }
  return Buffer.from(parts.join(''), 'utf8')
}

/**
 * Locate one session's log under `<home>/.dsh/sessions/<group>/<sessionId>/`.
 * @param {string} home - the DSH home directory.
 * @param {string} sessionId - session id (`session-…`).
 * @returns {string} absolute path ('' when the session has no log yet).
 */
export function sessionLogPath(home, sessionId) {
  const id = String(sessionId || '')
  if (!/^session-[A-Za-z0-9-]+$/.test(id)) return ''
  const root = path.join(String(home || ''), '.dsh', 'sessions')
  let groups = []
  try { groups = readdirSync(root) } catch { return '' }
  for (const group of groups) {
    const file = path.join(root, group, id, 'session.v4.jsonl.zstd')
    try {
      if (statSync(file).isFile()) return file
    } catch { /* not here */ }
  }
  return ''
}


/**
 * Size/mtime of one session's log, for watchers that must not decode it needlessly.
 * @param {string} home - the DSH home directory.
 * @param {string} sessionId - session id.
 * @returns {{file: string, size: number, mtimeMs: number}|null} the stat, or null.
 */
export function sessionLogStat(home, sessionId) {
  const file = sessionLogPath(home, sessionId)
  if (file === '') return null
  try {
    const stat = statSync(file)
    return { file, size: stat.size, mtimeMs: stat.mtimeMs }
  } catch { return null }
}

/** The text of one content block, for the plain-text fallback. */
function blockText(block) {
  if (block === null || typeof block !== 'object') return ''
  if (typeof block.text === 'string') return block.text
  if (block.type === 'image') return '[image]'
  if (typeof block.name === 'string') return block.name
  return ''
}

/**
 * Turn one event into the blocks the UI renders, or null when it carries no content.
 * @param {object} event - one parsed log line.
 * @returns {object|null} a normalized message.
 */
export function toMessage(event) {
  const data = event && event.data ? event.data : {}
  const base = { seq: Number(event && event.seq) || 0, time: Number(event && event.time) || 0 }
  if (event.type === 'user/message') {
    const blocks = (data.content || []).map((block) => {
      if (block.type === 'image') {
        return { type: 'image', text: '[image]', attachment: block.attachment ? block.attachment.attachmentId : '' }
      }
      const raw = blockText(block)
      // Injected runtime context is not something the user typed.
      if (isInjectedContext(raw)) return { type: 'text', text: '' }
      return { type: 'text', text: stripSystemReminders(raw) }
    }).filter((block) => block.type === 'image' || block.text !== '')
    return blocks.length === 0 ? null : { ...base, role: 'user', blocks }
  }
  if (event.type === 'assistant/message') {
    const content = (data.message && data.message.content) || []
    const blocks = content.map((block) => {
      if (block.type === 'reasoning') return { type: 'reasoning', text: block.text || '' }
      if (block.type === 'tool-call' || block.type === 'tool_use') {
        return { type: 'tool-call', name: block.name || '', arguments: block.arguments || block.input || '' }
      }
      return { type: 'text', text: blockText(block) }
    }).filter((block) => block.type === 'tool-call' || block.text !== '')
    return blocks.length === 0 ? null : { ...base, role: 'assistant', turn: Number(data.turn) || 0, blocks }
  }
  if (event.type === 'tool/call') {
    return {
      ...base,
      role: 'tool-call',
      callId: String(data.callId || ''),
      name: String(data.name || ''),
      arguments: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments || {}),
    }
  }
  if (event.type === 'tool/result') {
    const content = (data.message && data.message.content) || []
    const text = content.map(blockText).filter(Boolean).join('\n')
    return {
      ...base,
      role: 'tool-result',
      callId: String(data.toolCallId || data.callId || ''),
      error: !!(data.message && data.message.error),
      text,
    }
  }
  return null
}

/**
 * Read one session's transcript.
 *
 * @param {{home: string, sessionId: string, limit?: number}} spec
 * @returns {{sessionId: string, cwd: string, title: string, messages: object[], total: number, truncated: boolean}}
 */
export function readTranscript({ home, sessionId, limit = 200 }) {
  const file = sessionLogPath(home, sessionId)
  const empty = { sessionId: String(sessionId || ''), cwd: '', title: '', messages: [], total: 0, truncated: false, missing: true }
  if (file === '') return empty
  let text = ''
  try { text = decodeSessionLog(readFileSync(file)).toString('utf8') } catch { return empty }
  let cwd = ''
  let title = ''
  const messages = []
  let total = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    let event
    try { event = JSON.parse(trimmed) } catch { continue }
    if (event.type === 'session') { cwd = String(event.cwd || ''); continue }
    if (event.type === 'session/title' && event.data && typeof event.data.title === 'string') {
      title = event.data.title
      continue
    }
    const message = toMessage(event)
    if (message === null) continue
    total += 1
    messages.push(message)
  }
  const cap = Math.max(1, Math.min(2000, Number(limit) || 200))
  const kept = messages.length > cap ? messages.slice(-cap) : messages
  return {
    sessionId: String(sessionId || ''),
    cwd,
    title,
    messages: kept,
    total,
    truncated: kept.length !== messages.length,
    missing: false,
  }
}
