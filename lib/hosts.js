// dsh-plugin-remote — the host registry.
//
// One record per SSH host the user configured. The plugin never invents a
// "current host" global: every runtime, tunnel and session list is keyed by
// host id, and several hosts may be connected at the same time.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { resolveMachineSshConfig } from './sshconfig.js'
import { randomBytes } from 'node:crypto'

/** Accepted values, validated in code (schemastery 3.x has no .enum). */
export const HOST_KEY_MODES = ['accept-new', 'verify', 'off']
export const BACKENDS = ['native', 'openssh']

/** A short, filesystem-safe id used in routes and log names. */
export function newHostId() {
  return 'h' + randomBytes(5).toString('hex')
}

const trimmed = (v) => (v == null ? '' : String(v)).trim()

/**
 * Normalize one host record.
 *
 * Unknown fields are dropped rather than stored, so a future field cannot be
 * smuggled in through the settings page; `previous` supplies the values an
 * update must preserve (id, password when the form left it blank).
 *
 * @param {object} input - request body / stored row.
 * @param {object} [previous] - existing record for an update.
 * @returns {object} a complete record.
 */
export function sanitizeHost(input, previous) {
  const base = previous || {}
  const src = input || {}
  const port = Number(src.port ?? base.port ?? 22)
  const id = trimmed(src.id || base.id) || newHostId()
  const out = {
    id,
    name: trimmed(src.name ?? base.name) || trimmed(src.host ?? base.host) || id,
    host: trimmed(src.host ?? base.host),
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 22,
    username: trimmed(src.username ?? base.username),
    useSshConfig: !!(src.useSshConfig ?? base.useSshConfig),
    sshConfigName: trimmed(src.sshConfigName ?? base.sshConfigName),
    privateKeyPath: trimmed(src.privateKeyPath ?? base.privateKeyPath),
    passphrase: trimmed(src.passphrase ?? base.passphrase),
    useAgent: !!(src.useAgent ?? base.useAgent),
    keyboardInteractive: !!(src.keyboardInteractive ?? base.keyboardInteractive),
    backend: BACKENDS.includes(trimmed(src.backend)) ? trimmed(src.backend) : (base.backend || 'native'),
    sshBinary: trimmed(src.sshBinary ?? base.sshBinary),
    shell: trimmed(src.shell ?? base.shell),
    hostKeyMode: HOST_KEY_MODES.includes(trimmed(src.hostKeyMode)) ? trimmed(src.hostKeyMode) : (base.hostKeyMode || 'accept-new'),
    proxy: {
      host: trimmed((src.proxy || base.proxy || {}).host),
      port: Number((src.proxy || base.proxy || {}).port) || 22,
      username: trimmed((src.proxy || base.proxy || {}).username),
      password: trimmed((src.proxy || base.proxy || {}).password),
      privateKeyPath: trimmed((src.proxy || base.proxy || {}).privateKeyPath),
    },
    // Password handling: `password` holds a literal when credentialBackend is
    // 'plain'; otherwise it is empty and the OS secret store owns it.
    password: '',
    credentialBackend: base.credentialBackend || 'plain',
    createdAt: base.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastConnectedAt: base.lastConnectedAt || '',
  }
  const explicitPassword = src.password
  if (explicitPassword !== undefined && explicitPassword !== null && String(explicitPassword) !== '') {
    out.password = String(explicitPassword)
  } else if (base.password) {
    out.password = base.password
  }
  return out
}

/** The subset of a record the SSH transport actually dials. */
export function connectFields(host) {
  const backend = host.backend || 'native'
  const base = {
    host: host.host,
    port: host.port,
    username: host.username,
    password: host.password || '',
    privateKeyPath: host.privateKeyPath || '',
    passphrase: host.passphrase || '',
    useAgent: !!host.useAgent,
    keyboardInteractive: !!host.keyboardInteractive,
    proxy: host.proxy && host.proxy.host ? host.proxy : undefined,
    hostKeyMode: host.hostKeyMode || 'accept-new',
    backend,
    sshBinary: host.sshBinary || '',
    shell: host.shell || '',
  }
  // The openssh backend hands the bare alias to `ssh`, which reads ~/.ssh/config
  // itself — resolving here would only get in its way.
  if (backend !== 'native') return base
  // An alias machine (`useSshConfig`) stores the ALIAS, never the resolved host:
  // ssh2 would otherwise dial "st" instead of the HostName from the config.
  const resolved = resolveMachineSshConfig(host)
  if (resolved === null) return base
  return {
    ...base,
    host: resolved.host || base.host,
    port: resolved.port || base.port,
    username: resolved.username || base.username,
    privateKeyPath: resolved.privateKeyPath || base.privateKeyPath,
    proxy: resolved.proxy && resolved.proxy.host ? resolved.proxy : base.proxy,
    agentSocket: resolved.agentSocket || '',
    identitiesOnly: !!resolved.identitiesOnly,
  }
}

/** Read-modify-write JSON store with an atomic replace (0600: it holds passwords). */
export class HostStore {
  /** @param {string} file - hosts.json path. */
  constructor(file) {
    this.file = file
    this.hosts = []
    this.load()
  }

  load() {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      const list = Array.isArray(parsed) ? parsed : parsed && parsed.hosts
      this.hosts = Array.isArray(list) ? list.map((h) => sanitizeHost(h)).filter((h) => h.host) : []
    } catch {
      this.hosts = []
    }
    return this.hosts
  }

  save() {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp-' + process.pid
    writeFileSync(tmp, JSON.stringify({ schema: 1, hosts: this.hosts }, null, 2), { mode: 0o600 })
    try { chmodSync(tmp, 0o600) } catch { /* best effort */ }
    renameSync(tmp, this.file)
  }

  list() {
    return this.hosts.map((h) => this.publicView(h))
  }

  /** Full record including secrets — server-side only. */
  raw(id) {
    return this.hosts.find((h) => h.id === id) || null
  }

  /** What the browser may see: no password, no passphrase. */
  publicView(host) {
    const { password, passphrase, proxy, ...rest } = host
    return {
      ...rest,
      hasPassword: !!password,
      proxy: proxy && proxy.host ? { ...proxy, password: undefined } : undefined,
    }
  }

  upsert(input) {
    const existing = input && input.id ? this.raw(input.id) : null
    const next = sanitizeHost(input, existing)
    if (!next.host) throw Object.assign(new Error('host is required'), { status: 400 })
    if (existing) {
      this.hosts = this.hosts.map((h) => (h.id === next.id ? next : h))
    } else {
      this.hosts.push(next)
    }
    this.save()
    return next
  }

  remove(id) {
    const before = this.hosts.length
    this.hosts = this.hosts.filter((h) => h.id !== id)
    if (this.hosts.length !== before) this.save()
    return before !== this.hosts.length
  }

  touchConnected(id) {
    const host = this.raw(id)
    if (!host) return
    host.lastConnectedAt = new Date().toISOString()
    this.save()
  }
}
