// dsh-plugin-remote — the REMOTE half.
//
// Installed into the remote profile by the same tarball as everything else, this
// half answers four read-only questions for the local client:
//   · who am I (role detection, no auth — it reveals nothing but a role),
//   · what is this runtime (version, pid, uptime),
//   · which sessions exist here,
//   · which ports is this host listening on.
//
// It never writes, never spawns anything the user did not ask for, and the
// authenticated routes require a per-install secret that lives in a 0600 file
// under ~/.dsh. The listener is loopback-only anyway; the secret is the second
// lock, for the case where another local process reaches the tunnel port.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { collectSessions } from './sessions.js'
import { readTranscript, sessionLogStat } from './transcript.js'
import { readJsonBody } from './routes.js'
import { probeCommand, parsePortsOutput, dedupePorts } from './ports.js'

const execFileAsync = promisify(execFile)

export const RC_PREFIX = '/dsh-plugin-remote/rc'

/** One random id per host process, so the client can tell restarts apart. */
export const BOOT_ID = randomBytes(6).toString('hex')

const digest = (value) => createHash('sha256').update(String(value)).digest()

function json(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-dsr-role', 'remote')
  res.end(text)
}

/**
 * Build the remote-control routes.
 *
 * @param {object} spec
 * @param {object} spec.ctx - remote host context (services are read lazily).
 * @param {string} spec.role - 'remote' when launched by dsh-plugin-remote.
 * @param {string} spec.secretFile - absolute path of the per-install secret.
 * @param {string} spec.pluginVersion
 * @param {number} [spec.startedAt] - epoch ms of this process.
 * @returns {object[]} route descriptors for registerHttpTransports().
 */
