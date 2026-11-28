'use strict'
const { spawn } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const path = require('node:path')

const META_FILE = '.dsh-remote-meta.json'
const MAX_WALK_UP = 12
function readJson (file) { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined } }
function findMirror (cwd, deps = {}) {
  const exists = deps.exists || ((value) => existsSync(value))
  const read = deps.readJsonFile || readJson
  const maxUp = deps.maxUp || MAX_WALK_UP
  let dir = path.resolve(cwd || '.')
  for (let depth = 0; depth <= maxUp; depth += 1) {
    const file = path.join(dir, META_FILE)
    if (exists(file)) {
      const meta = read(file)
      if (meta && typeof meta === 'object' && typeof meta.host === 'string' && typeof meta.remotePath === 'string') return { dir, meta }
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}
function quotePosix (value) { return "'" + String(value).replace(/'/g, "'\\''") + "'" }
function isWindowsRemotePath (value) { return /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(String(value || '')) }
function remoteCommand (remotePath) {
  const value = String(remotePath || '')
  const cd = value === '' || value === '~' || value === '~/'
    ? 'cd "$HOME"'
    : (isWindowsRemotePath(value) ? '' : 'cd ' + quotePosix(value))
  if (cd === '') return ''
  return cd + ' 2>/dev/null || cd "$HOME"; if [ -n "$SHELL" ]; then exec "$SHELL" -l; else exec /bin/bash -l; fi'
}
function buildSshArgs (meta, cwd) {
  const host = String((meta && meta.host) || '')
  if (host === '') return null
  let remotePath = String((meta && meta.remotePath) || '')
  const mirror = findMirror(cwd || process.cwd(), {})
  if (mirror && remotePath !== '') {
    const relative = path.relative(mirror.dir, path.resolve(cwd || process.cwd()))
    if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      remotePath = remotePath.replace(/[\\/]+$/, '') + '/' + relative.split(path.sep).join('/')
    }
  }
  const args = ['-tt', '-o', 'ServerAliveInterval=30']
  const port = Number(meta.port) || 22
  if (port !== 22) args.push('-p', String(port))
  if (meta.username) args.push('-l', String(meta.username))
  args.push(host)
  const command = remoteCommand(remotePath)
  if (command !== '') args.push(command)
  return args
}
function localShell () { return process.env.SHELL || '/bin/sh' }
function handOver (result) {
  const child = spawn(result.file, result.args, { stdio: 'inherit', env: process.env })
  child.on('error', (error) => {
    process.stderr.write('[dsh-plugin-remote] cannot open terminal: ' + ((error && error.message) || error) + '\n')
    process.exit(127)
  })
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    else process.exit(code == null ? 0 : code)
  })
  return child
}
function main () {
  const mirror = findMirror(process.cwd())
  if (!mirror) return handOver({ file: localShell(), args: ['-l'] })
  const args = buildSshArgs(mirror.meta, process.cwd())
  if (args === null) return handOver({ file: localShell(), args: ['-l'] })
  return handOver({ file: process.env.DSH_REMOTE_SSH || 'ssh', args })
}
module.exports = { findMirror, quotePosix, isWindowsRemotePath, remoteCommand, buildSshArgs, main }
if (require.main === module) main()
