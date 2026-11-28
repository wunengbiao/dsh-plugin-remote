// dsh-plugin-remote — recently used remote directories per host.
//
// The picker offers a few one-click paths so adding a second project on the
// same machine does not start from a blank input. State lives next to the
// host registry (0600 is unnecessary: paths are not secrets, but the file is
// still written atomically so a crash cannot leave half a JSON document).
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const LIMIT = 8

/** Read-modify-write store for `{ schema: 1, hosts: { <hostId>: string[] } }`. */
export class RecentStore {
  /** @param {string} file - absolute path of recent.json. */
  constructor (file) {
    this.file = file
    this.data = { schema: 1, hosts: {} }
    this.load()
  }

  load () {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      const hosts = parsed && typeof parsed === 'object' && parsed.hosts && typeof parsed.hosts === 'object' ? parsed.hosts : {}
      /** @type {Record<string, string[]>} */
      const clean = {}
      for (const [key, value] of Object.entries(hosts)) {
        if (!Array.isArray(value)) continue
        clean[String(key)] = value.filter((item) => typeof item === 'string' && item !== '').slice(0, LIMIT)
      }
      this.data = { schema: 1, hosts: clean }
    } catch {
      this.data = { schema: 1, hosts: {} }
    }
    return this.data
  }

  save () {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp-' + process.pid
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 })
    try { chmodSync(tmp, 0o600) } catch { /* best effort */ }
    renameSync(tmp, this.file)
  }

  /** @param {string} hostId - owning host. @returns {string[]} most recent first. */
  list (hostId) {
    const key = String(hostId || '')
    if (key === '') return []
    const value = this.data.hosts[key]
    return Array.isArray(value) ? value.slice() : []
  }

  /**
   * Remember one directory for a host (deduped, most recent first).
   *
   * @param {string} hostId - owning host.
   * @param {string} dir - absolute remote path.
   * @returns {string[]} the new list.
   */
  remember (hostId, dir) {
    const key = String(hostId || '')
    const value = String(dir || '').trim().replace(/\/+$/, '') || '/'
    if (key === '') return []
    const previous = this.list(key).filter((item) => item !== value)
    const next = [value, ...previous].slice(0, LIMIT)
    this.data.hosts[key] = next
    this.save()
    return next
  }

  /** Drop a host's history when the host itself is deleted. */
  forget (hostId) {
    const key = String(hostId || '')
    if (key === '' || !(key in this.data.hosts)) return false
    delete this.data.hosts[key]
    this.save()
    return true
  }
}
