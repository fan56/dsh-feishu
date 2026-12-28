/**
 * client-half tests: evaluate src/client.js (verbatim, no transpile) inside
 * a VM with a FAKE `__ModuleLoader__` and a FAKE `require`, capture the
 * registered factory, and assert the whole mount contract against it:
 *
 * 1. The loader id is the package name; the factory returns { inject, apply }.
 * 2. `inject` names slots / locale / remote / remote.credentials / connection;
 *    `configForms` is bound lazily because older hosts lack it.
 * 3. apply() registers the keyed `main` panel, the `plugins.row.config` slot
 *    under `<package>#<row id>`, and the `sidebar.panellist` entry under the
 *    always-visible-unless-`hide` rule — re-evaluated at runtime from the
 *    ConfigForm snapshot.
 * 4. The page actions call `connection.rpc.call('/api', 'feishu/<ep>', …)`
 *    and throw on a `{ok:false}` envelope.
 * 5. `view === 'summary'` returns a STRING; a missing form / a status payload
 *    without `connection` renders a degraded page (never throws).
 * 6. The rendered page carries real `role="switch"` controls with
 *    `aria-checked`, calls `feishu/upgrade` once on mount, and every one of
 *    the 17 config keys has a label AND an explanation in BOTH dictionaries.
 * 7. Source hygiene: no top-level import/export; the hot keys and the
 *    endpoints all appear in the file text.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src/client.js')

const source = await readFile(SRC, 'utf8')

const HOT_KEYS = [
  'statusIntervalMs', 'bodySegmentChars', 'resumeListStyle', 'btwContextMessages',
  'backgroundPush', 'roundButtons', 'toolDetail', 'askRace', 'askRouterTakeover',
  'foreignAskAnswer', 'askTimeoutMs',
  'navbarEntry',
]
const IDENTITY_KEYS = ['mode', 'domain', 'stateScope', 'operators', 'appIdRef', 'appSecretRef']
const PLAINTEXT_KEYS = ['appId', 'appSecret']
/** Every config key the page renders — each needs a label + an explanation. */
const CONFIG_KEYS = [...HOT_KEYS, ...IDENTITY_KEYS, ...PLAINTEXT_KEYS]

/**
 * A minimal React with a real hook runtime and a tree renderer: enough to
 * mount the page, run mount effects, and walk the produced element tree.
 */
function makeReact() {
  const instances = new Map()
  const effects = new Map()
  let pending = []
  let currentPath = ''
  let hookIndex = 0
  let dirty = false

  const slotsOf = (path) => {
    let arr = instances.get(path)
    if (arr === undefined) {
      arr = []
      instances.set(path, arr)
    }
    return arr
  }
  const depsEqual = (left, right) => {
    if (left === undefined || right === undefined) return false
    if (left.length !== right.length) return false
    return left.every((value, index) => Object.is(value, right[index]))
  }
  const api = {
    createElement: (type, props, ...children) => {
      const flat = children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false)
      const next = { ...(props ?? {}) }
      if (flat.length === 1) next.children = flat[0]
      else if (flat.length > 1) next.children = flat
      return { type, props: next }
    },
    useState: (init) => {
      const arr = slotsOf(currentPath)
      const index = hookIndex++
      if (arr[index] === undefined) arr[index] = { value: typeof init === 'function' ? init() : init }
      const slot = arr[index]
      const setter = (next) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next
        dirty = true
      }
      return [slot.value, setter]
    },
    useRef: (init) => {
      const arr = slotsOf(currentPath)
      const index = hookIndex++
      if (arr[index] === undefined) arr[index] = { current: init }
      return arr[index]
    },
    useCallback: (fn, deps) => {
      const arr = slotsOf(currentPath)
      const index = hookIndex++
      const slot = arr[index]
      if (slot === undefined || !depsEqual(slot.deps, deps)) arr[index] = { value: fn, deps }
      return arr[index].value
    },
    useMemo: (fn, deps) => {
      const arr = slotsOf(currentPath)
      const index = hookIndex++
      const slot = arr[index]
      if (slot === undefined || !depsEqual(slot.deps, deps)) arr[index] = { value: fn(), deps }
      return arr[index].value
    },
    useEffect: (fn, deps) => {
      pending.push({ path: currentPath, fn, deps })
    },
  }

  function renderNode(node, pathKey) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return { text: String(node) }
    if (Array.isArray(node)) return node.map((child, index) => renderNode(child, `${pathKey}/${index}`))
    if (typeof node.type === 'function') {
      const key = `${pathKey}/<${node.type.name}>`
      const previous = currentPath
      currentPath = key
      hookIndex = 0
      let out
      try {
        out = node.type(node.props)
      } finally {
        currentPath = previous
      }
      return renderNode(out, key)
    }
    return {
      type: node.type,
      props: node.props,
      children: renderNode(node.props.children, `${pathKey}/c`),
    }
  }

  function flushEffects() {
    const batch = pending
    pending = []
    for (const entry of batch) {
      const stored = effects.get(entry.path)
      const deps = entry.deps
      const changed = stored === undefined ||
        stored.deps === undefined ||
        deps === undefined ||
        stored.deps.length !== deps.length ||
        deps.some((value, index) => !Object.is(value, stored.deps[index]))
      if (!changed) continue
      if (stored !== undefined && typeof stored.cleanup === 'function') stored.cleanup()
      const cleanup = entry.fn()
      effects.set(entry.path, { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined })
    }
  }

  /** Render a root element (function component or element), flushing effects. */
  function render(root, props) {
    const element = typeof root === 'function' ? api.createElement(root, props ?? {}) : root
    let tree = null
    for (let pass = 0; pass < 6; pass += 1) {
      dirty = false
      tree = renderNode(element, 'root')
      flushEffects()
      if (!dirty) break
    }
    return tree
  }

  return { api, render, rerender: () => render(undefined) }
}

