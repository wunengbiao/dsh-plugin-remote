// ESM face over the POSIX quoting helpers (a .cjs module so the generated
// terminal launchers and this plugin share exactly one quoting implementation).
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { posixViaSh, quotePosix } = require('./posix-shell.cjs')

export { posixViaSh, quotePosix }

/**
 * The stdout text of an exec result.
 *
 * `pool.exec` resolves `{ code, signal, stdout, stderr }`; some pool-like
 * objects (tests, older callers) resolve the text itself. String(result) on the
 * structured shape yields "[object Object]", which silently turned every parsed
 * fact into an empty string.
 *
 * @param {object|string|undefined} result - whatever exec resolved.
 * @returns {string} its stdout.
 */
export function execText(result) {
  if (result !== null && typeof result === 'object') return String(result.stdout ?? '')
  return String(result ?? '')
}
