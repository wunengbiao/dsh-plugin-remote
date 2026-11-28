// dsh-plugin-remote — the rw_* tools.
//
// Every tool resolves the calling session's cwd back to a remote workspace (see
// lib/mirror.js) and then talks to that host over SSH. Nothing is mirrored, so these are
// the ONLY way to read or change a remote file: the harness's local tools see an empty
// mirror directory and the prompt tells the model so.
import { posixViaSh, quotePosix as shq } from './shell.js'

/** Bound path: absolute remote paths pass through, relative ones join the workspace root. */
export function resolveRemotePath(root, input) {
  const value = String(input === undefined || input === null ? '' : input).trim()
  if (value === '') return ''
  if (value.startsWith('/')) return value
  if (/^[a-zA-Z]:[\\/]/.test(value)) return value
  return root.replace(/\/+$/, '') + '/' + value.replace(/^\.\//, '')
}

/** A text result (the shape every tool returns). */
function text(value) {
  return { text: String(value === undefined || value === null ? '' : value) }
}

/** The output schema used by every rw_* tool. */
const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  render: (args, value) => [{ type: 'text', text: String((value && value.text) || '') }],
}

/**
 * Build the rw_* tools.
 *
 * @param {object} deps
 * @param {(exec: object) => Promise<{pool: object, root: string, host: string, username: string, port: number}>} deps.bindingFor
 *   resolves the caller's session to a connected host (throws for a local session).
 * @param {(level: string, message: string) => void} [deps.log]
 * @returns {object[]} ToolDefinitions.
 */
