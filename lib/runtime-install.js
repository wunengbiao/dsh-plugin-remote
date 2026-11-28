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
 * Compare two dotted versions (`26.0.0` vs `24.9.0`).
 * @returns {number} >0 when left is newer.
 */
export function compareVersions(left, right) {
  const a = String(left || '').replace(/^v/, '').split('.').map((part) => Number(part) || 0)
  const b = String(right || '').replace(/^v/, '').split('.').map((part) => Number(part) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] || 0
    const y = b[i] || 0
    if (x !== y) return x - y
  }
  return 0
}

/**
 * Find the best Node on the remote.
 *
 * `command -v node` only sees the non-interactive PATH of an exec channel, which
 * is exactly where nvm / fnm / volta are NOT: a host whose shell reports v26 can
 * still answer with the distro's /usr/bin/node (v12) here, and the connect then
 * claimed Node was too old. Look through the login shell and the usual version
 * managers as well, then take the newest.
 *
 * @param {object} pool - connected pool with `exec`.
 * @param {string} [minVersion] - preferred minimum, only used to break ties.
 * @returns {Promise<{path: string, version: string}>} best candidate ('' when none).
 */
export async function findRemoteNode(pool, minVersion) {
  const run = async (script) => {
    try { return execText(await pool.exec(posixViaSh(script), { timeoutMs: 20000 })) } catch { return '' }
  }
  const candidates = new Set()
  const collect = (text) => {
    for (const row of String(text || '').split(/\r?\n/)) {
      const trimmed = row.trim()
      if (/\/node$/.test(trimmed) || /^\/.*\/node$/.test(trimmed)) candidates.add(trimmed)
    }
  }
  collect(await run('command -v node 2>/dev/null || true'))
  // Login shell: nvm/fnm/volta are sourced from .bashrc / .profile.
  collect(await run("bash -lc 'command -v node' 2>/dev/null || true"))
  // The version managers' own layouts, when the login shell is not a bash.
  collect(await run([
    'ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null',
    'ls -d "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node 2>/dev/null',
    'ls -d "$HOME"/.volta/bin/node 2>/dev/null',
    'ls -d "$HOME"/n/bin/node 2>/dev/null',
    'ls -d /usr/local/bin/node /opt/homebrew/bin/node /usr/local/node*/bin/node 2>/dev/null',
  ].join('; ')))
  const found = []
  for (const candidate of candidates) {
    const version = String(await run(shq(candidate) + ' --version 2>/dev/null || true')).trim().replace(/^v/, '')
    if (/^\d+\.\d+/.test(version)) found.push({ path: candidate, version })
  }
  if (found.length === 0) return { path: '', version: '' }
  found.sort((left, right) => compareVersions(right.version, left.version))
  const good = minVersion === undefined ? found[0] : (found.find((item) => compareVersions(item.version, minVersion) >= 0) ?? found[0])
  return good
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
  let nodePath = line('NODE')
  let nodeVersion = line('NODEVER').replace(/^v/, '')
  // A version manager keeps node out of the exec PATH; look deeper before
  // reporting the host as too old (see findRemoteNode).
  const needsSearch = !nodePath || compareVersions(nodeVersion, '24.9.0') < 0
  if (needsSearch) {
    const deeper = await findRemoteNode(pool, '24.9.0')
    if (deeper.path !== '' && compareVersions(deeper.version, nodeVersion) > 0) {
      nodePath = deeper.path
      nodeVersion = deeper.version
    }
  }
  return {
    home: line('HOME') || rp.home,
    nodePath,
    nodeVersion,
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
  // A dead link used to park here until the 15-minute ceiling: report progress and
  // abort once the stream stops moving, so the UI can say what happened.
  let moved = Date.now()
  let lastFraction = 0
  let stalled = false
  const stall = setInterval(() => {
    if (stalled || Date.now() - moved < 60000) return
    // A stream that stops moving is a dead link, not a slow one: failing here is
    // better than parking the connect for the full ceiling.
    stalled = true
    try { if (typeof pool.invalidate === 'function') pool.invalidate() } catch { /* already gone */ }
  }, 5000)
  if (typeof stall.unref === 'function') stall.unref()
  try {
    await sftp.fastPut(bundle.tarPath, remoteTar, {
      step: (transferred, _chunk, total) => {
        moved = Date.now()
        const fraction = total > 0 ? transferred / total : 0
        lastFraction = fraction
        onProgress(fraction * 0.5)
      },
    })
  } catch (error) {
    throw Object.assign(new Error('upload failed at ' + Math.round(lastFraction * 100) + '%: ' + ((error && error.message) || error)), { code: 'UPLOAD_FAILED' })
  } finally {
    clearInterval(stall)
  }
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
