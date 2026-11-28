import test from 'node:test'
import assert from 'node:assert/strict'
import { parseWebStart, parsePid, buildLaunchScript, explainLaunchFailure, DIED_MARKER } from '../lib/runtime-process.js'

const LINE = 'dsh web: http://127.0.0.1:43129/?token=Iy7FKuPSI5qJKJUFDyah4B6i8Ul6_hvspiJhiWufYt8'

test('parseWebStart reads port and token from the startup line', () => {
  const parsed = parseWebStart('noise\n' + LINE + '\n')
  assert.equal(parsed.port, 43129)
  assert.equal(parsed.token, 'Iy7FKuPSI5qJKJUFDyah4B6i8Ul6_hvspiJhiWufYt8')
})

test('parseWebStart takes the LAST line so a reused log cannot win', () => {
  const old = 'dsh web: http://127.0.0.1:1111/?token=old'
  const parsed = parseWebStart(old + '\n' + LINE)
  assert.equal(parsed.port, 43129)
})

test('parseWebStart refuses a line without a token or without a port', () => {
  assert.equal(parseWebStart('dsh web: http://127.0.0.1:80/'), null)
  assert.equal(parseWebStart('dsh web: http://127.0.0.1/?token=x'), null)
  assert.equal(parseWebStart(''), null)
  assert.equal(parseWebStart('nothing here'), null)
})

test('parsePid reads the launcher marker', () => {
  assert.equal(parsePid('x __DSR_PID__=4242 y'), 4242)
  assert.equal(parsePid('none'), 0)
})

test('the launch script is detached, loopback-only and carries the role env', () => {
  const script = buildLaunchScript({
    nodePath: '/opt/node/bin/node',
    binPath: '/home/u/.dsh/profiles/dsh-remote/node_modules/@deepseek-ai/dsh/lib/bin.js',
    profileName: 'dsh-remote',
    profileDir: '/home/u/.dsh/profiles/dsh-remote',
    dshVersion: '0.2.2-rc.5',
    logPath: '/home/u/.dsh/dsh-plugin-remote/logs/web-1.log',
    secretFile: '/home/u/.dsh/dsh-plugin-remote/secret',
    waitSeconds: 30,
  })
  assert.match(script, /setsid/)
  assert.match(script, /nohup/)
  assert.match(script, /--port 0/)
  assert.match(script, /--no-open/)
  assert.match(script, /DSR_ROLE=remote/)
  assert.match(script, /DSR_DSH_VERSION='0\.2\.2-rc\.5'/)
  assert.match(script, /while \[ \$i -lt 30 \]/)
  assert.doesNotMatch(script, /--host/)
})

test('explainLaunchFailure names the known remote causes', () => {
  assert.match(explainLaunchFailure('Error: Failed to load native module pty.node'), /node-pty/)
  assert.match(explainLaunchFailure('--host 0.0.0.0 is intentionally not supported'), /all-interfaces/)
  assert.match(explainLaunchFailure('command not found'), /could not run node/)
  assert.equal(explainLaunchFailure('all good'), '')
})

test('the death marker is stable (the launcher and the parser must agree)', () => {
  assert.equal(DIED_MARKER, '__DSR_DIED__')
})
