// dsh-plugin-remote — the remote DSH process lifecycle.
//
// The access token of a remote `dsh web` exists only on its startup line, so the
// only reliable way to learn (port, token) is to redirect the child's stdout to
// a log file and read that file back. `--port 0` additionally means the port is
// unknown until the same line appears.
import { execText, posixViaSh, quotePosix as shq } from './shell.js'

/** Marker the launcher echoes when the child exits before printing its URL. */
export const DIED_MARKER = '__DSR_DIED__'
/** Separator between the parsed startup line and the raw log tail. */
export const TAIL_MARKER = '__DSR_TAIL__'
/** Marker carrying the remote PID. */
export const PID_MARKER = '__DSR_PID__='

/**
 * Parse the `dsh web:` startup line out of a log.
 *
 * The last match wins: a reused log file may still hold an earlier run's line.
 *
 * @param {string} text
 * @returns {{url: string, port: number, token: string}|null}
 */
export function parseWebStart(text) {
  if (typeof text !== 'string' || text === '') return null
  const matches = [...text.matchAll(/dsh web:\s*(http:\/\/[^\s]+)/g)]
  if (matches.length === 0) return null
  let parsed
  try { parsed = new URL(matches[matches.length - 1][1]) } catch { return null }
  const port = Number(parsed.port)
  const token = parsed.searchParams.get('token') || ''
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  if (!token) return null
  return { url: matches[matches.length - 1][1], port, token }
}

/** Extract the remote PID from launcher output (0 when absent). */
export function parsePid(output) {
  const m = /__DSR_PID__=(\d+)/.exec(String(output || ''))
  return m ? Number(m[1]) : 0
}

/** Readable reason for a launch that produced no URL. */
export function explainLaunchFailure(output) {
  const text = String(output || '')
  if (/pty\.node|Failed to load native module/i.test(text)) {
    return 'The remote could not load node-pty\'s native module, so its dsh web surface cannot start.'
      + ' Rebuild the runtime bundle for that host\'s platform (Settings → Remote hosts → Rebuild).'
  }
  if (/is intentionally not supported|--host 0\.0\.0\.0/i.test(text)) {
    return 'The remote dsh refused an all-interfaces bind. dsh-plugin-remote never passes --host; check that the profile patch does not add one.'
  }
  if (/command not found|No such file or directory/i.test(text)) {
    return 'The remote could not run node or the profile entry point. Re-install the runtime for this host.'
  }
  if (/EADDRINUSE/i.test(text)) return 'The remote could not bind a port. Retry; if it persists, free a port on that host.'
  return ''
}

/**
 * Build the detached launch script.
 *
 * @param {object} spec
 * @param {string} spec.nodePath - absolute node binary on the remote.
 * @param {string} spec.binPath - absolute dsh bin.js inside the pushed profile.
 * @param {string} spec.profileName
 * @param {string} spec.logPath - absolute log path.
 * @param {string} [spec.secretFile] - exported as DSR_SECRET_FILE for the remote half.
 * @param {number} [spec.waitSeconds]
 * @returns {string} a POSIX script.
 */