/** Evaluate the classic script and capture what it registers. */
function loadClient() {
  const captured = { registrations: [], effects: [], dictionaries: {} }
  const sandbox = { console, setTimeout, clearTimeout }
  sandbox.globalThis = sandbox
  // The script runs in a VM realm, so array/object literals it creates carry
  // that realm's prototypes; snapshot every value that crosses the boundary
  // into this realm through `structuredClone`.
  const clone = (value) => structuredClone(value)
  sandbox.__ModuleLoader__ = {
    load(definition) {
      captured.registrations.push(definition)
    },
  }
  sandbox.require = (id) => {
    if (id === 'react') {
      // Minimal React subset — enough for the factory and renderless tests.
      return {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
        useEffect: () => {},
        useRef: (init) => ({ current: init }),
        useCallback: (fn) => fn,
        useMemo: (fn) => fn(),
      }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') throw new Error('not in the client bundle')
    throw new Error(`unexpected require: ${id}`)
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  return { sandbox, captured, clone }
}

/** A bare require standing in for the factory's `require` argument. */
function sandbox_require() {
  return (id) => {
    if (id === 'react') {
      return {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
        useEffect: () => {},
        useRef: (init) => ({ current: init }),
        useCallback: (fn) => fn,
        useMemo: (fn) => fn(),
      }
    }
    throw new Error(`unexpected require: ${id}`)
  }
}

const STATUS_VALUE = {
  armed: true,
  mode: 'on',
  domain: 'feishu',
  pairingMode: false,
  configured: true,
  operators: { config: ['ou_1'], paired: [], env: [], effective: ['ou_1'] },
  credentials: {
    appIdConfigured: false,
    appSecretConfigured: false,
    appIdRef: 'DSH_FEISHU_APP_ID',
    appSecretRef: 'DSH_FEISHU_APP_SECRET',
    source: 'none',
  },
  stateScope: 'shared',
  statePath: '/tmp/dsh-feishu-state.json',
  boundSessionId: undefined,
  lastChatId: undefined,
  ts: 1,
  version: '0.22.0',
  connection: {
    state: 'connected',
    reconnectAttempts: 2,
    lastConnectTime: 1700000000000,
    nextConnectTime: undefined,
    lastError: undefined,
    since: 1700000000000,
  },
}

/**
 * Build a fake client ctx (services present, calls recorded).
 * `options`: { status?, statusFails?, formSnapshot?, upgradeCheck?, upgradeRun?, upgradeRunError? }.
 */
function fakeCtx(options = {}) {
  const recorded = {
    slots: [], locale: [], style: [], rpc: [], credentials: [], effects: [],
    registrations: [], sidebarLive: 0, dictionaries: {}, components: {},
  }
  const listeners = new Set()
  const snapshot = options.formSnapshot ?? {
    value: {
      statusIntervalMs: 5000,
      bodySegmentChars: 3500,
      resumeListStyle: 'auto',
      btwContextMessages: 6,
      backgroundPush: 'off',
      roundButtons: 'off',
      toolDetail: 'off',
      askRace: true,
      askRouterTakeover: false,
      navbarEntry: 'show',
      mode: 'on',
      domain: 'feishu',
      stateScope: 'shared',
      operators: ['ou_1'],
      appIdRef: 'DSH_FEISHU_APP_ID',
      appSecretRef: 'DSH_FEISHU_APP_SECRET',
      appId: '',
      appSecret: '',
    },
    base: {},
    user: {},
    status: 'ready',
    revision: 7,
    writable: true,
  }
  const formSource = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    mutate: async (ops, revision) => {
      recorded.mutate = recorded.mutate ?? []
      recorded.mutate.push([ops, revision])
      if (revision !== snapshot.revision) return false
      for (const op of ops) {
        if (op.op === 'set') snapshot.value[op.path[0]] = op.value
      }
      snapshot.revision += 1
      for (const listener of listeners) listener(snapshot)
      return true
    },
  }
  const localeState = { active: options.locale ?? 'zh' }
  const ctx = {
    recorded,
    formSource,
    snapshot,
    localeState,
    locale: {
      getSnapshot: () => ({ active: localeState.active }),
      register: (ns, dict) => {
        recorded.locale.push(ns)
        recorded.dictionaries[ns] = dict
        return () => {}
      },
      bind: (ns) => (key, args) => {
        const dict = recorded.dictionaries[ns] ?? {}
        let out = String(dict[key] ?? key)
        for (const [k, v] of Object.entries(args ?? {})) out = out.replaceAll(`{${k}}`, String(v))
        return out
      },
    },
    effect: (setup, name) => {
      recorded.effects.push(name)
      const cleanup = setup()
      return () => { if (typeof cleanup === 'function') cleanup() }
    },
    slots: {
      inject: (slot, factory) => {
        recorded.slots.push(slot)
        const result = factory()
        return () => {
          recorded.disposed = recorded.disposed ?? []
          recorded.disposed.push(slot)
          if (slot === 'sidebar.panellist') recorded.sidebarLive -= 1
          return result
        }
      },
      register: (options2, component) => {
        recorded.registrations.push(options2)
        recorded.components[options2.name] = component
        if (options2.name === 'sidebar.panellist') recorded.sidebarLive += 1
        return component
      },
    },
    remote: {
      credentials: {
        describe: async (refs) => {
          recorded.credentials.push(['describe', ...refs])
          return { ok: true, value: Object.fromEntries(refs.map((ref) => [ref, { configured: true, writable: true }])) }
        },
        set: async (ref, value) => {
          recorded.credentials.push(['set', ref, value])
          return { ok: true }
        },
        unset: async (ref) => {
          recorded.credentials.push(['unset', ref])
          return { ok: true }
        },
      },
    },
    connection: {
      rpc: {
        call: async (api, method, payload) => {
          recorded.rpc.push([api, method, payload])
          if (options.statusFails === true) throw new Error('status down')
          if (method === 'feishu/status') {
            return { ok: true, value: options.status ?? STATUS_VALUE }
          }
          if (method === 'feishu/upgrade') {
            if (payload?.action === 'run') {
              if (options.upgradeRunError !== undefined) {
                return { ok: false, error: options.upgradeRunError }
              }
              return { ok: true, value: options.upgradeRun ?? { version: payload.target } }
            }
            return { ok: true, value: options.upgradeCheck ?? { current: '0.22.0', latest: '0.23.0', updateAvailable: true } }
          }
          if (method === 'feishu/config/write') {
            recorded.writes = recorded.writes ?? []
            recorded.writes.push(payload)
            return { ok: true, value: { ok: true, key: payload?.key, value: payload?.value, reload: true } }
          }
          return { ok: true, value: { ok: true } }
        },
      },
    },
    configForms: { get: () => formSource },
  }
  return ctx
}

/** Translate with the dictionary the page registered. */
function translatorOf(ctx) {
  const dict = (ctx.recorded.dictionaries.dshFeishuPanel ?? {}).zh ?? {}
  return (key, args) => {
    let out = String(dict[key] ?? key)
    for (const [k, v] of Object.entries(args ?? {})) out = out.replaceAll(`{${k}}`, String(v))
    return out
  }
}

/** Walk a rendered tree, collecting nodes that match `predicate`. */
function collect(node, predicate, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) collect(child, predicate, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  collect(node.children, predicate, out)
  return out
}

/** All text nodes of a rendered tree, joined. */
function textOf(node) {
  const parts = []
  const walk = (current) => {
    if (current === null || current === undefined) return
    if (Array.isArray(current)) { current.forEach(walk); return }
    if (typeof current !== 'object') return
    if (typeof current.text === 'string') { parts.push(current.text); return }
    walk(current.children)
  }
  walk(node)
  return parts.join(' ')
}

/** Let pending promises settle. */
async function settle(rounds = 3) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

test('client: registers exactly one loader entry under the package id', () => {
  const { captured } = loadClient()
  assert.equal(captured.registrations.length, 1)
  assert.equal(captured.registrations[0].id, '@aiwayds/dsh-feishu')
})

test('client: the factory returns inject + apply; inject names all services', () => {
  const { captured, clone } = loadClient()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  assert.equal(typeof factoryResult.inject, 'object')
  assert.equal(typeof factoryResult.apply, 'function')
  for (const service of ['slots', 'locale', 'remote', 'remote:credentials', 'connection']) {
    assert.ok(factoryResult.inject.includes(service), `inject must include ${service}`)
  }
  assert.equal(factoryResult.inject.includes('configForms'), false, 'configForms is bound lazily')
  assert.deepEqual(clone(factoryResult.inject), ['slots', 'locale', 'remote', 'remote:credentials', 'connection'])
})

test('client: apply() registers the row config slot and the main panel', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  await settle()
  const registered = ctx.recorded.registrations
  const row = registered.find(entry => entry.name === 'plugins.row.config')
  assert.ok(row, 'row config registration present')
  assert.equal(row.key, '@aiwayds/dsh-feishu#dsh-feishu')
  assert.equal(row.locale, 'dshFeishuPanel')
  const main = registered.find(entry => entry.name === 'main')
  assert.ok(main, 'main panel registration present')
  assert.equal(main.key, 'dsh-feishu')
  assert.ok(ctx.recorded.slots.includes('plugins.row.config'))
  assert.ok(ctx.recorded.slots.includes('main'))
  // The row page and the standalone panel render the SAME page component.
  assert.equal(ctx.recorded.components['plugins.row.config'], ctx.recorded.components.main)
  const bundle = registered.find(entry => entry.name === 'plugins.bundle.config')
  assert.ok(bundle, 'bundle config registration present')
  assert.equal(bundle.key, '@aiwayds/dsh-feishu')
  assert.equal(bundle.locale, 'dshFeishuPanel')
  assert.ok(ctx.recorded.slots.includes('plugins.bundle.config'))
  assert.equal(ctx.recorded.components['plugins.bundle.config'], ctx.recorded.components.main)
  assert.equal(ctx.recorded.components['plugins.bundle.config'], ctx.recorded.components['plugins.row.config'])
  const bundleActions = bundle.inject()
  assert.equal(typeof bundleActions.formSource?.getSnapshot, 'function', 'bundle config injects formSource')
  assert.equal(typeof bundleActions.formSource?.subscribe, 'function', 'bundle config formSource is subscribable')
  assert.equal(typeof bundleActions.formSource?.mutate, 'function', 'bundle config formSource is writable')
  assert.notEqual(bundleActions.standalone, true, 'bundle config must NOT inject standalone')
})

