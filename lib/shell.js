// ESM face over the POSIX quoting helpers (a .cjs module so the generated
// terminal launchers and this plugin share exactly one quoting implementation).
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { posixViaSh, quotePosix } = require('./posix-shell.cjs')

export { posixViaSh, quotePosix }
