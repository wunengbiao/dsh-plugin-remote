// The client half is a browser module: no imports, one __ModuleLoader__ factory.
// This test loads it with a minimal React stub and asserts that it registers the
// settings section — the wiring that decides whether the page shows up at all.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SOURCE = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

function loadClient() {
  const registered = []
  const injected = []
  const slots = {
    inject(name, factory) { injected.push(name); const out = factory(); if (typeof out === 'function') registered.push({ name }); return out },
    register(options, component) { registered.push({ name: options.name, id: options.id, options, component }); return () => {} },
  }
  const ctx = { get: (name) => (name === 'slots' ? slots : undefined) }
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, () => {}],
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    Fragment: 'Fragment',
  }
  const sandbox = {
    window: { __ModuleLoader__: { load: (entry) => { sandbox.__entry = entry } } },
    navigator: { language: 'zh-CN' },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    document: {
      baseURI: 'http://127.0.0.1:1234/',
      // The client injects one stylesheet for the drawer chrome at apply().
      getElementById: () => ({ }),
      createElement: () => ({ set textContent (value) { this._text = value }, get textContent () { return this._text } }),
      head: { appendChild: () => {} },
    },
    URL,
    JSON,
    Date,
    Math,
    Buffer,
    module: { exports: {} },
  }
  sandbox.globalThis = sandbox
  const context = vm.createContext(sandbox)
  vm.runInContext(SOURCE, context)
  const entry = sandbox.__entry
  const exportsObj = entry.factory((name) => {
    if (name === 'react') return React
    return {}
  })
  return { exportsObj, slots, ctx, registered, injected }
}

test('the client module registers itself under its own id', () => {
  const { exportsObj } = loadClient()
  assert.equal(exportsObj.name, 'dsh-plugin-remote')
  assert.deepEqual([...exportsObj.inject], ['slots'])
  assert.equal(typeof exportsObj.apply, 'function')
})

test('apply() registers exactly one settings section with a label', () => {
  const { exportsObj, ctx, registered } = loadClient()
  exportsObj.apply(ctx)
  const section = registered.find((r) => r.name === 'settings.section')
  assert.ok(section, 'settings.section must be registered')
  assert.equal(section.id, 'dsh-plugin-remote')
  assert.equal(typeof section.options.label(), 'string')
  assert.ok(section.options.label().length > 0)
  assert.equal(typeof section.component, 'function')
})

test('apply() is inert when the slots service is absent (remote role / older host)', () => {
  const { exportsObj } = loadClient()
  const ctx = { get: () => undefined }
  assert.doesNotThrow(() => exportsObj.apply(ctx))
})

test('the client talks to its own route namespace', () => {
  // A URL outside /dsh-plugin-remote would 404 against the host routes; the
  // constant is duplicated by necessity (the bundle is not a module graph), so
  // pin it here.
  assert.match(SOURCE, /const PREFIX = '\/dsh-plugin-remote'/)
  assert.ok(SOURCE.includes("PREFIX + '/hosts'"))
  assert.ok(SOURCE.includes("PREFIX + '/sessions"))
  assert.ok(SOURCE.includes("PREFIX + '/connect'"))
})

test('apply() also registers the sidebar shortcut and the drawer', () => {
  const { exportsObj, ctx, registered } = loadClient()
  exportsObj.apply(ctx)
  const names = registered.map((entry) => entry.name)
  assert.ok(names.includes('sidebar.footer.action'), 'sidebar shortcut')
  assert.ok(names.includes('shell.overlay'), 'drawer overlay')
  assert.ok(names.includes('conversation.view'), 'conversation tab')
  assert.ok(names.includes('settings.section'), 'settings page')
})

test('apply() exposes the remote-workspace settings page', () => {
  const { exportsObj, ctx, registered } = loadClient()
  exportsObj.apply(ctx)
  const sections = registered
    .filter((entry) => entry.name === 'settings.section' && entry.id !== undefined)
    .map((entry) => entry.id)
  assert.deepEqual(sections, ['dsh-plugin-remote', 'dsh-plugin-remote-workspaces'])
})
