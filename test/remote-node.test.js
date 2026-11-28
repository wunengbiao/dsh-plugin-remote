// The Node lookup on a remote host: `command -v node` sees the exec PATH only,
// and version managers (nvm / fnm / volta) live in the login shell — a host that
// reports v26 in an interactive shell answered with v12 here and the connect
// claimed Node was too old.
import test from 'node:test'
import assert from 'node:assert/strict'

import { findRemoteNode, probeRemote, compareVersions } from '../lib/runtime-install.js'
import { execText } from '../lib/shell.js'

/** A pool whose answers are scripted per command substring (or predicate). */
function scriptedPool(script) {
  return {
    exec: async (command) => {
      for (const [pattern, answer] of script) {
        const hit = typeof pattern === 'function' ? pattern(command) : command.includes(pattern)
        if (hit) return { code: 0, stdout: answer, stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  }
}

test('compareVersions orders dotted versions', () => {
  assert.ok(compareVersions('26.0.0', '24.9.0') > 0)
  assert.ok(compareVersions('12.22.9', '24.9.0') < 0)
  assert.equal(compareVersions('v24.9.0', '24.9.0'), 0)
})

test('findRemoteNode prefers the newest node, including version-manager copies', async () => {
  const pool = scriptedPool([
    // `--version` first: the path itself contains "nvm/versions/node", so a later
    // glob pattern would otherwise swallow the version probe.
    [(command) => command.includes('--version') && command.includes('v26.0.0/bin/node'), 'v26.0.0\n'],
    [(command) => command.includes('--version') && command.includes('/usr/bin/node'), 'v12.22.9\n'],
    ['command -v node 2>/dev/null', '/usr/bin/node\n'],
    // posixViaSh escapes the inner quotes, so match the wrapper, not the literal.
    ['bash -lc', '/home/orion/.nvm/versions/node/v26.0.0/bin/node\n'],
    ['nvm/versions/node', '/home/orion/.nvm/versions/node/v26.0.0/bin/node\n'],
  ])
  const node = await findRemoteNode(pool, '24.9.0')
  assert.equal(node.version, '26.0.0')
  assert.equal(node.path, '/home/orion/.nvm/versions/node/v26.0.0/bin/node')
})

test('findRemoteNode reports nothing when the host has no node', async () => {
  const node = await findRemoteNode(scriptedPool([]), '24.9.0')
  assert.deepEqual(node, { path: '', version: '' })
})

test('probeRemote replaces a too-old PATH node with the version-manager one', async () => {
  const pool = scriptedPool([
    [(command) => command.includes('--version') && command.includes('v26.0.0/bin/node'), 'v26.0.0\n'],
    [(command) => command.includes('--version') && command.includes('/usr/bin/node'), 'v12.22.9\n'],
    ['printf "HOME=', 'HOME=/home/orion\nTAR=/usr/bin/tar\nNODE=/usr/bin/node\nNODEVER=v12.22.9\nUNAME=Linux\nMACH=x86_64\n'],
    // posixViaSh escapes the inner quotes, so match the wrapper, not the literal.
    ['bash -lc', '/home/orion/.nvm/versions/node/v26.0.0/bin/node\n'],
  ])
  const probe = await probeRemote(pool, { home: '~', profileDir: '/p', installFile: '/i' })
  assert.equal(probe.nodePath, '/home/orion/.nvm/versions/node/v26.0.0/bin/node')
  assert.equal(probe.nodeVersion, '26.0.0')
  assert.equal(probe.hasTar, true)
})

test('execText reads stdout from a structured exec result', () => {
  assert.equal(execText({ code: 0, stdout: 'ok', stderr: '' }), 'ok')
  assert.equal(execText('ok'), 'ok')
  assert.equal(execText(undefined), '')
})