test('client: plugins.bundle.config renders cleanly without props.form', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  await settle()
  const Page = ctx.recorded.components['plugins.bundle.config']
  const bundleActions = ctx.recorded.registrations.find((entry) => entry.name === 'plugins.bundle.config').inject()
  const tree = render(Page, {
    ...bundleActions,
    t: translatorOf(ctx),
    view: 'page',
    form: undefined,
  })
  await settle()
  const pages = collect(tree, (node) => node.type === 'div' && String(node.props?.className ?? '').startsWith('fsr-page'))
  assert.ok(pages.length >= 1, 'bundle config renders root page element')
  assert.ok(pages.every((n) => !n.props.className.includes('fsr-page-standalone')), 'bundle config must not use standalone scroll class')
  assert.ok(pages.every((n) => n.props['data-fsr-host'] === 'row'), 'bundle config uses row hostPath to hide duplicate title')
  const switches = collect(tree, (node) => node.props?.role === 'switch')
  assert.ok(switches.length >= 3, `expected switches from formSource when props.form is undefined, got ${switches.length}`)
  const round = switches.find((node) => node.props.id === 'fsr-f-roundButtons')
  assert.ok(round, 'roundButtons switch renders from formSource')
  assert.equal(round.props['aria-checked'], false)
  round.props.onClick()
  await settle()
  assert.ok((ctx.recorded.mutate ?? []).some(([ops]) => ops.some((op) => op.path[0] === 'roundButtons' && op.value === 'on')),
    `expected roundButtons write through formSource, got ${JSON.stringify(ctx.recorded.mutate)}`)
})