export function buildLaunchScript({ nodePath, binPath, profileName, profileDir = '', dshVersion = '', logPath, secretFile = '', waitSeconds = 45 }) {
  const limit = Math.max(5, Number(waitSeconds) || 45)
  const env = [
    'DSR_ROLE=remote',
    secretFile ? 'DSR_SECRET_FILE=' + shq(secretFile) : '',
    profileDir ? 'DSR_PROFILE_DIR=' + shq(profileDir) : '',
    dshVersion ? 'DSR_DSH_VERSION=' + shq(dshVersion) : '',
  ].filter(Boolean).join(' ')
  return [
    'LOG=' + shq(logPath),
    ': > "$LOG"',
    'command -v setsid >/dev/null 2>&1 && SET=setsid || SET=',
    // One copy only: the duplicated prefix used to leave `setsid` as dsh's first
    // positional argument, so the remote CLI looked for a profile literally named
    // "setsid" and died before printing its startup URL.
    env + ' $SET nohup ' + shq(nodePath) + ' ' + shq(binPath)
      + ' --profile ' + shq(profileName) + ' --port 0 --no-open >"$LOG" 2>&1 </dev/null & P=$!',
    'i=0',
    'while [ $i -lt ' + limit + ' ]; do grep -q "token=" "$LOG" 2>/dev/null && break'
      + '; kill -0 $P 2>/dev/null || { echo ' + DIED_MARKER + '; break; }; sleep 1; i=$((i+1)); done',
    'echo "' + PID_MARKER + '$P"',
    'grep -m1 "dsh web:" "$LOG" 2>/dev/null',
    'echo ' + TAIL_MARKER,
    'tail -20 "$LOG" 2>/dev/null',
  ].join('; ')
}

/**
 * Start the remote runtime and resolve its (port, token).
 *
 * @returns {Promise<{pid: number, port: number, token: string, url: string, logPath: string}>}
 */
export async function launchRuntime({ pool, rp, nodePath, profileName, dshVersion = '', waitSeconds = 45, timeoutMs = 90000, tag = String(Date.now()) }) {
  const logPath = rp.logDir + '/web-' + tag + '.log'
  const script = buildLaunchScript({
    nodePath,
    binPath: rp.profileDir + '/node_modules/@deepseek-ai/dsh/lib/bin.js',
    profileName,
    profileDir: rp.profileDir,
    dshVersion,
    logPath,
    secretFile: rp.secretFile,
    waitSeconds,
  })
  const out = execText(await pool.exec(posixViaSh(script), { timeoutMs }))
  const pid = parsePid(out)
  const started = parseWebStart(out.split(TAIL_MARKER)[0])
  if (!started) {
    const reason = explainLaunchFailure(out) || 'the remote dsh did not print a startup URL'
    const tail = out.split(TAIL_MARKER)[1] || out.slice(-400)
    throw Object.assign(new Error('remote runtime failed to start: ' + reason + '\n' + tail.trim()), {
      code: 'RUNTIME_LAUNCH_FAILED',
      pid,
      logPath,
    })
  }
  return { pid, port: started.port, token: started.token, url: started.url, logPath }
}

/**
 * Stop a runtime THIS plugin started.
 *
 * The PID alone is not enough: after a reboot it may name an unrelated process.
 * The command line is checked for the profile path before anything is signalled,
 * and the kill targets the process group so the child tree goes with it.
 *
 * @returns {Promise<'stopped'|'gone'|'refused'>}
 */
export async function stopRuntime({ pool, rp, pid }) {
  if (!pid) return 'gone'
  const script = [
    'PID=' + String(Number(pid) || 0),
    'kill -0 $PID 2>/dev/null || { echo GONE; exit 0; }',
    'CMD=$(ps -o command= -p $PID 2>/dev/null || tr "\\0" " " < /proc/$PID/cmdline 2>/dev/null)',
    'case "$CMD" in *' + shq(rp.profileDir) + '*) ;; *) echo REFUSED; exit 0 ;; esac',
    'kill -TERM -- -$PID 2>/dev/null || kill -TERM $PID 2>/dev/null',
    'i=0; while [ $i -lt 10 ]; do kill -0 $PID 2>/dev/null || break; sleep 0.3; i=$((i+1)); done',
    'kill -0 $PID 2>/dev/null && { kill -KILL -- -$PID 2>/dev/null || kill -KILL $PID 2>/dev/null; }',
    'echo STOPPED',
  ].join('; ')
  const out = execText(await pool.exec(posixViaSh(script), { timeoutMs: 15000 }))
  if (out.includes('STOPPED')) return 'stopped'
  if (out.includes('REFUSED')) return 'refused'
  return 'gone'
}
