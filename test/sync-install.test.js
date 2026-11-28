import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { readEnabledPlugins, ALWAYS_EXCLUDED } from '../lib/sync-set.js'
import { probeRemote, installBundle, remotePaths } from '../lib/runtime-install.js'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'dsr-sync-'))

test('readEnabledPlugins mirrors non-core bundles with their version specs', () => {
  const home = tmp()
  const profile = path.join(home, 'profiles', 'web')
  mkdirSync(profile, { recursive: true })
  writeFileSync(path.join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web',
    dependencies: { 'dsh-plugin-a': '^1.2.3', 'dsh-plugin-b': 'github:x/y#v1', '@deepseek-ai/dsh-base': '0.2.2-rc.5' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-plugin-a', 'dsh-plugin-b'] } },
  }))
  const plugins = readEnabledPlugins({ dshHome: home, profileName: 'web' })
  assert.deepEqual(plugins.map((p) => p.name), ['dsh-plugin-a', 'dsh-plugin-b'])
  assert.equal(plugins[0].spec, '^1.2.3')
})

test('readEnabledPlugins skips our own package and configured exclusions', () => {
  const home = tmp()
  const profile = path.join(home, 'profiles', 'web')
  mkdirSync(profile, { recursive: true })
  writeFileSync(path.join(profile, 'package.json'), JSON.stringify({
    dependencies: { 'dsh-plugin-remote': '0.1.0', 'dsh-plugin-local': '1.0.0', 'dsh-plugin-keep': '2.0.0' },
    dsh: { profile: { bundles: ['dsh-plugin-remote', 'dsh-plugin-local', 'dsh-plugin-keep'] } },
  }))
  const plugins = readEnabledPlugins({ dshHome: home, profileName: 'web', exclude: ['dsh-plugin-local'] })
  assert.deepEqual(plugins.map((p) => p.name), ['dsh-plugin-keep'])
  assert.ok(ALWAYS_EXCLUDED.includes('dsh-plugin-remote'))
})

test('a missing profile is not an error', () => {
  assert.deepEqual(readEnabledPlugins({ dshHome: tmp(), profileName: 'nope' }), [])
})

// ── remote install ─────────────────────────────────────────────────────────
const PROBE_TEXT = [
  'HOME=/home/deploy',
  'NODE=/usr/local/bin/node',
  'NODEVER=v24.9.1',
  'UNAME=Linux',
  'MACH=x86_64',
  'TAR=/usr/bin/tar',
  'PROFILE=no',
  'INSTALLB64=',
].join('\n')

function fakePool({ installCommandOutput = '__DSR_INSTALL_OK__', probeOutput = '' } = {}) {
  const execs = []
  const writes = []
  const pool = {
    execs,
    writes,
    // A probe script prints the HOME/NODE/... table; the install script prints
    // its completion marker. One fake must answer both, so the caller chooses.
    async exec(command) {
      execs.push(command)
      return command.includes('tar -xzf') ? installCommandOutput : (probeOutput || installCommandOutput)
    },
    async sftp() {
      return {
        async fastPut(local, remote) { writes.push({ local, remote }) },
        async writeFile(remote, data) { writes.push({ remote, data }) },
      }
    },
  }
  return pool
}

test('probeRemote parses the login facts and a missing install record', async () => {
  const pool = fakePool({ probeOutput: PROBE_TEXT })
  const rp = remotePaths('/home/deploy', 'dsh-remote')
  const probe = await probeRemote(pool, rp)
  assert.equal(probe.home, '/home/deploy')
  assert.equal(probe.nodePath, '/usr/local/bin/node')
  assert.equal(probe.nodeVersion, '24.9.1')
  assert.equal(probe.os, 'Linux')
  assert.equal(probe.arch, 'x86_64')
  assert.equal(probe.profilePresent, false)
  assert.equal(probe.install, null)
})

test('remotePaths keeps everything under ~/.dsh', () => {
  const rp = remotePaths('/home/deploy/', 'dsh-remote')
  assert.equal(rp.home, '/home/deploy')
  assert.equal(rp.profileDir, '/home/deploy/.dsh/profiles/dsh-remote')
  assert.equal(rp.secretFile, '/home/deploy/.dsh/dsh-plugin-remote/secret')
})

test('installBundle uploads, extracts into the profile and rotates the secret', async () => {
  const pool = fakePool()
  const rp = remotePaths('/home/deploy', 'dsh-remote')
  const bundle = {
    tarPath: '/local/cache/bundle.tar.gz',
    key: 'x',
    manifest: {
      inputsHash: 'abc',
      pluginVersion: '0.1.0',
      dshVersion: '0.2.2-rc.5',
      platform: 'linux-x64',
      sha256: 'deadbeef',
      bundles: ['@deepseek-ai/dsh-base'],
    },
  }
  const { install } = await installBundle({ pool, bundle, rp })
  assert.equal(install.inputsHash, 'abc')
  assert.equal(install.platform, 'linux-x64')
  assert.equal(install.bundleSha256, 'deadbeef')
  const tarPut = pool.writes.find((w) => w.remote && w.remote.includes('/tmp/'))
  assert.ok(tarPut, 'the tarball is uploaded into the scratch dir first')
  const extract = pool.execs.find((c) => c.includes('tar -xzf'))
  assert.ok(extract, 'extraction runs on the remote')
  assert.ok(extract.includes("mv '$HOME") === false)
  assert.ok(extract.includes('/home/deploy/.dsh/profiles/dsh-remote'))
  const secretWrite = pool.writes.find((w) => w.remote.endsWith('/secret'))
  assert.match(secretWrite.data, /^[0-9a-f]{64}$/)
  const installWrite = pool.writes.find((w) => w.remote.endsWith('/install.json'))
  assert.equal(JSON.parse(installWrite.data).dshVersion, '0.2.2-rc.5')
})

test('a failed extraction rejects instead of leaving a half-installed profile', async () => {
  const pool = fakePool({ installCommandOutput: 'tar: unexpected EOF' })
  const rp = remotePaths('/home/deploy', 'dsh-remote')
  await assert.rejects(
    () => installBundle({ pool, bundle: { tarPath: '/x.tar.gz', key: 'x', manifest: { inputsHash: 'a', pluginVersion: 'p', dshVersion: 'd', platform: 'linux-x64', sha256: 's', bundles: [] } }, rp }),
    /extraction failed/,
  )
})