test('client: sidebar entry is always visible unless navbarEntry is hide', async () => {
  async function decide(navbarEntry, configured, statusFails = false) {
    const { captured } = loadClient()
    const ctx = fakeCtx({ statusFails })
    ctx.snapshot.value.navbarEntry = navbarEntry
    if (!statusFails) ctx.snapshot.value.__configured = configured
    const base = ctx.connection.rpc.call
    ctx.connection.rpc.call = async (...args) => {
      const envelope = await base(...args)
      if (args[1] === 'feishu/status' && envelope?.ok && envelope.value) {
        return { ...envelope, value: { ...envelope.value, configured } }
      }
      return envelope
    }
    captured.registrations[0].factory(sandbox_require()).apply(ctx)
    await settle()
    return ctx.recorded.registrations.find(entry => entry.name === 'sidebar.panellist')
  }
  const entry = await decide('show', true)
  assert.ok(entry, 'show always registers')
  assert.equal(entry.id, 'dsh-feishu')
  assert.equal(entry.order, 20)
  assert.equal(entry.locale, 'dshFeishuPanel')
  assert.equal(typeof entry.label, 'function')
  assert.ok(await decide('auto', true), 'auto registers even when configured')
  assert.ok(await decide('auto', false), 'auto registers when not configured')
  assert.equal(await decide('hide', false), undefined, 'hide never registers')
  assert.equal(await decide('hide', true), undefined, 'hide never registers')
  assert.ok(await decide('auto', true, true), 'status failure fails open')
})

test('client: a navbarEntry change at runtime flips the sidebar registration', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  ctx.snapshot.value.navbarEntry = 'show'
  captured.registrations[0].factory(sandbox_require()).apply(ctx)
  await settle()
  assert.equal(ctx.recorded.sidebarLive, 1, 'registered while show')
  // notify through the real subscription the page installed
  await ctx.formSource.mutate([{ op: 'set', path: ['navbarEntry'], value: 'hide' }], ctx.snapshot.revision)
  await settle()
  assert.equal(ctx.recorded.sidebarLive, 0, 'hidden after navbarEntry=hide')
  await ctx.formSource.mutate([{ op: 'set', path: ['navbarEntry'], value: 'auto' }], ctx.snapshot.revision)
  await settle()
  assert.equal(ctx.recorded.sidebarLive, 1, 're-registered after navbarEntry=auto')
})

test('client: apply() registers dictionaries, a stylesheet effect and the sidebar effect', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  captured.registrations[0].factory(sandbox_require()).apply(ctx)
  assert.deepEqual(ctx.recorded.locale, ['dshFeishuPanel'])
  assert.equal(ctx.recorded.effects.length, 3)
  assert.match(ctx.recorded.effects[1], /style|panel/)
  assert.match(ctx.recorded.effects[2], /sidebar/)
})

test('client: every config key has a label and an explanation in BOTH dictionaries', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  captured.registrations[0].factory(sandbox_require()).apply(ctx)
  const dict = ctx.recorded.dictionaries.dshFeishuPanel
  assert.ok(dict, 'dictionary registered')
  for (const key of CONFIG_KEYS) {
    for (const [lang, table] of [['zh', dict.zh], ['en', dict.en]]) {
      assert.equal(typeof table, 'object', `${lang} dictionary present`)
      assert.equal(typeof table[key], 'string', `${lang}: label for ${key}`)
      assert.notEqual(table[key], '', `${lang}: non-empty label for ${key}`)
      assert.equal(typeof table[`explain_${key}`], 'string', `${lang}: explanation for ${key}`)
      assert.notEqual(table[`explain_${key}`], '', `${lang}: non-empty explanation for ${key}`)
    }
  }
  // src/config.ts CONFIG_KEYS is 20 keys: 12 volatile + 6 identity + 2 plaintext.
  assert.equal(CONFIG_KEYS.length, 20)
})

