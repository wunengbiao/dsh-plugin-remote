// dsh-plugin-remote — build the remote runtime bundle on THIS machine.
//
// The remote never runs a package manager and never needs the network: it
// receives a finished profile tree (dsh + profile bundles + plugins) as one
// tarball. Everything platform-specific is decided here, because the target
// platform is known from the SSH probe before the build starts.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** DSH version this plugin was built and tested against. */
export const DEFAULT_DSH_VERSION = '0.2.2-rc.5'

/** Default profile name on the remote. */
export const DEFAULT_PROFILE_NAME = 'dsh-remote'

/** Bundles every remote profile must carry to serve a web UI. */
export const BASE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

/** Map an SSH probe ({os, arch}) onto a pnpm supportedArchitectures target. */
export function targetPlatform(os, arch) {
  const o = String(os || '').toLowerCase()
  const a = String(arch || '').toLowerCase()
  const cpu = ['x86_64', 'amd64', 'x64'].includes(a) ? 'x64'
    : ['aarch64', 'arm64'].includes(a) ? 'arm64'
      : a || 'x64'
  const reported = o.startsWith('darwin') || o.startsWith('mac') || o === 'darwin' ? 'darwin'
    : o.startsWith('linux') ? 'linux'
      : o.startsWith('win') ? 'win32' : o
  return { os: reported, cpu, key: reported + '-' + cpu }
}

/** Canonical description of what a bundle must contain (its cache identity). */
/** Bumped whenever the generated profile changes shape (peers, layout, files). */
export const BUNDLE_FORMAT = 3


/**
 * Fingerprint of this plugin's own files.
 *
 * The bundle COPIES `lib/` and `package.json` into the remote profile, so an edit
 * here must invalidate the cached tarball — without it the remote kept running the
 * code from the first build (a new route answered 404 through the tunnel).
 *
 * @param {string} root - the plugin package root.
 * @returns {string} a short, stable hash.
 */
export function pluginSourceFingerprint(root) {
  const hash = createHash('sha256')
  const walk = (dir, prefix) => {
    let names = []
    try { names = readdirSync(dir).sort() } catch { return }
    for (const name of names) {
      const file = path.join(dir, name)
      const rel = prefix + '/' + name
      let stat
      try { stat = statSync(file) } catch { continue }
      if (stat.isDirectory()) { walk(file, rel); continue }
      hash.update(rel + ':' + stat.size + ':' + Math.floor(stat.mtimeMs) + ';')
    }
  }
  walk(path.join(root, 'lib'), 'lib')
  try {
    const pkg = statSync(path.join(root, 'package.json'))
    hash.update('package.json:' + pkg.size + ':' + Math.floor(pkg.mtimeMs) + ';')
  } catch { /* no package.json */ }
  return hash.digest('hex').slice(0, 16)
}

export function bundleInputs({ dshVersion, platform, plugins, pluginVersion, pluginSource = '' }) {
  const norm = (plugins || [])
    .map((p) => ({ name: String(p.name), spec: String(p.spec ?? '') }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { schema: 1, format: BUNDLE_FORMAT, dshVersion, platform: platform.key, pluginVersion, pluginSource, plugins: norm }
}

/** Stable hash of {@link bundleInputs}. */
export function inputsHash(inputs) {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
}

/** Default command runner: no shell, collected output, rejects with stderr tail. */
export function defaultRun(command, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: { ...process.env, ...(opts.env || {}) }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const cap = 64 * 1024
    child.stdout.on('data', (d) => { out = (out + d).slice(-cap) })
    child.stderr.on('data', (d) => { err = (err + d).slice(-cap) })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) return resolve({ code, stdout: out, stderr: err })
      reject(Object.assign(new Error(command + ' exited ' + code + ': ' + (err || out).split('\n').slice(-6).join(' ')), { code: 'BUNDLE_COMMAND_FAILED', stdout: out, stderr: err }))
    })
  })
}

