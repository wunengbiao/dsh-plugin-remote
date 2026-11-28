// The remote terminal launcher: shell-list contribution, mirror resolution and
// the ssh argv the child hands to the pty.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { installTerminalShell, launcherSource, shellLauncherPath, writeLauncher } from '../lib/terminal-shell.js'

const require_ = createRequire(import.meta.url)
const child = require_('../lib/remote-terminal-child.cjs')

function tempMirror (meta) {
  const root = mkdtempSync(path.join(tmpdir(), 'dpr-terminal-'))
  const dir = path.join(root, 'host-22', 'project')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, '.dsh-remote-meta.json'), JSON.stringify(meta))
  return { root, dir }
}

test('findMirror walks up to the mirror marker and ignores unrelated JSON', () => {
  const { root, dir } = tempMirror({ host: 'example.test', port: 22, remotePath: '/srv/app' })
  try {
    const nested = path.join(dir, 'src', 'deep')
    mkdirSync(nested, { recursive: true })
    const found = child.findMirror(nested)
    assert.equal(found.dir, dir)
    assert.equal(found.meta.host, 'example.test')
    assert.equal(child.findMirror(root), null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('buildSshArgs targets the mirror host and cd-s into its remote path', () => {
  const { root, dir } = tempMirror({ host: 'example.test', port: 2222, username: 'orion', remotePath: "/srv/it's here" })
  try {
    const nested = path.join(dir, 'src')
    mkdirSync(nested, { recursive: true })
    const args = child.buildSshArgs({ host: 'example.test', port: 2222, username: 'orion', remotePath: "/srv/it's here" }, nested)
    assert.ok(args.includes('-tt'))
    assert.deepEqual(args.slice(args.indexOf('-p'), args.indexOf('-p') + 2), ['-p', '2222'])
    assert.deepEqual(args.slice(args.indexOf('-l'), args.indexOf('-l') + 2), ['-l', 'orion'])
    assert.equal(args[args.length - 1].includes("/srv/it'\\''s here/src"), true)
    assert.equal(child.isWindowsRemotePath('C:\\work'), true)
    assert.equal(child.remoteCommand('C:\\work'), '')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('remoteCommand quotes a POSIX path and falls back to HOME', () => {
  const command = child.remoteCommand("/srv/it's here")
  assert.match(command, /cd '\/srv\/it'\\''s here'/)
  assert.match(command, /cd "\$HOME"/)
  assert.match(command, /exec "/)
})

test('launcherSource uses Electron-as-Node and the absolute child path', () => {
  const source = launcherSource({ nodePath: '/Applications/DSH.app/Contents/MacOS/DSH', childPath: '/tmp/child.cjs' })
  assert.match(source, /^#!\/bin\/sh/)
  assert.match(source, /ELECTRON_RUN_AS_NODE=1/)
  assert.match(source, /\/tmp\/child\.cjs/)
})

test('installTerminalShell claims the default shell and can undo it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dpr-launcher-'))
  const cleanups = []
  const ctx = { effect: (fn) => { const undo = fn(); if (typeof undo === 'function') cleanups.push(undo); return undo } }
  const config = { shellCandidates: [] }
  try {
    assert.equal(installTerminalShell(ctx, { config }, { dir, nodePath: process.execPath, childPath: '/tmp/child.cjs' }), true)
    const launcher = shellLauncherPath(dir)
    assert.equal(config.shell.path, launcher)
    assert.equal(config.shell.name, 'remote ssh')
    assert.deepEqual(config.shell.args, [])
    assert.ok(config.shellCandidates.includes(launcher))
    assert.ok(existsSync(launcher))
    assert.match(readFileSync(launcher, 'utf8'), /ELECTRON_RUN_AS_NODE=1/)
    for (const undo of cleanups) undo()
    assert.equal(config.shell, undefined)
    assert.deepEqual(config.shellCandidates, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('installTerminalShell never overrides a user-configured shell', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dpr-launcher-'))
  const cleanups = []
  const ctx = { effect: (fn) => { const undo = fn(); if (typeof undo === 'function') cleanups.push(undo); return undo } }
  const configured = { path: '/bin/zsh', name: 'zsh', args: ['-i'] }
  const config = { shell: configured, shellCandidates: [] }
  try {
    assert.equal(installTerminalShell(ctx, { config }, { dir, nodePath: process.execPath, childPath: '/tmp/child.cjs' }), true)
    assert.equal(config.shell, configured)
    assert.ok(config.shellCandidates.includes(shellLauncherPath(dir)))
    for (const undo of cleanups) undo()
    assert.equal(config.shell, configured)
    assert.deepEqual(config.shellCandidates, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