test('client: the row action rpc hits /api + feishu/<endpoint> with an empty payload', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const actions = ctx.recorded.registrations[0].inject()
  ctx.recorded.rpc.length = 0
  const status = await actions.rpc('status')
  assert.equal(status.armed, true)
  assert.equal(ctx.recorded.rpc.length, 1)
  assert.equal(ctx.recorded.rpc[0][0], '/api')
  assert.equal(ctx.recorded.rpc[0][1], 'feishu/status')
  assert.equal(typeof ctx.recorded.rpc[0][2], 'object')
  assert.equal(Object.keys(ctx.recorded.rpc[0][2]).length, 0, 'payload is empty')
})

test('client: the injected rpc serves feishu/upgrade with { action: check }', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  captured.registrations[0].factory(sandbox_require()).apply(ctx)
  const actions = ctx.recorded.registrations[0].inject()
  ctx.recorded.rpc.length = 0
  const result = await actions.rpc('upgrade', { action: 'check' })
  assert.equal(result.updateAvailable, true)
  assert.equal(ctx.recorded.rpc.length, 1)
  assert.equal(ctx.recorded.rpc[0][1], 'feishu/upgrade')
  assert.deepEqual(ctx.recorded.rpc[0][2], { action: 'check' })
})

test('client: the row action rpc throws on an ok:false envelope', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  ctx.connection.rpc.call = async () => ({ ok: false, error: { message: 'bot is dormant' } })
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const actions = ctx.recorded.registrations[0].inject()
  await assert.rejects(() => actions.rpc('unbind'), /bot is dormant/)
})

test('client: credential actions ride ctx.remote.credentials and read configured booleans', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const actions = ctx.recorded.registrations[0].inject()
  const state = await actions.describe('DSH_FEISHU_APP_ID')
  assert.equal(state.configured, true)
  assert.equal(state.writable, true)
  await actions.setKey('DSH_FEISHU_APP_SECRET', 'topsecret')
  await actions.clearKey('DSH_FEISHU_APP_ID')
  assert.deepEqual(ctx.recorded.credentials, [
    ['describe', 'DSH_FEISHU_APP_ID'],
    ['set', 'DSH_FEISHU_APP_SECRET', 'topsecret'],
    ['unset', 'DSH_FEISHU_APP_ID'],
  ])
})

test('client: view=summary returns a STRING, not an element', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const RowPage = ctx.recorded.components['plugins.row.config']
  assert.equal(typeof RowPage, 'function')
  const summary = RowPage({ t: (key) => key, view: 'summary', actions: {} })
  assert.equal(typeof summary, 'string', 'summary view must be a string')
})

test('client: a missing form renders the degraded page without throwing', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const component = ctx.recorded.components['plugins.row.config']
  assert.notEqual(component, undefined, 'registration must expose the page component')
  const element = component({ t: (key) => key, view: 'page', form: undefined, actions: { rpc: async () => ({}) } })
  assert.notEqual(element, null)
  assert.notEqual(element, undefined)
})

test('client: the rendered page carries role=switch controls with aria-checked', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const { api, render } = makeReact()
  const factoryResult = captured.registrations[0].factory(() => api)
  factoryResult.apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const tree = render(Page, {
    t: translatorOf(ctx),
    view: 'page',
    rpc: actions.rpc,
    describe: actions.describe,
    setKey: actions.setKey,
    clearKey: actions.clearKey,
    formSource: ctx.formSource,
  })
  await settle()
  const switches = collect(tree, (node) => node.props !== undefined && node.props.role === 'switch')
  assert.ok(switches.length >= 3, `expected askRace/askRouterTakeover/mode switches, got ${switches.length}`)
  for (const node of switches) {
    assert.equal(node.type, 'button')
    assert.equal(typeof node.props['aria-checked'], 'boolean', 'aria-checked must be a boolean')
    const label = textOf(node)
    assert.ok(label === '开' || label === '关', `switch shows visible on/off text, got ${label}`)
  }
  const checked = switches.map((node) => node.props['aria-checked'])
  assert.ok(checked.includes(true) && checked.includes(false), 'both states render')
})