export function createRemoteTools({ bindingFor, log = () => {} }) {
  /** Resolve the binding and report the tool name on failure. */
  const require = async (exec, tool) => {
    let binding
    try {
      binding = await bindingFor(exec)
    } catch (error) {
      throw new Error(tool + ': ' + ((error && error.message) || error))
    }
    if (binding === null || binding === undefined) {
      throw new Error(tool + ': this session is not a remote workspace (its cwd is not a mirror directory)')
    }
    return binding
  }

  return [
    {
      name: 'rw_exec',
      description:
        'Run a shell command on the REMOTE host inside this session\'s remote workspace. '
        + 'Use it for builds, tests, git, package managers and anything the local shell cannot see. '
        + 'Returns combined stdout/stderr and the exit code.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command line to run (POSIX shell).' },
          cwd: { type: 'string', description: 'Optional absolute remote directory (defaults to the workspace root).' },
          timeoutMs: { type: 'integer', description: 'Kill the command after this many milliseconds.' },
        },
        required: ['command'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const binding = await require(exec, 'rw_exec')
        const dir = resolveRemotePath(binding.root, args.cwd) || binding.root
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 120000, 1000), 900000)
        const script = 'cd ' + shq(dir) + ' 2>/dev/null || cd ' + shq(binding.root) + '; ' + String(args.command || '')
        log('debug', 'rw_exec ' + (args.command || '').slice(0, 80))
        const result = await binding.pool.exec(posixViaSh(script), { timeoutMs })
        const code = result && typeof result === 'object' ? result.code : 0
        const stdout = result && typeof result === 'object' ? String(result.stdout || '') : String(result || '')
        const stderr = result && typeof result === 'object' ? String(result.stderr || '') : ''
        const parts = []
        parts.push('$ ' + String(args.command || ''))
        if (dir !== binding.root) parts.push('(cwd: ' + dir + ')')
        if (stdout.trim() !== '') parts.push(stdout.replace(/\s+$/, ''))
        if (stderr.trim() !== '') parts.push('[stderr] ' + stderr.replace(/\s+$/, ''))
        parts.push('[exit ' + code + ']')
        return text(parts.join('\n'))
      },
    },
    {
      name: 'rw_read_file',
      description: 'Read a text file from the REMOTE host, with line numbers. Relative paths resolve against the remote workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Remote file path (absolute, or relative to the workspace).' },
          startLine: { type: 'integer', description: '1-based first line (default 1).' },
          endLine: { type: 'integer', description: '1-based last line (inclusive).' },
          maxLines: { type: 'integer', description: 'Maximum lines to return (default 400).' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const binding = await require(exec, 'rw_read_file')
        const target = resolveRemotePath(binding.root, args.path)
        if (target === '') throw new Error('rw_read_file: path is required')
        const maxLines = Math.min(Math.max(Number(args.maxLines) || 400, 1), 5000)
        const from = Math.max(Number(args.startLine) || 1, 1)
        let to = Number(args.endLine) || 0
        if (!to || to - from + 1 > maxLines) to = from + maxLines - 1
        const sftp = await binding.pool.sftp()
        let raw
        try { raw = await sftp.readFile(target) } catch (error) {
          throw new Error('rw_read_file: ' + ((error && error.message) || error))
        }
        const content = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '')
        const lines = content.replace(/\r\n/g, '\n').split('\n')
        const page = lines.slice(from - 1, to)
        const numbered = page.map((line, index) => String(from + index).padStart(6) + '\t' + line).join('\n')
        return text(numbered === '' ? '(empty or out of range)' : numbered)
      },
    },
    {
      name: 'rw_write_file',
      description: 'Create or overwrite a file on the REMOTE host. Relative paths resolve against the remote workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Remote file path.' },
          content: { type: 'string', description: 'Full file content.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const binding = await require(exec, 'rw_write_file')
        const target = resolveRemotePath(binding.root, args.path)
        if (target === '') throw new Error('rw_write_file: path is required')
        const sftp = await binding.pool.sftp()
        try { await sftp.writeFile(target, String(args.content === undefined ? '' : args.content)) } catch (error) {
          throw new Error('rw_write_file: ' + ((error && error.message) || error))
        }
        return text('wrote ' + target + ' (' + String(args.content || '').length + ' chars)')
      },
    },
    {
      name: 'rw_edit',
      description: 'Replace one exact snippet in a REMOTE file. Fails when the snippet is absent or ambiguous, so a rewrite can never silently hit the wrong place.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Remote file path.' },
          oldText: { type: 'string', description: 'Exact text to replace (must occur exactly once).' },
          newText: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'oldText', 'newText'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const binding = await require(exec, 'rw_edit')
        const target = resolveRemotePath(binding.root, args.path)
        if (target === '') throw new Error('rw_edit: path is required')
        const oldText = String(args.oldText === undefined ? '' : args.oldText)
        if (oldText === '') throw new Error('rw_edit: oldText is required')
        const sftp = await binding.pool.sftp()
        let raw
        try { raw = await sftp.readFile(target) } catch (error) {
          throw new Error('rw_edit: ' + ((error && error.message) || error))
        }
        const content = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '')
        const first = content.indexOf(oldText)
        if (first < 0) throw new Error('rw_edit: oldText not found in ' + target)
        if (content.indexOf(oldText, first + oldText.length) >= 0) {
          throw new Error('rw_edit: oldText occurs more than once in ' + target + '; include more context')
        }
        const next = content.slice(0, first) + String(args.newText === undefined ? '' : args.newText) + content.slice(first + oldText.length)
        await sftp.writeFile(target, next)
        return text('edited ' + target + ' (1 replacement)')
      },
    },
    {
      name: 'rw_list_dir',
      description: 'List a directory on the REMOTE host. Relative paths resolve against the remote workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Remote directory (defaults to the workspace root).' },
        },
        required: [],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const binding = await require(exec, 'rw_list_dir')
        const target = resolveRemotePath(binding.root, args.path) || binding.root
        const sftp = await binding.pool.sftp()
        let entries
        try { entries = await sftp.readdir(target) } catch (error) {
          throw new Error('rw_list_dir: ' + ((error && error.message) || error))
        }
        const rows = entries
          .filter((entry) => String(entry.filename) !== '.' && String(entry.filename) !== '..')
          .map((entry) => {
            const attrs = entry.attrs || {}
            const type = attrs.isDirectory && attrs.isDirectory() ? 'd' : (attrs.isSymbolicLink && attrs.isSymbolicLink() ? 'l' : '-')
            return type + ' ' + String(typeof attrs.size === 'number' ? attrs.size : '?').padStart(10) + ' ' + String(entry.filename)
          })
        return text((target + '\n' + (rows.length === 0 ? '(empty)' : rows.join('\n'))).trim())
      },
    },
    {
      name: 'rw_search',
      description: 'Search file contents on the REMOTE host with grep. Returns matching lines as path:line:text.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Extended regular expression.' },
          path: { type: 'string', description: 'Remote directory to search (defaults to the workspace root).' },
          maxResults: { type: 'integer', description: 'Maximum matching lines (default 200).' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const binding = await require(exec, 'rw_search')
        const pattern = String(args.pattern === undefined ? '' : args.pattern)
        if (pattern === '') throw new Error('rw_search: pattern is required')
        const dir = resolveRemotePath(binding.root, args.path) || binding.root
        const limit = Math.min(Math.max(Number(args.maxResults) || 200, 1), 1000)
        const script = 'cd ' + shq(dir) + ' 2>/dev/null || cd ' + shq(binding.root) + '; '
          + 'grep -RInE -- ' + shq(pattern) + ' . 2>/dev/null | head -n ' + limit + ' || true'
        const result = await binding.pool.exec(posixViaSh(script), { timeoutMs: 60000 })
        const stdout = result && typeof result === 'object' ? String(result.stdout || '') : String(result || '')
        return text(stdout.trim() === '' ? '(no matches)' : stdout.replace(/\s+$/, ''))
      },
    },
  ]
}
