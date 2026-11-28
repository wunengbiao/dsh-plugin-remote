// The client half is a browser module: no imports, one __ModuleLoader__ factory.
// This test loads it with a minimal React stub and asserts the registrations that
// decide whether the manager and the directory picker show up at all.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SOURCE = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')

function loadClient () {
  const registered = []
  const injected = []
  const slots = {
    inject (name, factory) {
      injected.push(name)
      return factory()
    },
    register (options, component) {
      registered.push({ name: options.name, id: options.id, options, component })
      return () => {}
    },
  }
  const services = { get: () => undefined }
  const inner = {
    get: () => undefined,
    effect: (fn) => { const out = fn(); return out },
  }
  const ctx = {
    get: (name) => (name === 'slots' ? slots : undefined),
    inject: (names, factory) => {
      injected.push(...names)
      const out = factory(inner)
      return out
    },
    effect: (fn) => { const out = fn(); return out },
  }
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, () => {}],
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    Fragment: 'Fragment',
  }
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (entry) => { sandbox.__entry = entry } },
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    navigator: { language: 'zh-CN' },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    document: {
      baseURI: 'http://127.0.0.1:1234/',
      body: {},
      getElementById: () => null,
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

test('apply() registers one settings section with a label and an icon', () => {
  const { exportsObj, ctx, registered } = loadClient()
  exportsObj.apply(ctx)
  const sections = registered.filter((entry) => entry.name === 'settings.section')
  assert.equal(sections.length, 1)
  assert.equal(sections[0].id, 'dsh-plugin-remote')
  assert.equal(typeof sections[0].options.label(), 'string')
  assert.ok(sections[0].options.label().length > 0)
  assert.equal(typeof sections[0].component, 'function')
  const icons = registered.filter((entry) => entry.name === 'settings.section.icon')
  assert.equal(icons.length, 1)
  assert.equal(icons[0].id, 'dsh-plugin-remote')
})

test('apply() fills all three native directory-flow holes', () => {
  const { exportsObj, ctx, registered } = loadClient()
  exportsObj.apply(ctx)
  const names = registered.map((entry) => entry.name)
  for (const slot of ['conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow']) {
    assert.ok(names.includes(slot), slot + ' must be filled')
  }
  const flows = registered.filter((entry) => entry.name.endsWith('directoryFlow'))
  assert.equal(flows.length, 3)
  for (const flow of flows) {
    assert.equal(flow.options.priority, -100)
    assert.equal(typeof flow.component, 'function')
  }
})

test('apply() decorates remote sessions in the native sidebar and header', () => {
  const { exportsObj, ctx, registered } = loadClient()
  exportsObj.apply(ctx)
  const names = registered.map((entry) => entry.name)
  assert.ok(names.includes('sidebar.session.row.leading'))
  assert.ok(names.includes('sidebar.session.row.hover'))
  assert.ok(names.includes('conversation.session.header.utilities'))
})

test('apply() adds the file browser and the ports panel as Conversation tabs', () => {
  const { exportsObj, ctx, registered } = loadClient()
  exportsObj.apply(ctx)
  const names = registered.map((entry) => entry.name)
  assert.ok(!names.includes('sidebar.footer.action'))
  assert.ok(!names.includes('shell.overlay'))
  const views = registered.filter((entry) => entry.name === 'conversation.view')
  assert.equal(views.length, 2)
  const ids = views.map((entry) => entry.id)
  assert.deepEqual(ids, ['dsh-plugin-remote-files', 'dsh-plugin-remote-ports'])
  for (const view of views) {
    assert.equal(typeof view.options.label(), 'string')
    assert.ok(view.options.label().length > 0)
    assert.equal(typeof view.component, 'function')
    assert.ok(Number.isInteger(view.options.order))
  }
})

test('apply() is inert when the slots service is absent', () => {
  const { exportsObj } = loadClient()
  const ctx = { get: () => undefined }
  assert.doesNotThrow(() => exportsObj.apply(ctx))
})

test('the client talks to its own route namespace only', () => {
  assert.match(SOURCE, /const PREFIX = '\/dsh-plugin-remote'/)
  for (const route of ['/hosts', '/workspaces', '/workspace', '/browse', '/test', '/ssh-config', '/fs/list', '/fs/read', '/fs/raw', '/forwards']) {
    assert.ok(SOURCE.includes("PREFIX + '" + route), route + ' must be used')
  }
  // The removed remote-runtime routes must be gone.
  for (const route of ['/connect', '/disconnect', '/session', '/transcript', '/prompt', '/ports']) {
    assert.ok(!SOURCE.includes("PREFIX + '" + route), route + ' must not be used')
  }
})