test('client: page colours use theme tokens the host defines, so dark mode stays readable', () => {
  assert.doesNotMatch(source, /--dsw-alias-border-secondary/, 'the host defines no such token; its fallback is invisible on a dark page')
  assert.match(source, /var\(--dsw-alias-border-l2,/, 'cards and rows use the border-l2 token the host defines')
  assert.match(source, /var\(--dsw-alias-border-l3,/, 'controls and badges use the border-l3 token the host defines')
  const ruleBodies = (name) => [...source.matchAll(new RegExp(`\\.${name}\\{([^}]*)\\}`, 'g'))].map((m) => m[1])
  const colorDecls = (name) => {
    const decls = ruleBodies(name)
      .flatMap((body) => body.split(';'))
      .map((decl) => decl.trim())
      .filter((decl) => decl.startsWith('color:'))
    assert.ok(decls.length > 0, `.${name} declares a colour`)
    return decls
  }
  assert.ok(colorDecls('fsr-btn-primary').some((decl) => decl.startsWith('color:var(--dsw-alias-label-primary-foreground,')), 'brand-primary is near-white in dark mode')
  for (const [name, token] of [['fsr-ok', '--dsw-alias-state-success-primary'], ['fsr-err', '--dsw-alias-state-error-primary']]) {
    for (const decl of colorDecls(name)) {
      assert.match(decl, /^color:color-mix\(in srgb,/, `.${name} mixes its state colour for contrast`)
      assert.ok(decl.includes(token), `.${name} derives from ${token}`)
      assert.ok(decl.includes('--dsw-alias-label-primary'), `.${name} mixes in the host label colour`)
    }
  }
})

test('client: standalone main panel gets the bounded-scroll class; Plugins row does not', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const { api, render } = makeReact()
  const factoryResult = captured.registrations[0].factory(() => api)
  factoryResult.apply(ctx)
  await settle()
  const Page = ctx.recorded.components.main
  const mainActions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const rowActions = ctx.recorded.registrations.find((entry) => entry.name === 'plugins.row.config').inject()
  assert.equal(mainActions.standalone, true, 'main panel injects standalone=true')
  assert.notEqual(rowActions.standalone, true, 'row config must NOT inject standalone')
  assert.match(source, /\.fsr-page-standalone\{[^}]*overflow-y:auto/, 'CSS rule exists')
  assert.match(source, /\.fsr-page-standalone>\*\{flex-shrink:0\}/, 'children do not shrink')

  const renderPage = (actions) => {
    const tree = render(Page, {
      t: translatorOf(ctx), view: 'page',
      rpc: actions.rpc, describe: actions.describe,
      setKey: actions.setKey, clearKey: actions.clearKey,
      formSource: ctx.formSource, ...('standalone' in actions ? { standalone: actions.standalone } : {}),
    })
    return collect(tree, (node) => node.type === 'div' && String(node.props?.className ?? '').startsWith('fsr-page'))
  }
  await settle()
  const standalonePages = renderPage(mainActions)
  assert.ok(standalonePages.length >= 1)
  assert.ok(standalonePages.every((n) => n.props.className.includes('fsr-page-standalone')), 'standalone page carries the scroll class')
  const rowPages = renderPage(rowActions)
  assert.ok(rowPages.every((n) => !n.props.className.includes('fsr-page-standalone')), 'row page stays plain')
})

test('client: the page calls feishu/upgrade once on mount and shows the upgrade chip', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  ctx.recorded.rpc.length = 0
  const tree = render(Page, {
    t: translatorOf(ctx),
    view: 'page',
    rpc: actions.rpc,
    formSource: ctx.formSource,
  })
  await settle()
  const checks = ctx.recorded.rpc.filter(([, method]) => method === 'feishu/upgrade')
  assert.equal(checks.length, 1, 'exactly one automatic check on mount')
  assert.deepEqual(JSON.parse(JSON.stringify(checks[0][2])), { action: 'check' })
  const rerendered = render(Page, {
    t: translatorOf(ctx),
    view: 'page',
    rpc: actions.rpc,
    formSource: ctx.formSource,
  })
  await settle()
  const text = textOf(rerendered)
  assert.match(text, /0\.22\.0/)
  assert.match(text, /0\.23\.0/)
  assert.match(text, /v0\.22\.0 → v0\.23\.0/)
  const upgradeButtons = collect(rerendered, (node) => node.type === 'button' && textOf(node).includes('升级'))
  assert.ok(upgradeButtons.length >= 1, 'an upgrade control is rendered')
})

/** Mount the page, click Upgrade then Confirm, and return the settled tree. */
async function runUpgradeThroughUi(options) {
  const { captured } = loadClient()
  const ctx = fakeCtx(options)
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const props = {
    t: translatorOf(ctx), view: 'page', rpc: actions.rpc,
    currentLocale: actions.currentLocale, formSource: ctx.formSource,
  }
  let tree = render(Page, props)
  await settle(5)
  tree = render(Page, props)
  const upgradeButton = collect(tree, (node) => node.type === 'button' && textOf(node) === '升级')[0]
  assert.ok(upgradeButton, 'an upgrade button is rendered')
  upgradeButton.props.onClick()
  tree = render(Page, props)
  const confirmButton = collect(tree, (node) => node.type === 'button' && textOf(node) === '确认升级')[0]
  assert.ok(confirmButton, 'a confirm button is rendered')
  confirmButton.props.onClick()
  await settle(5)
  tree = render(Page, props)
  return { ctx, tree }
}

test('client: confirming the upgrade sends one run request and the upgrading button is aria-disabled', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const baseCall = ctx.connection.rpc.call
  const runs = []
  ctx.connection.rpc.call = async (api, method, payload) => {
    if (method === 'feishu/upgrade' && payload?.action === 'run') {
      runs.push(payload)
      await gate
    }
    return baseCall(api, method, payload)
  }
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const props = {
    t: translatorOf(ctx), view: 'page', rpc: actions.rpc,
    currentLocale: actions.currentLocale, formSource: ctx.formSource,
  }
  let tree = render(Page, props)
  await settle(5)
  tree = render(Page, props)
  const upgradeButton = collect(tree, (node) => node.type === 'button' && textOf(node) === '升级')[0]
  assert.ok(upgradeButton, 'an upgrade button is rendered')
  upgradeButton.props.onClick()
  tree = render(Page, props)
  const confirmButton = collect(tree, (node) => node.type === 'button' && textOf(node) === '确认升级')[0]
  assert.ok(confirmButton, 'a confirm button is rendered')
  confirmButton.props.onClick()
  await settle(5)
  tree = render(Page, props)
  const upgradingButtons = collect(tree, (node) => node.type === 'button' && textOf(node) === '升级中…')
  assert.equal(upgradingButtons.length, 1, 'the confirm button shows the upgrading label')
  assert.equal(upgradingButtons[0].props['data-fsr-focus'], 'upgrade-confirm', 'the confirm button stays mounted')
  assert.equal(upgradingButtons[0].props['aria-disabled'], 'true')
  upgradingButtons[0].props.onClick()
  await settle(5)
  assert.equal(runs.length, 1, 'a second click does not send another request')
  assert.deepEqual(JSON.parse(JSON.stringify(runs[0])), { action: 'run', target: '0.23.0', locale: 'zh' })
  release()
  await settle(5)
  const runCalls = ctx.recorded.rpc.filter(([, method, payload]) => method === 'feishu/upgrade' && payload?.action === 'run')
  assert.equal(runCalls.length, 1, 'exactly one run request')
})