/** sha256 of a file, streamed. */
export async function fileSha256(file) {
  const { createReadStream } = await import('node:fs')
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file).on('data', (c) => hash.update(c)).on('error', reject).on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * Best-effort check that a platform-specific native module landed in the tree.
 *
 * A mismatch here is the difference between "the bundle is 200MB of the wrong
 * prebuild" and a working remote, so the build reports it instead of silently
 * shipping.
 *
 * @returns {{ok: boolean, detail: string}}
 */
export function verifyNativeLayout(profileDir, platform) {
  const pty = path.join(profileDir, 'node_modules', 'node-pty')
  if (!existsSync(pty)) return { ok: true, detail: 'node-pty absent' }
  const dirs = [
    path.join(pty, 'prebuilds', platform.key),
    path.join(pty, 'build', 'Release', 'pty.node'),
    path.join(pty, 'build', 'Debug', 'pty.node'),
  ]
  const hit = dirs.find((p) => existsSync(p))
  return { ok: !!hit, detail: hit ? 'node-pty ready' : 'no node-pty binary for ' + platform.key }
}

/** Count files and bytes under one tree (reported in the manifest). */
function treeStats(dir) {
  let files = 0
  let bytes = 0
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) { files += 1; bytes += statSync(full).size }
    }
  }
  walk(dir)
  return { files, bytes }
}

/**
 * Build (or reuse) the remote runtime tarball for one target platform.
 */
export class BundleBuilder {
  /**
   * @param {object} opts
   * @param {{buildRoot: string, cacheRoot: string}} opts.paths
   * @param {Function} [opts.run] - command runner (injectable for tests).
   * @param {Function} [opts.log] - progress sink.
   * @param {string} [opts.pluginRoot] - this package's root (copied into the profile).
   */
  constructor({ paths, run = defaultRun, log = () => {}, pluginRoot }) {
    this.paths = paths
    this.run = run
    this.log = log
    this.pluginRoot = pluginRoot
  }

  artifactPaths(key) {
    return {
      workDir: path.join(this.paths.buildRoot, key),
      tarPath: path.join(this.paths.cacheRoot, key + '.tar.gz'),
      manifestPath: path.join(this.paths.cacheRoot, key + '.json'),
    }
  }

  /** Reuse a cached tarball when its manifest names exactly these inputs. */
  cachedResult(inputs) {
    const key = inputs.dshVersion + '-' + inputs.platform
    const a = this.artifactPaths(key)
    try {
      const manifest = JSON.parse(readFileSync(a.manifestPath, 'utf8'))
      if (manifest.inputsHash !== inputsHash(inputs) || !existsSync(a.tarPath)) return null
      return { ...a, key, manifest, cached: true }
    } catch {
      return null
    }
  }

  /**
   * The plugin's own runtime dependencies (ssh2, schemastery, …).
   *
   * The plugin is COPIED into node_modules rather than installed from a
   * registry, so its dependencies are not part of the install graph unless they
   * are added explicitly. Without this the remote loads the profile, fails to
   * import the plugin on "Cannot find package 'ssh2'", and the whole feature is
   * silently absent — exactly the failure this method prevents.
   */
  pluginDependencies() {
    try {
      const pkg = JSON.parse(readFileSync(path.join(this.pluginRoot, 'package.json'), 'utf8'))
      return { ...(pkg.dependencies || {}) }
    } catch {
      return {}
    }
  }

