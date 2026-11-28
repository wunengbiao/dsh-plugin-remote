// dsh-plugin-remote — put a built profile tree on a remote host.
//
// Rules that make this safe to run repeatedly:
//   · the tarball is uploaded to a scratch directory first, so a dropped
//     connection never leaves a half-written profile in place;
//   · the live profile is moved aside only after the new tree passed a shape
//     check, and the previous one is kept for rollback;
//   · every write the plugin makes lands under ~/.dsh (the harness home the
//     remote already owns) — nothing is installed into PATH, no rc file is
//     touched, and no package manager runs remotely.
import { posixViaSh, quotePosix as shq, execText } from './shell.js'

/** Every remote path this plugin owns, derived from the SSH login home. */
export function remotePaths(home, profileName) {
  const h = String(home || '').replace(/\/+$/, '')
  const dsh = h + '/.dsh'
  const root = dsh + '/dsh-plugin-remote'
  return {
    home: h,
    dshHome: dsh,
    pluginDir: root,
    profileDir: dsh + '/profiles/' + profileName,
    profilesDir: dsh + '/profiles',
    tmpDir: root + '/tmp',
    logDir: root + '/logs',
    installFile: root + '/install.json',
    secretFile: root + '/secret',
    instanceFile: root + '/instance.json',
    nodeRuntimesDir: dsh + '/runtimes/node',
  }
}

/** Run one POSIX script through `sh`, independent of the login shell. */
function sh(exec, script, opts) {
  return exec(posixViaSh(script), opts)
}

/**
 * Read the remote login home and the facts the install decision needs.
 *
 * @param {object} pool - an SshPool-like object with `exec`.
 * @param {object} rp - remote paths from {@link remotePaths}.
 * @returns {Promise<object>} probe facts.
 */
export async function probeRemote(pool, rp) {
  const out = await sh(pool.exec.bind(pool), [
    'printf "HOME=%s\\n" "$HOME"',
    'printf "NODE=%s\\n" "$(command -v node 2>/dev/null || true)"',
    'printf "NODEVER=%s\\n" "$(node --version 2>/dev/null || true)"',
    'printf "UNAME=%s\\n" "$(uname -s 2>/dev/null || true)"',
    'printf "MACH=%s\\n" "$(uname -m 2>/dev/null || true)"',
    'printf "TAR=%s\\n" "$(command -v tar 2>/dev/null || true)"',
    'printf "PROFILE=%s\\n" "$(test -f ' + shq(rp.profileDir + '/node_modules/@deepseek-ai/dsh/lib/bin.js') + ' && echo yes || echo no)"',
    // base64 on purpose: install.json is pretty-printed (multi-line), and a
    // line-oriented probe would only capture its first "{".
    'printf "INSTALLB64=%s\\n" "$(base64 ' + shq(rp.installFile) + ' 2>/dev/null | tr -d "\\n")"',
  ].join('; '))
  const text = execText(out)
  const line = (key) => {
    const m = new RegExp('^' + key + '=(.*)$', 'm').exec(text)
    return m ? m[1].trim() : ''
  }
  const installRaw = line('INSTALLB64')
  let install = null
  if (installRaw && installRaw !== '-') {
    try { install = JSON.parse(Buffer.from(installRaw, 'base64').toString('utf8')) } catch { install = null }
  }
  return {
    home: line('HOME') || rp.home,
    nodePath: line('NODE'),
    nodeVersion: line('NODEVER').replace(/^v/, ''),
    os: line('UNAME'),
    arch: line('MACH'),
    hasTar: !!line('TAR'),
    profilePresent: line('PROFILE') === 'yes',
    install,
  }
}

/**
 * Upload and activate one bundle.
 *
 * @param {object} spec
 * @param {object} spec.pool - connected pool (exec + sftp).
 * @param {object} spec.bundle - result of BundleBuilder.build().
 * @param {object} spec.rp - remote paths.
 * @param {Function} [spec.onProgress] - (fraction 0..1).
 * @param {Function} [spec.log]
 * @returns {Promise<{install: object}>}
 */