test('client: an applied upgrade shows the applied outcome copy', async () => {
  const { tree } = await runUpgradeThroughUi({ upgradeRun: { version: '0.23.0', application: 'applied' } })
  assert.ok(textOf(tree).includes('已升级到 0.23.0，已生效'), `expected applied copy, got ${textOf(tree)}`)
})

test('client: a restart-required upgrade shows the restart outcome copy', async () => {
  const { tree } = await runUpgradeThroughUi({ upgradeRun: { version: '0.23.0', application: 'restart-required' } })
  assert.ok(textOf(tree).includes('已升级到 0.23.0，重启 dsh 后生效'), `expected restart copy, got ${textOf(tree)}`)
})

test('client: an upgrade failure shows the server message verbatim (no plugin manager)', async () => {
  const message = '当前宿主没有提供插件管理器，请到插件页升级'
  const { tree } = await runUpgradeThroughUi({
    upgradeRunError: { code: 'host_manager_unavailable', message, details: {} },
  })
  assert.ok(textOf(tree).includes(message), `expected server message, got ${textOf(tree)}`)
})

test('client: an upgrade failure shows the server message verbatim (plugin disabled)', async () => {
  const message = '升级在停用旧版本时失败，插件已被停用。请到插件页重新启用或重新安装。原因：fake deactivate error'
  const { tree } = await runUpgradeThroughUi({
    upgradeRunError: { code: 'upgrade_failed', message, details: {} },
  })
  assert.ok(textOf(tree).includes('插件已被停用。请到插件页重新启用'), `expected disabled-plugin message, got ${textOf(tree)}`)
  assert.ok(textOf(tree).includes(message), 'the full server message is shown verbatim')
})

test('client: upgrade outcome dictionary keys exist and are non-empty in zh and en', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  captured.registrations[0].factory(sandbox_require()).apply(ctx)
  const dict = ctx.recorded.dictionaries.dshFeishuPanel
  for (const key of ['upgrading', 'upgraded', 'upgradedApplied', 'upgradeConfirmPrompt']) {
    for (const lang of ['zh', 'en']) {
      assert.equal(typeof dict[lang][key], 'string', `${lang}.${key} is a string`)
      assert.notEqual(dict[lang][key].trim(), '', `${lang}.${key} is non-empty`)
    }
  }
  assert.equal(dict.zh.upgradeConfirmPrompt, '升级到 {version}？')
  assert.equal(dict.en.upgradeConfirmPrompt, 'Upgrade to {version}?')
})

test('client: upgrade run payload carries the active interface locale', async () => {
  const zh = await runUpgradeThroughUi({})
  const zhRun = zh.ctx.recorded.rpc.find(([, method, payload]) => method === 'feishu/upgrade' && payload?.action === 'run')
  assert.equal(zhRun[2].locale, 'zh', 'zh interface sends zh')

  const en = await runUpgradeThroughUi({ locale: 'en' })
  const enRun = en.ctx.recorded.rpc.find(([, method, payload]) => method === 'feishu/upgrade' && payload?.action === 'run')
  assert.equal(enRun[2].locale, 'en', 'en interface sends en')

  const other = await runUpgradeThroughUi({ locale: 'ja' })
  const otherRun = other.ctx.recorded.rpc.find(([, method, payload]) => method === 'feishu/upgrade' && payload?.action === 'run')
  assert.equal(otherRun[2].locale, 'en', 'unsupported interface locales fall back to en')
})

test('client: an upgrade failure shows the server message without a duplicated prefix', async () => {
  const message = '当前宿主没有提供插件管理器，请到插件页升级'
  const { tree } = await runUpgradeThroughUi({
    upgradeRunError: { code: 'host_manager_unavailable', message, details: {} },
  })
  const text = textOf(tree)
  assert.ok(text.includes(message), `expected server message, got ${text}`)
  assert.equal(text.includes('升级失败：'), false, 'no duplicated upgrade failure prefix')
})

test('client: the upgrade confirmation prompt names the target version', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const props = {
    t: translatorOf(ctx), view: 'page', rpc: actions.rpc,
    currentLocale: actions.currentLocale, formSource: ctx.formSource,
  }
  let tree = render(Page, props)
  await settle(5)
  tree = render(Page, props)
  const upgradeButton = collect(tree, (node) => node.type === 'button' && textOf(node) === '升级')[0]
  assert.ok(upgradeButton, 'an upgrade button is rendered')
  upgradeButton.props.onClick()
  tree = render(Page, props)
  assert.ok(textOf(tree).includes('升级到 0.23.0？'), `expected confirmation prompt, got ${textOf(tree)}`)
})

test('client: a status payload without connection degrades to one line and never throws', async () => {
  const { captured } = loadClient()
  const status = { ...STATUS_VALUE }
  delete status.connection
  const ctx = fakeCtx({ status })
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const tree = render(Page, {
    t: translatorOf(ctx),
    view: 'page',
    rpc: actions.rpc,
    formSource: ctx.formSource,
  })
  await settle()
  assert.notEqual(tree, null)
  assert.match(textOf(tree), /连接状态/)
})

