// The rw_* tools: every call resolves the session's remote workspace, then talks over the
// injected pool. These tests pin the path rules and the exec/read behaviour with a fake pool.
import test from 'node:test'
import assert from 'node:assert/strict'

import { createRemoteTools, resolveRemotePath } from '../lib/remote-tools.js'

function fakePool({ stdout = '', code = 0, files = {} } = {}) {
  const calls = { exec: [], wrote: [] }
  const pool = {
    exec: async (command, options) => { calls.exec.push({ command: String(command), options }); return { code, stdout, stderr: '' } },
    sftp: async () => ({
      readFile: async (file) => {
        if (file in files) return Buffer.from(files[file], 'utf8')
        throw new Error('no such file: ' + file)
      },
      writeFile: async (file, content) => { calls.wrote.push({ file, content }); files[file] = content },
      readdir: async () => [
        { filename: 'src', attrs: { size: 4096, isDirectory: () => true } },
        { filename: 'README.md', attrs: { size: 12, isDirectory: () => false } },
      ],
    }),
  }
  return { pool, calls, files }
}

function bound(exec) {
  // The binding hook is what maps a session onto a host; here it is a stub.
  assert.ok(exec && exec.agent, 'tools receive the tool-run context')
  return { pool: exec.pool, root: '/srv/app', host: 'h1', username: 'u', port: 22 }
}

function toolsWith(pool) {
  return createRemoteTools({ bindingFor: bound })
}

const ctx = (pool) => ({ agent: { id: 'a1', session: { header: { cwd: '/local/mirror/app' } } }, pool })

test('resolveRemotePath joins relative paths onto the workspace root', () => {
  assert.equal(resolveRemotePath('/srv/app', 'src/main.c'), '/srv/app/src/main.c')
  assert.equal(resolveRemotePath('/srv/app/', './src/main.c'), '/srv/app/src/main.c')
  assert.equal(resolveRemotePath('/srv/app', '/etc/hosts'), '/etc/hosts')
  assert.equal(resolveRemotePath('/srv/app', ''), '')
})

test('rw_exec runs in the workspace and reports the exit code', async () => {
  const { pool, calls } = fakePool({ stdout: 'hello\n', code: 0 })
  const tool = toolsWith(pool).find((t) => t.name === 'rw_exec')
  const out = await tool.execute({ command: 'echo hello' }, ctx(pool))
  assert.match(out.text, /echo hello/)
  assert.match(out.text, /hello/)
  assert.match(out.text, /\[exit 0\]/)
  assert.match(calls.exec[0].command, /\/srv\/app/)
})

test('rw_read_file numbers the requested page', async () => {
  const { pool } = fakePool({ files: { '/srv/app/a.txt': 'one\ntwo\nthree\n' } })
  const tool = toolsWith(pool).find((t) => t.name === 'rw_read_file')
  const out = await tool.execute({ path: 'a.txt', startLine: 2, endLine: 3 }, ctx(pool))
  assert.match(out.text, /^\s+2\ttwo/m)
  assert.match(out.text, /^\s+3\tthree/m)
  assert.doesNotMatch(out.text, /one/)
})

test('rw_write_file and rw_edit change the remote file', async () => {
  const { pool, files } = fakePool({ files: { '/srv/app/a.txt': 'hello world\n' } })
  const tools = toolsWith(pool)
  await tools.find((t) => t.name === 'rw_write_file').execute({ path: 'b.txt', content: 'x\n' }, ctx(pool))
  assert.equal(files['/srv/app/b.txt'], 'x\n')
  await tools.find((t) => t.name === 'rw_edit').execute({ path: 'a.txt', oldText: 'world', newText: 'there' }, ctx(pool))
  assert.equal(files['/srv/app/a.txt'], 'hello there\n')
})

test('rw_edit refuses an ambiguous or missing snippet', async () => {
  const { pool } = fakePool({ files: { '/srv/app/a.txt': 'x x\n' } })
  const edit = toolsWith(pool).find((t) => t.name === 'rw_edit')
  await assert.rejects(() => edit.execute({ path: 'a.txt', oldText: 'x', newText: 'y' }, ctx(pool)), /more than once/)
  await assert.rejects(() => edit.execute({ path: 'a.txt', oldText: 'zzz', newText: 'y' }, ctx(pool)), /not found/)
})

test('rw_list_dir formats entries and rw_search returns grep output', async () => {
  const { pool } = fakePool({ stdout: './a.txt:1:needle\n' })
  const tools = toolsWith(pool)
  const list = await tools.find((t) => t.name === 'rw_list_dir').execute({}, ctx(pool))
  assert.match(list.text, /d .*src/)
  assert.match(list.text, /- .*README\.md/)
  const search = await tools.find((t) => t.name === 'rw_search').execute({ pattern: 'needle' }, ctx(pool))
  assert.match(search.text, /a\.txt:1:needle/)
})

test('a local session gets a clear refusal, not a crash', async () => {
  const { pool } = fakePool()
  const tools = createRemoteTools({ bindingFor: () => null })
  await assert.rejects(() => tools.find((t) => t.name === 'rw_exec').execute({ command: 'ls' }, ctx(pool)), /not a remote workspace/)
})
