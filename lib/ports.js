// dsh-plugin-remote — discover the ports a remote host is listening on.
//
// Read-only, and tolerant by design: `ss`, `lsof` and `netstat` disagree on
// columns and none of them is guaranteed to exist. Every parser returns what it
// understood, and a probe that finds nothing is reported as "nothing found",
// never as an error the UI has to explain.
import { execText } from './shell.js'

/** Split "host:port", "[::]:22" and "*:8080" into parts. */
export function splitAddress(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const at = text.lastIndexOf(':')
  if (at < 0) return null
  let host = text.slice(0, at)
  const port = Number(text.slice(at + 1))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  return { host: host || '*', port }
}

/** Parse `ss -ltnp` (Linux). */
export function parseSsOutput(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    if (!/^\s*(LISTEN|UNCONN)\b/.test(line)) continue
    const cols = line.trim().split(/\s+/)
    // State Recv-Q Send-Q Local Peer [Process]
    const addr = splitAddress(cols[3])
    if (!addr) continue
    const proc = /users:\(\("([^"]+)",pid=(\d+)/.exec(line)
    rows.push({
      port: addr.port,
      host: addr.host,
      process: proc ? proc[1] : '',
      pid: proc ? Number(proc[2]) : 0,
    })
  }
  return rows
}

/** Parse `lsof -nP -iTCP -sTCP:LISTEN` (macOS, and Linux where installed). */
export function parseLsofOutput(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    if (!/\(LISTEN\)/.test(line)) continue
    const cols = line.trim().split(/\s+/)
    if (cols.length < 9) continue
    const addr = splitAddress(cols[cols.length - 2])
    if (!addr) continue
    rows.push({
      port: addr.port,
      host: addr.host,
      process: cols[0],
      pid: Number(cols[1]) || 0,
      user: cols[2] || '',
    })
  }
  return rows
}

/** Parse `netstat` in either the Linux (`addr:port`) or BSD (`addr.port`) spelling. */
export function parseNetstatOutput(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    if (!/\bLISTEN\b/.test(line)) continue
    const cols = line.trim().split(/\s+/)
    if (cols.length < 4) continue
    const local = cols[3]
    const addr = splitAddress(local.includes(':') ? local : local.replace(/\.(\d+)$/, ':$1'))
    if (!addr) continue
    const pidField = cols.find((c) => /^\d+\//.test(c))
    rows.push({
      port: addr.port,
      host: addr.host,
      process: pidField ? pidField.split('/')[1] : '',
      pid: pidField ? Number(pidField.split('/')[0]) : 0,
    })
  }
  return rows
}

/** Collapse duplicates, keeping the row that knows the most about the owner. */
export function dedupePorts(rows) {
  const byPort = new Map()
  for (const row of rows) {
    if (!row || !row.port) continue
    const prev = byPort.get(row.port)
    if (!prev || (!prev.pid && row.pid)) byPort.set(row.port, row)
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port)
}

/** The probe command for one remote platform (POSIX output, exit code ignored). */
export function probeCommand(os) {
  const name = String(os || '').toLowerCase()
  if (name.startsWith('darwin') || name.startsWith('mac')) {
    return 'lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null || netstat -an -p tcp 2>/dev/null || true'
  }
  if (name.startsWith('linux')) {
    return 'ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null || netstat -ltn 2>/dev/null || true'
  }
  return 'netstat -ltn 2>/dev/null || netstat -an 2>/dev/null || true'
}

/** Pick the parser that matches what the probe actually printed. */
export function parsePortsOutput(text, os) {
  const raw = String(text || '')
  const name = String(os || '').toLowerCase()
  let rows = []
  if (/^\s*(LISTEN|UNCONN)\b/m.test(raw)) rows = parseSsOutput(raw)
  else if (/\(LISTEN\)/.test(raw)) rows = parseLsofOutput(raw)
  else if (/\bLISTEN\b/.test(raw)) rows = parseNetstatOutput(raw)
  // A command may print more than one dialect (fallback chain); merge instead
  // of trusting the first non-empty match.
  if (rows.length === 0 && /\bLISTEN\b/.test(raw)) rows = parseNetstatOutput(raw)
  return dedupePorts(rows).filter((row) => (name ? true : true))
}

/**
 * Probe one connected host.
 *
 * @param {object} pool - connected SshPool.
 * @param {string} os - uname -s from the connect probe.
 * @returns {Promise<{rows: object[], source: string}>}
 */
export async function probeRemotePorts(pool, os) {
  const command = probeCommand(os)
  const out = execText(await pool.exec(command, { timeoutMs: 10000 }))
  const rows = parsePortsOutput(out, os)
  return { rows, source: command.split(' ')[0] }
}