test('client: the connection card renders state, attempts and last error', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx({
    status: {
      ...STATUS_VALUE,
      connection: { state: 'reconnecting', reconnectAttempts: 4, lastError: 'socket hang up', nextConnectTime: 1700000005000, since: 1700000000000 },
    },
  })
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const tree = render(Page, { t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: ctx.formSource })
  await settle()
  const text = textOf(render(Page, { t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: ctx.formSource }))
  assert.match(text, /重连中/)
  assert.match(text, /4/)
  assert.match(text, /socket hang up/)
})

test('client: an identity write goes through feishu/config/write and shows feedback', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const props = () => ({ t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: ctx.formSource })
  const tree = render(Page, props())
  await settle()
  // Flip the mode switch (the identity row labelled with the `mode` label).
  const modeLabel = translatorOf(ctx)('mode')
  const row = collect(tree, (node) => node.props?.className === 'fsr-row' && textOf(node).includes(modeLabel))[0]
  assert.ok(row, 'the mode row renders')
  const modeSwitch = collect(row, (node) => node.props?.role === 'switch')[0]
  assert.ok(modeSwitch, 'the mode row renders a switch')
  assert.equal(modeSwitch.props['aria-checked'], true)
  modeSwitch.props.onClick()
  await settle()
  assert.ok(
    (ctx.recorded.writes ?? []).some((payload) => payload?.key === 'mode' && payload?.value === 'off'),
    `expected a mode write, got ${JSON.stringify(ctx.recorded.writes)}`,
  )
  const after = render(Page, props())
  assert.match(textOf(after), /已保存/)
})

test('client: identity values come from status when the form projects only volatile keys', async () => {
  const { captured } = loadClient()
  // Real dsh-settings projects ONLY volatile fields; identity keys are absent.
  const volatileOnly = {
    ...STATUS_VALUE,
    mode: 'off',
    domain: 'lark',
    operators: { config: ['ou_from_status'], paired: [], env: [], effective: ['ou_from_status'] },
    credentials: { ...STATUS_VALUE.credentials, appIdRef: 'FROM_STATUS_ID', appSecretRef: 'FROM_STATUS_SECRET' },
  }
  const snapshot = {
    value: { statusIntervalMs: 5000, askRace: true, navbarEntry: 'show', roundButtons: 'off' },
    status: 'ready', revision: 3, writable: true,
  }
  const ctx = fakeCtx({ status: volatileOnly, formSnapshot: snapshot })
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  render(Page, { t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: actions.formSource })
  await settle(6)
  const text = textOf(render(Page, { t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: actions.formSource }))
  assert.match(text, /Lark/, 'domain from status')
  assert.match(text, /FROM_STATUS_ID/)
  assert.match(text, /FROM_STATUS_SECRET/)
  const switches = collect(render(Page, { t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: actions.formSource }), (node) => node.props?.role === 'switch')
  assert.ok(switches.length >= 1)
})

test('client: roundButtons renders as an on/off switch and writes through configForms', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx({ formSnapshot: {
    value: {
      statusIntervalMs: 5000, roundButtons: 'off', askRace: true, askRouterTakeover: false,
      navbarEntry: 'show', bodySegmentChars: 3500, resumeListStyle: 'auto',
      btwContextMessages: 6, backgroundPush: 'off', toolDetail: 'off',
    },
    status: 'ready', revision: 4, writable: true,
  } })
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const tree = render(Page, { t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: actions.formSource })
  await settle()
  const switches = collect(tree, (node) => node.props?.role === 'switch')
  const round = switches.find((node) => node.props['aria-checked'] === false && textOf(node) === '关')
  assert.ok(round, 'roundButtons switch renders Off')
  round.props.onClick()
  await settle()
  assert.ok((ctx.recorded.mutate ?? []).some(([ops]) => ops.some((op) => op.path[0] === 'roundButtons' && op.value === 'on')),
    `expected roundButtons write, got ${JSON.stringify(ctx.recorded.mutate)}`)
})

test('client: source carries the rpc endpoints and the /api prefix', () => {
  assert.ok(source.includes("'/api'"), 'the /api namespace literal')
  assert.ok(source.includes('feishu/status') || source.includes('`${RPC_NAMESPACE}/'), 'status endpoint via namespace')
  assert.ok(source.includes("RPC_NAMESPACE = 'feishu'"), 'namespace is feishu')
  for (const endpoint of ['status', 'unbind', 'reconnect', 'config/write', 'upgrade']) {
    assert.ok(
      source.includes(`'${endpoint}'`),
      `endpoint ${endpoint} must appear as a call site`,
    )
  }
  assert.ok(source.includes("action: 'check'"), 'upgrade check action')
  assert.ok(source.includes("action: 'run'"), 'upgrade run action')
})

test('client: source references all nine hot keys and the identity keys', () => {
  for (const key of HOT_KEYS) {
    assert.ok(source.includes(`'${key}'`), `hot key ${key} must appear in the form`)
  }
  for (const key of IDENTITY_KEYS) {
    assert.ok(source.includes(`'${key}'`), `identity key ${key} must appear`)
  }
})

test('client: source requires no Harness Client package', () => {
  assert.equal(source.includes("require('@deepseek-ai/dsh-client-ui-primitives')"), false)
})

test('client: source is a classic script (no top-level import/export)', () => {
  assert.equal(/^\s*import\s/m.test(source), false, 'no import statement')
  assert.equal(/^\s*export\s/m.test(source), false, 'no export statement')
})

test('client: the row key constant matches package#row-id', () => {
  assert.ok(source.includes(`'${'@aiwayds/dsh-feishu'}#dsh-feishu'`) || source.includes('ROW_KEY = `${PACKAGE}#dsh-feishu`'), 'row key derivation present')
})
