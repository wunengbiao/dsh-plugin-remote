// The remote transcript reader: the session log is JSONL written as one ZSTD frame per
// append, so a plain decompress returns only the first event.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { decodeSessionLog, frame, readTranscript, sessionLogPath, toMessage } from '../lib/transcript.js'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'dsr-transcript-'))

function event(seq, type, data) {
  return JSON.stringify({ type, seq, time: 1000 + seq, data })
}

/** A log shaped like the real one: a header plus one frame per event. */
function writeLog(home, sessionId, lines) {
  const dir = path.join(home, '.dsh', 'sessions', '--group--', sessionId)
  mkdirSync(dir, { recursive: true })
  const buffer = Buffer.concat(lines.map((line) => frame(line + '\n')))
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), buffer)
  return dir
}

test('decodeSessionLog joins every appended frame', () => {
  const buffer = Buffer.concat([frame('{"a":1}\n'), frame('{"b":2}\n'), frame('{"c":3}\n')])
  assert.equal(decodeSessionLog(buffer).toString('utf8'), '{"a":1}\n{"b":2}\n{"c":3}\n')
})

test('sessionLogPath finds the session under its cwd group', () => {
  const home = tmp()
  const dir = writeLog(home, 'session-abc-123', [event(0, 'session', {})])
  assert.equal(sessionLogPath(home, 'session-abc-123'), path.join(dir, 'session.v4.jsonl.zstd'))
  assert.equal(sessionLogPath(home, '../../etc/passwd'), '')
  assert.equal(sessionLogPath(home, 'session-missing'), '')
})

test('toMessage normalizes the messages the UI renders', () => {
  const user = toMessage(JSON.parse(event(1, 'user/message', { content: [{ type: 'text', text: 'hi' }] })))
  assert.deepEqual(user.blocks, [{ type: 'text', text: 'hi' }])
  const assistant = toMessage(JSON.parse(event(2, 'assistant/message', {
    turn: 1,
    message: { role: 'assistant', content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'answer' }] },
  })))
  assert.equal(assistant.role, 'assistant')
  assert.deepEqual(assistant.blocks.map((b) => b.type), ['reasoning', 'text'])
  const call = toMessage(JSON.parse(event(3, 'tool/call', { callId: 'c1', name: 'bash', arguments: '{"cmd":"ls"}' })))
  assert.equal(call.role, 'tool-call')
  assert.equal(call.name, 'bash')
  const result = toMessage(JSON.parse(event(4, 'tool/result', { toolCallId: 'c1', message: { role: 'tool', content: [{ type: 'text', text: 'ok' }] } })))
  assert.equal(result.role, 'tool-result')
  assert.equal(result.text, 'ok')
  assert.equal(toMessage(JSON.parse(event(5, 'turn/start', { turn: 1 }))), null)
})

test('readTranscript returns the tail, the title and the cwd', () => {
  const home = tmp()
  writeLog(home, 'session-abc-123', [
    event(0, 'session', {}).replace('"data":{}', '"cwd":"/srv/app"'),
    event(1, 'session/title', { title: 'remote work' }),
    event(2, 'user/message', { content: [{ type: 'text', text: 'first' }] }),
    event(3, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'second' }] } }),
    event(4, 'user/message', { content: [{ type: 'text', text: 'third' }] }),
  ])
  const out = readTranscript({ home, sessionId: 'session-abc-123', limit: 2 })
  assert.equal(out.title, 'remote work')
  assert.equal(out.total, 3)
  assert.equal(out.messages.length, 2)
  assert.equal(out.truncated, true)
  assert.equal(out.messages[0].blocks[0].text, 'second')
})

test('readTranscript reports a missing session instead of throwing', () => {
  const out = readTranscript({ home: tmp(), sessionId: 'session-nope' })
  assert.equal(out.missing, true)
  assert.deepEqual(out.messages, [])
})

test('injected system reminders are not part of the transcript', async () => {
  const { stripSystemReminders } = await import('../lib/transcript.js')
  assert.equal(stripSystemReminders('hi <system-reminder>x</system-reminder>'), 'hi')
  assert.equal(stripSystemReminders('<system-reminder>\nonly\n</system-reminder>'), '')
  const only = toMessage(JSON.parse(event(1, 'user/message', {
    content: [{ type: 'text', text: '<system-reminder>ctx</system-reminder>' }],
  })))
  assert.equal(only, null, 'a message that was only injected context disappears')
})
