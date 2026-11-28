import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSsOutput, parseLsofOutput, parseNetstatOutput, parsePortsOutput, dedupePorts, probeCommand, splitAddress } from '../lib/ports.js'

const SS = [
  'State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
  'LISTEN 0      4096   127.0.0.1:8080    0.0.0.0:*      users:(("node",pid=1234,fd=20))',
  'LISTEN 0      128    [::]:22           [::]:*         users:(("sshd",pid=1,fd=3))',
  'LISTEN 0      4096   0.0.0.0:5432       0.0.0.0:*      users:(("postgres",pid=88,fd=7))',
].join('\n')

const LSOF = [
  'COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
  'node    4242 me    20u  IPv4 0x1234                0t0  TCP 127.0.0.1:3000 (LISTEN)',
  'postgres 88 me    7u  IPv6 0x9999                0t0  TCP *:5432 (LISTEN)',
].join('\n')

const NETSTAT = [
  'tcp        0      0 127.0.0.1:9000          0.0.0.0:*               LISTEN      555/java',
  'tcp6       0      0 :::443                  :::*                    LISTEN      1/nginx',
].join('\n')

test('splitAddress handles IPv4, wildcard and bracketed IPv6', () => {
  assert.deepEqual(splitAddress('127.0.0.1:8080'), { host: '127.0.0.1', port: 8080 })
  assert.deepEqual(splitAddress('*:80'), { host: '*', port: 80 })
  assert.deepEqual(splitAddress('[::]:22'), { host: '::', port: 22 })
  assert.equal(splitAddress('nonsense'), null)
  assert.equal(splitAddress('host:0'), null)
})

test('ss output yields port, process and pid', () => {
  const rows = parseSsOutput(SS)
  assert.equal(rows.length, 3)
  const web = rows.find((r) => r.port === 8080)
  assert.equal(web.process, 'node')
  assert.equal(web.pid, 1234)
  assert.equal(rows.find((r) => r.port === 22).host, '::')
})

test('lsof output yields port and owner', () => {
  const rows = parseLsofOutput(LSOF)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].port, 3000)
  assert.equal(rows[0].process, 'node')
  assert.equal(rows[0].pid, 4242)
})

test('netstat output works in the Linux spelling', () => {
  const rows = parseNetstatOutput(NETSTAT)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].port, 9000)
  assert.equal(rows[0].pid, 555)
})

test('parsePortsOutput detects the dialect it was given', () => {
  assert.equal(parsePortsOutput(SS, 'linux').length, 3)
  assert.equal(parsePortsOutput(LSOF, 'darwin').length, 2)
  assert.equal(parsePortsOutput(NETSTAT, 'linux').length, 2)
  assert.deepEqual(parsePortsOutput('', 'linux'), [])
})

test('dedupePorts keeps the row that knows the owner, sorted by port', () => {
  const rows = dedupePorts([
    { port: 8080, host: '127.0.0.1', process: '', pid: 0 },
    { port: 8080, host: '127.0.0.1', process: 'node', pid: 42 },
    { port: 22, host: '*', process: 'sshd', pid: 1 },
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].port, 22)
  assert.equal(rows[1].pid, 42)
})

test('the probe command matches the platform', () => {
  assert.match(probeCommand('Linux'), /ss -ltnp/)
  assert.match(probeCommand('Darwin'), /lsof/)
  assert.match(probeCommand('FreeBSD'), /netstat/)
})