export function createRemoteControl({ ctx, role, secretFile, pluginVersion, startedAt = Date.now(), home = homedir() }) {
  let cached = { value: '', at: 0 }
  const secretValue = () => {
    const now = Date.now()
    if (now - cached.at < 2000 && cached.value) return cached.value
    let value = ''
    try { value = readFileSync(secretFile, 'utf8').trim() } catch { value = '' }
    cached = { value, at: now }
    return value
  }

  const authorized = (req) => {
    const expected = secretValue()
    if (!expected) return false
    const presented = req.headers['x-dsr-secret']
    if (typeof presented !== 'string' || presented === '') return false
    return timingSafeEqual(digest(presented), digest(expected))
  }

  const guarded = (handler) => async (req, res) => {
    if (!authorized(req)) return json(res, 403, { error: 'forbidden', reason: 'missing or invalid X-DSR-Secret' })
    try {
      await handler(req, res)
    } catch (error) {
      json(res, 500, { error: 'internal', message: String((error && error.message) || error) })
    }
  }

  const routes = [
    {
      kind: 'exact',
      path: RC_PREFIX + '/whoami',
      fence: 'bearer',
      handler: (req, res) => json(res, 200, {
        role,
        pluginVersion,
        bootId: BOOT_ID,
        // Lets the client skip a second round-trip when the role is unexpected.
        routes: ['ping', 'sessions', 'ports', 'health'],
      }),
    },
    {
      kind: 'exact',
      path: RC_PREFIX + '/ping',
      fence: 'bearer',
      handler: guarded((req, res) => json(res, 200, {
        pluginVersion,
        dshVersion: process.env.DSR_DSH_VERSION || '',
        nodeVersion: process.version.replace(/^v/, ''),
        platform: process.platform + '-' + process.arch,
        profileDir: process.env.DSR_PROFILE_DIR || '',
        home,
        pid: process.pid,
        bootId: BOOT_ID,
        startedAt,
        uptimeMs: Date.now() - startedAt,
      })),
    },
    {
      kind: 'exact',
      path: RC_PREFIX + '/sessions',
      fence: 'bearer',
      handler: guarded(async (req, res) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const limit = Number(url.searchParams.get('limit')) || 100
        const value = await collectSessions(ctx, { home, limit })
        json(res, 200, { bootId: BOOT_ID, source: value.source, rows: value.rows, fetchedAt: Date.now() })
      }),
    },
    {
      // The remote log is the transcript: the local UI renders it natively instead
      // of embedding this host's web app.
      kind: 'exact',
      path: RC_PREFIX + '/transcript',
      fence: 'bearer',
      handler: guarded(async (req, res) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const sessionId = String(url.searchParams.get('session') || '')
        if (!/^session-[A-Za-z0-9-]+$/.test(sessionId)) return json(res, 400, { error: 'session is required' })
        const limit = Number(url.searchParams.get('limit')) || 200
        json(res, 200, { bootId: BOOT_ID, ...readTranscript({ home, sessionId, limit }) })
      }),
    },
    {
      // Admit a prompt into a REMOTE session: the same Host service the remote UI
      // uses, so the agent runs on that machine while the local UI renders it.
      kind: 'exact',
      path: RC_PREFIX + '/prompt',
      fence: 'bearer',
      handler: guarded(async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        const body = await readJsonBody(req)
        const sessionId = String(body.session || '')
        const text = String(body.text || '').trim()
        if (!/^session-[A-Za-z0-9-]+$/.test(sessionId)) return json(res, 400, { error: 'session is required' })
        if (text === '') return json(res, 400, { error: 'text is required' })
        const controller = ctx.get('sessionController')
        if (!controller || typeof controller.prompt !== 'function') {
          return json(res, 503, { error: 'this host cannot accept prompts (sessionController.prompt is unavailable)' })
        }
        // Remote Host methods take their cancellation as the second argument; omitting it
        // fails inside the gateway ("Cannot read properties of undefined (reading
        // 'throwIfAborted')").
        const value = await controller.prompt({
          requestId: 'rc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10),
          sessionId,
          mode: body.mode === 'steer' ? 'steer' : 'queue',
          content: [{ type: 'text', text }],
          clientTimeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
        }, AbortSignal.timeout(120000))
        json(res, 200, { accepted: !!(value && value.accepted), sessionId })
      }),
    },
    {
      // Server-sent events for one session: the local UI renders the remote turn as it
      // happens instead of polling the whole transcript every few seconds.
      kind: 'exact',
      path: RC_PREFIX + '/watch',
      fence: 'bearer',
      handler: guarded(async (req, res) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const sessionId = String(url.searchParams.get('session') || '')
        if (!/^session-[A-Za-z0-9-]+$/.test(sessionId)) return json(res, 400, { error: 'session is required' })
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-dsr-role': 'remote',
        })
        res.write('retry: 2000\n\n')
        res.write('event: ready\ndata: {}\n\n')
        let sentSeq = -1
        let lastSize = -1
        let closed = false
        const emit = (event, data) => { if (!closed) { try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n') } catch { closed = true } } }
        const tick = () => {
          if (closed) return
          const stat = sessionLogStat(home, sessionId)
          if (stat === null) return
          if (stat.size === lastSize) return
          lastSize = stat.size
          let snapshot
          try { snapshot = readTranscript({ home, sessionId, limit: 400 }) } catch { return }
          for (const message of snapshot.messages) {
            if (message.seq <= sentSeq) continue
            sentSeq = message.seq
            emit('message', message)
          }
        }
        tick()
        const timer = setInterval(tick, 800)
        const stop = () => {
          if (closed) return
          closed = true
          clearInterval(timer)
          try { res.end() } catch { /* already gone */ }
        }
        req.on('close', stop)
        req.on('error', stop)
      }),
    },
    {
      kind: 'exact',
      path: RC_PREFIX + '/ports',
      fence: 'bearer',
      handler: guarded(async (req, res) => {
        const command = probeCommand(process.platform)
        let rows = []
        try {
          const out = await execFileAsync('sh', ['-c', command], { timeout: 10000 })
          rows = dedupePorts(parsePortsOutput(out.stdout || '', process.platform))
        } catch { rows = [] }
        json(res, 200, { bootId: BOOT_ID, rows, fetchedAt: Date.now() })
      }),
    },
    {
      kind: 'exact',
      path: RC_PREFIX + '/health',
      fence: 'bearer',
      handler: guarded((req, res) => json(res, 200, {
        ok: true,
        bootId: BOOT_ID,
        uptimeMs: Date.now() - startedAt,
      })),
    },
  ]
  return routes
}