  /** Write the profile package.json + pnpm workspace settings for one target. */
  writeProfileManifest(profileDir, { dshVersion, platform, plugins }) {
    const deps = { '@deepseek-ai/dsh': dshVersion, ...this.pluginDependencies() }
    for (const p of plugins || []) deps[p.name] = p.spec || 'latest'
    const pkg = {
      name: 'dsh-profile-' + DEFAULT_PROFILE_NAME,
      private: true,
      dependencies: deps,
      dsh: {
        profile: {
          // This plugin ships in every bundle (it is copied into node_modules
          // below), so its bundle must be registered — otherwise the remote DSH
          // never loads it and every RC route (ping/whoami/sessions) answers 404.
          bundles: [...BASE_BUNDLES, ...(plugins || []).map((p) => p.name), 'dsh-plugin-remote'],
        },
      },
    }
    writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify(pkg, null, 2))
    const arch = ['os:\n    - ' + platform.os, 'cpu:\n    - ' + platform.cpu]
    if (platform.os === 'linux') arch.push('libc:\n    - glibc')
    writeFileSync(
      path.join(profileDir, 'pnpm-workspace.yaml'),
      ['packages:', '  - .', 'nodeLinker: hoisted', 'autoInstallPeers: true', 'supportedArchitectures:', ...arch.map((l) => '  ' + l)].join('\n') + '\n',
    )
    writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '[]\n')
  }

  /**
   * Build the tarball.
   *
   * @param {object} spec
   * @param {string} spec.dshVersion
   * @param {{os: string, cpu: string, key: string}} spec.platform
   * @param {Array<{name: string, spec: string}>} spec.plugins - enabled plugin set.
   * @param {string} spec.pluginVersion
   * @param {boolean} [spec.force]
   */
  async build({ dshVersion, platform, plugins, pluginVersion, pluginSource = '', force = false }) {
    const inputs = bundleInputs({ dshVersion, platform, plugins, pluginVersion, pluginSource })
    if (!force) {
      const hit = this.cachedResult(inputs)
      if (hit) { this.log('bundle: cache hit ' + hit.key); return hit }
    }
    mkdirSync(this.paths.buildRoot, { recursive: true })
    mkdirSync(this.paths.cacheRoot, { recursive: true })
    const key = inputs.dshVersion + '-' + inputs.platform
    const a = this.artifactPaths(key)
    rmSync(a.workDir, { recursive: true, force: true })
    const profileDir = path.join(a.workDir, 'profile')
    mkdirSync(profileDir, { recursive: true })
    this.writeProfileManifest(profileDir, { dshVersion, platform, plugins })
    this.log('bundle: installing ' + key + ' (this needs network once)')
    await this.run('npx', ['--yes', 'pnpm@10', 'install', '--prod', '--ignore-scripts=false', '--reporter=append-only'], { cwd: profileDir })
    // The plugin itself is COPIED, never installed from a registry: the remote
    // must run exactly the code this machine runs.
    const dest = path.join(profileDir, 'node_modules', 'dsh-plugin-remote')
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(dest, { recursive: true })
    for (const name of ['package.json', 'cordis.patch.yml']) {
      cpSync(path.join(this.pluginRoot, name), path.join(dest, name))
    }
    cpSync(path.join(this.pluginRoot, 'lib'), path.join(dest, 'lib'), { recursive: true })
    const native = verifyNativeLayout(profileDir, platform)
    const stats = treeStats(profileDir)
    const manifest = {
      schema: 1,
      key,
      inputsHash: inputsHash(inputs),
      dshVersion,
      platform: platform.key,
      pluginVersion,
      bundles: [...BASE_BUNDLES, ...(plugins || []).map((p) => p.name), 'dsh-plugin-remote'],
      native,
      files: stats.files,
      bytes: stats.bytes,
      createdAt: new Date().toISOString(),
    }
    writeFileSync(path.join(profileDir, 'MANIFEST.json'), JSON.stringify(manifest, null, 2))
    await this.run('tar', ['-czf', a.tarPath, '-C', profileDir, '.'])
    manifest.sha256 = await fileSha256(a.tarPath)
    manifest.tarBytes = statSync(a.tarPath).size
    writeFileSync(a.manifestPath, JSON.stringify(manifest, null, 2))
    rmSync(a.workDir, { recursive: true, force: true })
    this.log('bundle: built ' + key + ' (' + Math.round(manifest.tarBytes / 1048576) + 'MB)')
    return { ...a, key, manifest, cached: false }
  }
}