export async function installBundle({ pool, bundle, rp, onProgress = () => {}, log = () => {}, now = () => Date.now() }) {
  const sftp = await pool.sftp()
  const tag = String(now())
  const remoteTar = rp.tmpDir + '/bundle-' + tag + '.tar.gz'
  const staging = rp.tmpDir + '/new-' + tag
  const oldDir = rp.tmpDir + '/old-' + tag
  log('install: uploading ' + bundle.key)
  await sh(pool.exec.bind(pool), 'mkdir -p ' + shq(rp.tmpDir) + ' ' + shq(rp.profilesDir) + ' ' + shq(rp.logDir))
  await sftp.fastPut(bundle.tarPath, remoteTar)
  onProgress(0.5)
  log('install: extracting')
  const script = [
    'set -e',
    'rm -rf ' + shq(staging),
    'mkdir -p ' + shq(staging),
    'tar -xzf ' + shq(remoteTar) + ' -C ' + shq(staging),
    'test -f ' + shq(staging + '/node_modules/@deepseek-ai/dsh/lib/bin.js'),
    'test -f ' + shq(staging + '/MANIFEST.json'),
    'if [ -d ' + shq(rp.profileDir) + ' ]; then mv ' + shq(rp.profileDir) + ' ' + shq(oldDir) + ' || true; fi',
    'mv ' + shq(staging) + ' ' + shq(rp.profileDir),
    'rm -f ' + shq(remoteTar),
    'echo __DSR_INSTALL_OK__',
  ].join('; ')
  const out = await sh(pool.exec.bind(pool), script, { timeoutMs: 180000 })
  const installText = execText(out)
  if (!installText.includes('__DSR_INSTALL_OK__')) {
    throw Object.assign(new Error('remote extraction failed: ' + installText.slice(-400)), { code: 'INSTALL_EXTRACT_FAILED' })
  }
  onProgress(0.85)
  // Rollback copies are pruned to the newest one, so a bad install has exactly
  // one known-good predecessor and the scratch dir does not grow forever.
  await sh(pool.exec.bind(pool), 'ls -1dt ' + shq(rp.tmpDir) + '/old-* 2>/dev/null | tail -n +2 | xargs -r rm -rf; true').catch(() => {})
  const install = {
    schema: 1,
    inputsHash: bundle.manifest.inputsHash,
    pluginVersion: bundle.manifest.pluginVersion,
    dshVersion: bundle.manifest.dshVersion,
    platform: bundle.manifest.platform,
    profileName: rp.profileDir.split('/').pop(),
    bundleSha256: bundle.manifest.sha256,
    bundles: bundle.manifest.bundles,
    installedAt: new Date().toISOString(),
  }
  await sftp.writeFile(rp.installFile, JSON.stringify(install, null, 2))
  // Secrets live next to the install record, mode 0600, and are rotated on
  // every install so a leaked old secret cannot reach the new runtime.
  const secret = (await import('node:crypto')).randomBytes(32).toString('hex')
  await sftp.writeFile(rp.secretFile, secret)
  await sh(pool.exec.bind(pool), 'chmod 600 ' + shq(rp.secretFile) + ' ' + shq(rp.installFile) + ' 2>/dev/null || true')
  onProgress(1)
  log('install: done')
  return { install, secret }
}

/** Read the installed dsh version from the profile tree (post-install check). */
export async function verifyInstalledDsh(pool, rp) {
  try {
    const sftp = await pool.sftp()
    const raw = await sftp.readFile(rp.profileDir + '/node_modules/@deepseek-ai/dsh/package.json')
    const pkg = JSON.parse(String(raw))
    return String(pkg.version || '')
  } catch {
    return ''
  }
}

/** Remove the remote profile + plugin state (opt-in, never implicit). */
export async function uninstallRuntime(pool, rp) {
  await sh(pool.exec.bind(pool), 'rm -rf ' + shq(rp.profileDir) + ' ' + shq(rp.pluginDir))
}
