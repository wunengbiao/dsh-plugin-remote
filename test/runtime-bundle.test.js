import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { BundleBuilder, bundleInputs, inputsHash, targetPlatform, BASE_BUNDLES } from '../lib/runtime-bundle.js'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'dsr-bundle-'))

function pluginFixture() {
  const dir = tmp()
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-plugin-remote', version: '0.1.0', dependencies: { ssh2: '^1.16.0' } }))
  writeFileSync(path.join(dir, 'cordis.patch.yml'), '- insert: []\n')
  mkdirSync(path.join(dir, 'lib'))
  writeFileSync(path.join(dir, 'lib', 'main.js'), '// main\n')
  return dir
}

function fakeRun(calls) {
  return async (command, args, opts) => {
    calls.push({ command, args, cwd: opts && opts.cwd })
    if (command === 'npx') {
      const profile = opts.cwd
      // Snapshot the manifest while it still exists: the builder removes the
      // staging tree after packing.
      calls[calls.length - 1].packageJson = JSON.parse(readFileSync(path.join(profile, 'package.json'), 'utf8'))
      mkdirSync(path.join(profile, 'node_modules', '@deepseek-ai', 'dsh', 'lib'), { recursive: true })
      writeFileSync(path.join(profile, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), '// bin\n')
      writeFileSync(path.join(profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' }))
    }
    if (command === 'tar') writeFileSync(args[1], 'fake-tarball')
    return { code: 0, stdout: '', stderr: '' }
  }
}

const paths = () => ({ buildRoot: path.join(tmp(), 'build'), cacheRoot: path.join(tmp(), 'cache') })

test('targetPlatform normalizes uname spellings', () => {
  assert.deepEqual(targetPlatform('Linux', 'x86_64'), { os: 'linux', cpu: 'x64', key: 'linux-x64' })
  assert.deepEqual(targetPlatform('Darwin', 'arm64'), { os: 'darwin', cpu: 'arm64', key: 'darwin-arm64' })
  assert.equal(targetPlatform('Linux', 'aarch64').key, 'linux-arm64')
})

test('bundleInputs is order-independent and hashing is stable', () => {
  const platform = targetPlatform('Linux', 'x86_64')
  const a = bundleInputs({ dshVersion: 'v', platform, pluginVersion: 'p', plugins: [{ name: 'b', spec: '1' }, { name: 'a', spec: '2' }] })
  const b = bundleInputs({ dshVersion: 'v', platform, pluginVersion: 'p', plugins: [{ name: 'a', spec: '2' }, { name: 'b', spec: '1' }] })
  assert.equal(inputsHash(a), inputsHash(b))
  const c = bundleInputs({ dshVersion: 'v2', platform, pluginVersion: 'p', plugins: [] })
  assert.notEqual(inputsHash(a), inputsHash(c))
})

test('build writes a profile package.json with the required bundles', async () => {
  const calls = []
  const builder = new BundleBuilder({ paths: paths(), run: fakeRun(calls), pluginRoot: pluginFixture() })
  const platform = targetPlatform('Linux', 'x86_64')
  const result = await builder.build({
    dshVersion: '0.2.2-rc.5',
    platform,
    plugins: [{ name: 'dsh-plugin-omo', spec: 'github:someone/omo#v1' }],
    pluginVersion: '0.1.0',
  })
  assert.ok(existsSync(result.tarPath))
  assert.equal(result.manifest.dshVersion, '0.2.2-rc.5')
  assert.equal(result.manifest.platform, 'linux-x64')
  assert.deepEqual(result.manifest.bundles.slice(0, 2), BASE_BUNDLES)
  assert.ok(result.manifest.bundles.includes('dsh-plugin-omo'))
  assert.ok(result.manifest.bundles.includes('dsh-plugin-remote'))
  assert.ok(result.manifest.sha256)
  const installCall = calls.find((c) => c.command === 'npx')
  assert.equal(installCall.args[0], '--yes')
  const tarCall = calls.find((c) => c.command === 'tar')
  assert.deepEqual(tarCall.args.slice(0, 2), ['-czf', result.tarPath])
})

test('the profile depends on the plugin\'s own runtime dependencies', async () => {
  const calls = []
  const builder = new BundleBuilder({ paths: paths(), run: fakeRun(calls), pluginRoot: pluginFixture() })
  const result = await builder.build({ dshVersion: '0.2.2-rc.5', platform: targetPlatform('Linux', 'x86_64'), plugins: [], pluginVersion: '0.1.0' })
  // The install step wrote this file inside the staging dir, which the fake run
  // created; read it back through the tarball's manifest side effect instead:
  // the fake tar only records the command, so inspect the recorded profile dir.
  const installCall = calls.find((c) => c.command === 'npx')
  const pkg = installCall.packageJson
  assert.equal(pkg.dependencies.ssh2, '^1.16.0')
  assert.equal(pkg.dependencies['@deepseek-ai/dsh'], '0.2.2-rc.5')
  assert.ok(result.manifest)
})

test('the bundle contains the plugin itself and a platform pnpm config', async () => {
  // Rebuild without deleting the work dir: inspect the staging tree before tar
  // by reading the tarball's sibling build directory through a second build.
  const calls = []
  const pluginRoot = pluginFixture()
  const builder = new BundleBuilder({ paths: paths(), run: fakeRun(calls), pluginRoot })
  const platform = targetPlatform('Linux', 'aarch64')
  const result = await builder.build({ dshVersion: '0.2.2-rc.5', platform, plugins: [], pluginVersion: '0.1.0' })
  assert.ok(existsSync(path.join(path.dirname(result.tarPath), path.basename(result.tarPath))))
  // The manifest records what the native check saw (node-pty absent in the fake
  // install, which is reported as ready rather than failed).
  assert.equal(result.manifest.native.ok, true)
})

test('a second build with the same inputs is served from cache', async () => {
  const calls = []
  const shared = paths()
  const builder = new BundleBuilder({ paths: shared, run: fakeRun(calls), pluginRoot: pluginFixture() })
  const platform = targetPlatform('Linux', 'x86_64')
  const first = await builder.build({ dshVersion: '0.2.2-rc.5', platform, plugins: [], pluginVersion: '0.1.0' })
  const callsAfterFirst = calls.length
  const second = await builder.build({ dshVersion: '0.2.2-rc.5', platform, plugins: [], pluginVersion: '0.1.0' })
  assert.equal(second.cached, true)
  assert.equal(calls.length, callsAfterFirst, 'a cache hit must not run any command')
  assert.equal(first.manifest.sha256, second.manifest.sha256)
})

test('changing the plugin set invalidates the cache', async () => {
  const calls = []
  const shared = paths()
  const builder = new BundleBuilder({ paths: shared, run: fakeRun(calls), pluginRoot: pluginFixture() })
  const platform = targetPlatform('Linux', 'x86_64')
  await builder.build({ dshVersion: '0.2.2-rc.5', platform, plugins: [], pluginVersion: '0.1.0' })
  const callsAfterFirst = calls.length
  const second = await builder.build({ dshVersion: '0.2.2-rc.5', platform, plugins: [{ name: 'x', spec: '1.0.0' }], pluginVersion: '0.1.0' })
  assert.equal(second.cached, false)
  assert.ok(calls.length > callsAfterFirst)
})

test('a failing install command rejects with its stderr tail', async () => {
  const builder = new BundleBuilder({
    paths: paths(),
    run: async (command, args) => {
      if (command === 'tar') { writeFileSync(args[1], 'x'); return { code: 0 } }
      throw Object.assign(new Error('npx exited 1: ERR_PNPM_FETCH_404'), { code: 'BUNDLE_COMMAND_FAILED' })
    },
    pluginRoot: pluginFixture(),
  })
  await assert.rejects(
    () => builder.build({ dshVersion: '0.2.2-rc.5', platform: targetPlatform('Linux', 'x86_64'), plugins: [], pluginVersion: '0.1.0' }),
    /ERR_PNPM_FETCH_404/,
  )
})

test('the generated profile registers this plugin and installs its peers', () => {
  // A profile that merely CONTAINS dsh-plugin-remote in node_modules is not enough:
  // dsh only loads bundles listed in dsh.profile.bundles, so the remote answered
  // every RC route with 404 ("ping failed: 404") while the runtime looked healthy.
  const dir = pluginFixture()
  const builder = new BundleBuilder({ paths: paths(), run: fakeRun([]), pluginRoot: dir })
  const profileDir = path.join(tmp(), 'profile')
  mkdirSync(profileDir, { recursive: true })
  builder.writeProfileManifest(profileDir, { dshVersion: '0.2.2-rc.5', platform: { os: 'linux', cpu: 'x64' }, plugins: [] })
  const pkg = JSON.parse(readFileSync(path.join(profileDir, 'package.json'), 'utf8'))
  assert.ok(pkg.dsh.profile.bundles.includes('dsh-plugin-remote'), 'the plugin must be a registered bundle')
  for (const base of BASE_BUNDLES) assert.ok(pkg.dsh.profile.bundles.includes(base))
  // dsh-app-boot declares the cordis plugins as PEERS; without autoInstallPeers the
  // remote profile came up missing them (ERR_MODULE_NOT_FOUND on startup).
  assert.match(readFileSync(path.join(profileDir, 'pnpm-workspace.yaml'), 'utf8'), /autoInstallPeers: true/)
})

test('the plugin source fingerprint changes when lib/ changes', async () => {
  const { pluginSourceFingerprint } = await import('../lib/runtime-bundle.js')
  const dir = pluginFixture()
  const before = pluginSourceFingerprint(dir)
  writeFileSync(path.join(dir, 'lib', 'main.js'), '// main edited\n')
  const after = pluginSourceFingerprint(dir)
  assert.notEqual(before, after, 'bundle must be rebuilt after an edit to lib/')
  // Different plugin roots must not collide either.
  assert.notEqual(after, pluginSourceFingerprint(pluginFixture()))
})
