// dsh-plugin-remote — teach the native terminal to open the REMOTE workspace.
//
// DSH's terminal controller starts a shell from its verified shell list. A
// plugin cannot hand that process an arbitrary command line, but it can add one
// absolute launcher path to the list and claim the default slot. The launcher
// runs our child script, which resolves the Session's mirror marker: a remote
// cwd becomes an interactive ssh session, any other cwd falls back to the
// local login shell. Window sizing, key handling and scrollback stay entirely
// inside DSH's terminal.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const SHELL_OPTION_NAME = 'remote ssh'

/** Absolute path of the generated launcher. */
export function shellLauncherPath (dir) {
  return path.join(String(dir || ''), SHELL_OPTION_NAME)
}

/** POSIX single-quote a path for the generated launcher. */
function shellQuote (value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

/**
 * Body of the launcher. It only has to find a Node interpreter and hand over to
 * the child; keeping JSON and ssh logic in the child makes both testable.
 * ELECTRON_RUN_AS_NODE lets the desktop app binary act as Node; a plain Node
 * execPath ignores the variable.
 */
export function launcherSource ({ nodePath, childPath }) {
  return [
    '#!/bin/sh',
    'if [ -n "$DSH_REMOTE_TERMINAL_NODE" ]; then',
    '  exec "$DSH_REMOTE_TERMINAL_NODE" ' + shellQuote(childPath) + ' "$@"',
    'fi',
    'export ELECTRON_RUN_AS_NODE=1',
    'exec ' + shellQuote(nodePath) + ' ' + shellQuote(childPath) + ' "$@"',
    '',
  ].join('\n')
}

/** Write the launcher; returns its absolute path. */
export function writeLauncher ({ dir, nodePath, childPath }) {
  mkdirSync(dir, { recursive: true })
  const file = shellLauncherPath(dir)
  writeFileSync(file, launcherSource({ nodePath, childPath }))
  chmodSync(file, 0o700)
  return file
}

/**
 * Add the remote launcher to the terminal's shell list and claim the default
 * slot when the user has not configured a shell of their own.
 *
 * @param {object} ctx - plugin context (effect logger are optional).
 * @param {object} controller - resolved terminalController service.
 * @param {{ dir?: string, childPath?: string, nodePath?: string, claimDefault?: boolean }} [spec]
 * @returns {boolean} whether a launcher is installed.
 */
export function installTerminalShell (ctx, controller, spec = {}) {
  const config = controller && controller.config
  if (!config || !Array.isArray(config.shellCandidates)) return false
  if (process.platform === 'win32') return false
  const dir = spec.dir || path.join(process.env.DSH_HOME || '', 'dsh-plugin-remote', 'terminal')
  const childPath = spec.childPath || fileURLToPath(new URL('./remote-terminal-child.cjs', import.meta.url))
  const nodePath = spec.nodePath || process.execPath
  if (!nodePath) return false
  const install = () => {
    let launcher
    try {
      launcher = writeLauncher({ dir, nodePath, childPath })
    } catch (error) {
      warn(ctx, 'cannot write the remote terminal launcher: ' + reason(error))
      return undefined
    }
    let added = false
    if (!config.shellCandidates.includes(launcher)) {
      config.shellCandidates.push(launcher)
      added = true
    }
    const previous = config.shell
    const claimed = previous === undefined && spec.claimDefault !== false
    let ours
    if (claimed) {
      ours = { path: launcher, name: SHELL_OPTION_NAME, args: [] }
      config.shell = ours
    }
    return () => {
      if (added) {
        const at = config.shellCandidates.indexOf(launcher)
        if (at >= 0) config.shellCandidates.splice(at, 1)
      }
      if (ours !== undefined && config.shell === ours) config.shell = undefined
    }
  }
  if (ctx && typeof ctx.effect === 'function') ctx.effect(install, 'dsh-plugin-remote.terminal-shell')
  else install()
  return true
}

function warn (ctx, message) {
  try {
    const logger = ctx && typeof ctx.get === 'function' ? ctx.get('logger') : undefined
    if (logger && typeof logger.warn === 'function') logger.warn('[dsh-plugin-remote] ' + message)
  } catch { /* logging is optional */ }
}

function reason (error) {
  return String((error && error.message) || error)
}
