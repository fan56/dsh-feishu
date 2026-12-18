import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src/client.js')
const source = await readFile(SRC, 'utf8')

const HOT_KEYS = [
  'navbarEntry', 'statusIntervalMs', 'bodySegmentChars', 'resumeListStyle', 'btwContextMessages',
  'backgroundPush', 'roundButtons', 'toolDetail', 'askRace', 'askRouterTakeover',
  'foreignAskAnswer', 'askTimeoutMs',
]
const IDENTITY_KEYS = ['mode', 'domain', 'stateScope', 'operators', 'appIdRef', 'appSecretRef']
const NEW_KEYS = [
  'tab_status', 'tab_volatile', 'tab_identity', 'tab_credentials', 'tabsLabel', 'lastUpdated',
  'metricArmed', 'metricConfigured', 'statePathRow', 'sectionVersion', 'updateStatusRow',
  'emptyStatusTitle', 'emptyStatusBody', 'reload', 'credentialsReadOnlyHint',
  'cardNoteVolatile', 'cardNoteIdentity', 'identityNotice', 'credUnavailable', 'credReadOnly',
]

function makeReact() {
  const instances = new Map()
  const effects = new Map()
  let pending = []
  let currentPath = ''
  let hookIndex = 0
  let dirty = false
  const slotsOf = (p) => {
    let arr = instances.get(p)
    if (arr === undefined) { arr = []; instances.set(p, arr) }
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
    return { type: node.type, props: node.props, children: renderNode(node.props.children, `${pathKey}/c`) }
  }
  function flushEffects() {
    const batch = pending
    pending = []
    for (const entry of batch) {
      const stored = effects.get(entry.path)
      const deps = entry.deps
      const changed = stored === undefined || stored.deps === undefined || deps === undefined ||
        stored.deps.length !== deps.length ||
        deps.some((value, index) => !Object.is(value, stored.deps[index]))
      if (!changed) continue
      if (stored !== undefined && typeof stored.cleanup === 'function') stored.cleanup()
      const cleanup = entry.fn()
      effects.set(entry.path, { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined })
    }
  }
  function render(root, props, onTree) {
    const element = typeof root === 'function' ? api.createElement(root, props ?? {}) : root
    let tree = null
    for (let pass = 0; pass < 6; pass += 1) {
      dirty = false
      tree = renderNode(element, 'root')
      if (typeof onTree === 'function') onTree(tree)
      flushEffects()
      if (!dirty) break
    }
    return tree
  }
  return { api, render }
}

function loadClient() {
  const captured = { registrations: [] }
  const sandbox = { console, setTimeout, clearTimeout }
  sandbox.globalThis = sandbox
  sandbox.__ModuleLoader__ = { load(definition) { captured.registrations.push(definition) } }
  sandbox.require = (id) => {
    if (id !== 'react') throw new Error(`unexpected require: ${id}`)
    return {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useEffect: () => {},
      useRef: (init) => ({ current: init }),
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
    }
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  return { sandbox, captured }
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

function fakeCtx(options = {}) {
  const recorded = {
    slots: [], locale: [], rpc: [], credentials: [], effects: [], registrations: [], dictionaries: {}, components: {},
  }
  const listeners = new Set()
  const snapshot = options.formSnapshot ?? {
    value: {
      statusIntervalMs: 5000, bodySegmentChars: 3500, resumeListStyle: 'auto', btwContextMessages: 6,
      backgroundPush: 'off', roundButtons: 'off', toolDetail: 'off', askRace: true,
      askRouterTakeover: false, navbarEntry: 'show', mode: 'on', domain: 'feishu',
      stateScope: 'shared', operators: ['ou_1'], appIdRef: 'DSH_FEISHU_APP_ID',
      appSecretRef: 'DSH_FEISHU_APP_SECRET', appId: '', appSecret: '',
    },
    status: 'ready', revision: 7, writable: true,
  }
  const formSource = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    mutate: async (ops, revision) => {
      recorded.mutate = recorded.mutate ?? []
      recorded.mutate.push([ops, revision])
      if (revision !== snapshot.revision) return false
      for (const op of ops) if (op.op === 'set') snapshot.value[op.path[0]] = op.value
      snapshot.revision += 1
      for (const listener of listeners) listener(snapshot)
      return true
    },
  }
  const ctx = {
    recorded,
    formSource,
    snapshot,
    locale: {
      register: (ns, dict) => { recorded.locale.push(ns); recorded.dictionaries[ns] = dict; return () => {} },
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
          return result
        }
      },
      register: (options2, component) => {
        recorded.registrations.push(options2)
        recorded.components[options2.name] = component
        return component
      },
    },
    remote: {
      credentials: {
        describe: async (refs) => {
          recorded.credentials.push(['describe', ...refs])
          if (options.credentialsUnavailable === true) throw new Error('credential service unavailable')
          const writable = options.credentialsReadOnly === true ? false : true
          return { ok: true, value: Object.fromEntries(refs.map((ref) => [ref, { configured: true, writable }])) }
        },
        set: async (ref, value) => { recorded.credentials.push(['set', ref, value]); return { ok: true } },
        unset: async (ref) => { recorded.credentials.push(['unset', ref]); return { ok: true } },
      },
    },
    connection: {
      rpc: {
        call: async (api, method, payload) => {
          recorded.rpc.push([api, method, payload])
          if (options.statusFails === true) throw new Error('status down')
          if (method === 'feishu/status') return { ok: true, value: options.status ?? STATUS_VALUE }
          if (method === 'feishu/upgrade') {
            if (payload?.action === 'run') return { ok: true, value: options.upgradeRun ?? { version: payload.target } }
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

function translatorOf(ctx) {
  const dict = (ctx.recorded.dictionaries.dshFeishuPanel ?? {}).zh ?? {}
  return (key, args) => {
    let out = String(dict[key] ?? key)
    for (const [k, v] of Object.entries(args ?? {})) out = out.replaceAll(`{${k}}`, String(v))
    return out
  }
}

function collect(node, predicate, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const child of node) collect(child, predicate, out); return out }
  if (typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  collect(node.children, predicate, out)
  return out
}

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

async function settle(rounds = 4) {
  for (let index = 0; index < rounds; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

async function mount(options = {}) {
  const { sandbox, captured } = loadClient()
  if (options.document !== undefined) sandbox.document = options.document
  const ctx = fakeCtx(options)
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const props = () => ({
    t: translatorOf(ctx), view: 'page', rpc: options.omitRpc === true ? undefined : actions.rpc,
    describe: actions.describe, setKey: actions.setKey, clearKey: actions.clearKey,
    formSource: ctx.formSource, standalone: options.standalone !== false,
  })
  const renderDoc = () => render(Page, props(), (rendered) => {
    if (options.document !== undefined && typeof options.document.sync === 'function') options.document.sync(rendered)
  })
  const first = renderDoc()
  await settle()
  const tree = renderDoc()
  return { sandbox, ctx, Page, render, props, renderDoc, first, tree, actions }
}

function fakeDocument() {
  const focused = []
  const keys = new Map()
  let active = null
  let misses = 0
  const makeEl = (key) => ({
    disabled: keys.get(key) === true,
    closest: () => null,
    focus: (opts) => { active = key; focused.push([key, opts]) },
  })
  function walk(node, hidden) {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { for (const child of node) walk(child, hidden); return }
    if (typeof node !== 'object') return
    const nextHidden = hidden || node.props?.hidden === true
    if (!nextHidden && typeof node.props?.['data-fsr-focus'] === 'string') {
      keys.set(node.props['data-fsr-focus'], node.props.disabled === true)
    }
    walk(node.children, nextHidden)
  }
  return {
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { append() {} },
    sync(tree) {
      keys.clear()
      walk(tree, false)
    },
    querySelector: (selector) => {
      const match = /\[data-fsr-focus="([^"]+)"\]/.exec(selector)
      if (!match) return null
      if (!keys.has(match[1])) { misses += 1; return null }
      return makeEl(match[1])
    },
    get activeElement() { return active },
    focused,
    get misses() { return misses },
  }
}

test('redesign: four tabs, aria wiring and hidden panels follow the active tab', async () => {
  const { tree } = await mount()
  const tabs = collect(tree, (node) => node.props?.role === 'tab')
  assert.equal(tabs.length, 4)
  assert.deepEqual(tabs.map((node) => node.props.id), ['fsr-tab-status', 'fsr-tab-volatile', 'fsr-tab-identity', 'fsr-tab-credentials'])
  for (const tab of tabs) {
    const panelId = tab.props['aria-controls']
    const panels = collect(tree, (node) => node.props?.role === 'tabpanel' && node.props.id === panelId)
    assert.equal(panels.length, 1, `${panelId} exists`)
  }
  assert.equal(tabs[0].props['aria-selected'], true)
  assert.equal(tabs[0].props.tabIndex, 0)
  for (const tab of tabs.slice(1)) {
    assert.equal(tab.props['aria-selected'], false)
    assert.equal(tab.props.tabIndex, -1)
  }
  const panels = collect(tree, (node) => node.props?.role === 'tabpanel')
  assert.equal(panels.length, 4)
  assert.equal(panels[0].props.hidden, false)
  assert.ok(panels.slice(1).every((panel) => panel.props.hidden === true))
})

test('redesign: volatile owns 12 fields, identity owns 6, and no plaintext readonly inputs render', async () => {
  const { tree, ctx } = await mount()
  const volatile = collect(tree, (node) => node.props?.id === 'fsr-panel-volatile')[0]
  const identity = collect(tree, (node) => node.props?.id === 'fsr-panel-identity')[0]
  const vFields = collect(volatile, (node) => typeof node.props?.['data-fsr-field'] === 'string').map((node) => node.props['data-fsr-field'])
  const iFields = collect(identity, (node) => typeof node.props?.['data-fsr-field'] === 'string').map((node) => node.props['data-fsr-field'])
  assert.deepEqual(vFields, HOT_KEYS)
  assert.deepEqual(iFields, IDENTITY_KEYS)
  const readOnlyInputs = collect(tree, (node) => node.type === 'input' && node.props?.readOnly === true)
  assert.equal(readOnlyInputs.length, 0, 'plaintext read-only inputs must not render')
  const text = textOf(tree)
  assert.equal(text.includes(translatorOf(ctx)('readonlyWarning')), false)
  assert.equal(text.includes(translatorOf(ctx)('readonlyValue')), false)
  assert.equal(text.includes(translatorOf(ctx)('groupReadOnly')), false)
})

test('redesign: clicking a tab flips aria-selected/hidden and keeps row drafts', async () => {
  const { tree, render, Page, props } = await mount()
  let current = tree
  const tab = (id) => collect(current, (node) => node.props?.id === `fsr-tab-${id}`)[0]
  const textarea = () => collect(current, (node) => node.type === 'textarea' && node.props?.id === 'fsr-f-operators')[0]
  textarea().props.onChange({ currentTarget: { value: 'ou_typed' } })
  current = render(Page, props())
  assert.equal(textarea().props.value, 'ou_typed')
  tab('identity').props.onClick()
  current = render(Page, props())
  assert.equal(tab('identity').props['aria-selected'], true)
  assert.equal(tab('status').props['aria-selected'], false)
  assert.equal(collect(current, (node) => node.props?.id === 'fsr-panel-status')[0].props.hidden, true)
  assert.equal(collect(current, (node) => node.props?.id === 'fsr-panel-identity')[0].props.hidden, false)
  tab('status').props.onClick()
  current = render(Page, props())
  tab('identity').props.onClick()
  current = render(Page, props())
  assert.equal(textarea().props.value, 'ou_typed', 'draft survives tab switches')
})

test('redesign: arrow, home and end keys move the active tab with wrap-around', async () => {
  const { tree, render, Page, props } = await mount()
  let current = tree
  const tab = (id) => collect(current, (node) => node.props?.id === `fsr-tab-${id}`)[0]
  const key = (id, name) => { tab(id).props.onKeyDown({ key: name, preventDefault() {} }) }
  key('status', 'ArrowRight')
  current = render(Page, props())
  assert.equal(tab('volatile').props['aria-selected'], true)
  tab('credentials').props.onClick()
  current = render(Page, props())
  assert.equal(tab('credentials').props['aria-selected'], true)
  key('credentials', 'Home')
  current = render(Page, props())
  assert.equal(tab('status').props['aria-selected'], true)
  key('status', 'End')
  current = render(Page, props())
  assert.equal(tab('credentials').props['aria-selected'], true)
  tab('status').props.onClick()
  current = render(Page, props())
  key('status', 'ArrowLeft')
  current = render(Page, props())
  assert.equal(tab('credentials').props['aria-selected'], true)
})

test('redesign: host path markers distinguish main from row and the row hides the title via CSS', async () => {
  const { tree, render, Page, props } = await mount()
  const roots = collect(tree, (node) => node.type === 'div' && String(node.props?.className ?? '').startsWith('fsr-page'))
  assert.equal(roots.length, 1)
  assert.equal(roots[0].props['data-fsr-host'], 'main')
  assert.ok(roots[0].props.className.includes('fsr-page-standalone'))
  const rowProps = () => { const next = props(); delete next.standalone; return next }
  const rowTree = render(Page, rowProps())
  const rowRoots = collect(rowTree, (node) => node.type === 'div' && String(node.props?.className ?? '').startsWith('fsr-page'))
  assert.equal(rowRoots[0].props['data-fsr-host'], 'row')
  assert.equal(rowRoots[0].props.className.includes('fsr-page-standalone'), false)
  assert.ok(source.includes('.fsr-page[data-fsr-host="row"] .fsr-title-block{display:none}'))
})

test('redesign: stylesheet hygiene keeps prototype mechanisms out and container/darwin rules in', () => {
  for (const banned of ['data-theme', 'themeToggle', 'demo-', 'data-zcode-design', '演示数据']) {
    assert.equal(source.includes(banned), false, `must not carry prototype-only ${banned}`)
  }
  assert.ok(source.includes('container-type:inline-size'))
  assert.ok(source.includes('@container fsr-panel'))
  assert.ok(source.includes('@container fsr-topbar'))
  assert.ok(source.includes("html[data-platform='darwin']"))
  assert.ok(source.includes('--dsh-frame-top-clearance'))
  assert.match(source, /\.fsr-page-standalone\{[^}]*overflow-y:auto/)
  assert.ok(source.includes('.fsr-page-standalone>*{flex-shrink:0}'))
  const css = /const CSS = `([\s\S]*?)`/.exec(source)[1]
  const scrollPad = 'calc(var(--fsr-top-clearance) + var(--fsr-topbar-h) + 8px)'
  assert.ok(css.includes(`scroll-padding-top:${scrollPad}`), 'scroll padding accounts for clearance + measured topbar height')
  assert.ok(css.includes(`scroll-margin-top:${scrollPad}`), 'scroll margin accounts for clearance + measured topbar height')
  assert.ok(css.includes("html[data-platform='darwin'] .fsr-page{--fsr-top-clearance:var(--dsh-frame-top-clearance,0px)}"), 'clearance is darwin-gated once')
  assert.ok(css.includes('.fsr-page-standalone .fsr-topbar{padding-top:var(--fsr-top-clearance)}'), 'topbar padding shares the same clearance')
  assert.ok(css.includes('--fsr-topbar-h:60px'), 'single-line topbar fallback')
  assert.ok(css.includes('--fsr-topbar-h:86px'), 'two-line narrow topbar fallback')
  assert.ok(source.includes('new ResizeObserver'), 'topbar height is measured with ResizeObserver')
  assert.ok(source.includes("root.style.setProperty('--fsr-topbar-h'"), 'measured height is written to the root token')
  assert.equal(css.includes('border-radius:var(--fsr-r-sm)}\n'), false)
  assert.ok(source.includes('.fsr-page :focus-visible{outline:2px solid var(--fsr-focus);outline-offset:2px}'), 'focus ring does not override input radius')
})

test('redesign: component rules hold no bare colour literals outside token blocks and host fallbacks', () => {
  const match = /const CSS = `([\s\S]*?)`/.exec(source)
  assert.ok(match, 'CSS template exists')
  let css = match[1]
  css = css.replace(/\.fsr-page\{[\s\S]*?\n\}/, '')
  css = css.replace(/body\[data-ds-dark-theme\] \.fsr-page\{[\s\S]*?\n\}/, '')
  css = css.replace(/var\(--dsw-[a-z0-9-]+,\s*(?:#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))\)/g, '')
  const bare = [...css.matchAll(/(#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\))/g)].map((m) => m[0])
  assert.deepEqual(bare, [], `unexpected bare colour literals: ${bare.join(', ')}`)
})

test('redesign: zh and en dictionaries align and every new key is translated', async () => {
  const { ctx, tree } = await mount()
  const dicts = ctx.recorded.dictionaries.dshFeishuPanel
  assert.deepEqual(Object.keys(dicts.zh).sort(), Object.keys(dicts.en).sort())
  for (const key of NEW_KEYS) {
    assert.equal(typeof dicts.zh[key], 'string', `zh ${key}`)
    assert.ok(dicts.zh[key].length > 0, `zh ${key} non-empty`)
    assert.equal(typeof dicts.en[key], 'string', `en ${key}`)
    assert.ok(dicts.en[key].length > 0, `en ${key} non-empty`)
  }
  const text = textOf(tree)
  for (const key of NEW_KEYS) assert.equal(text.includes(key), false, `no bare key ${key} in rendered text`)
  assert.equal(text.includes('feishu/status'), false, 'no internal rpc name in UI')
})

test('redesign: empty status renders the empty state and unknown metrics, never false', async () => {
  const { tree } = await mount({ status: {} })
  const text = textOf(tree)
  assert.ok(text.includes('暂无状态数据'))
  assert.ok(text.includes('暂时没有可显示的运行状态'))
  const metrics = collect(tree, (node) => node.props?.className === 'fsr-metric-value')
  assert.equal(metrics.length, 4)
  for (const metric of metrics) assert.ok(textOf(metric).includes('未知'), 'unknown metric shows 未知')
})

test('redesign: stale status keeps old data plus the failure line; no rpc has no retry buttons', async () => {
  const { sandbox, captured } = loadClient()
  const ctx = fakeCtx()
  const { api, render } = makeReact()
  captured.registrations[0].factory(() => api).apply(ctx)
  const Page = ctx.recorded.components.main
  const actions = ctx.recorded.registrations.find((entry) => entry.name === 'main').inject()
  const props = () => ({ t: translatorOf(ctx), view: 'page', rpc: actions.rpc, formSource: ctx.formSource, standalone: true })
  const original = ctx.connection.rpc.call
  let failing = false
  ctx.connection.rpc.call = async (api2, method, payload) => {
    if (failing && method === 'feishu/status') throw new Error('gateway timeout')
    return original(api2, method, payload)
  }
  let tree = render(Page, props())
  await settle()
  tree = render(Page, props())
  assert.ok(textOf(tree).includes('/tmp/dsh-feishu-state.json'))
  failing = true
  const refresh = collect(tree, (node) => node.type === 'button' && node.props['data-fsr-focus'] === 'refresh')[0]
  refresh.props.onClick()
  await settle()
  tree = render(Page, props())
  const text = textOf(tree)
  assert.ok(text.includes('/tmp/dsh-feishu-state.json'), 'old data stays visible on a stale failure')
  assert.ok(text.includes('读取运行状态失败：gateway timeout'))

  const noRpc = await mount({ omitRpc: true })
  const noRpcText = textOf(noRpc.tree)
  assert.ok(noRpcText.includes('宿主未提供 connection.rpc'))
  const actionable = collect(noRpc.tree, (node) => node.type === 'button' && /刷新|重试|重新读取/.test(textOf(node)))
  assert.equal(actionable.length, 0, 'no rpc means no refresh/retry buttons')
})

test('redesign: upgrade is checked once on mount and the version chip re-checks on click', async () => {
  const { tree, render, Page, props, ctx } = await mount()
  let current = tree
  const checks = () => ctx.recorded.rpc.filter(([, method]) => method === 'feishu/upgrade')
  assert.equal(checks().length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(checks()[0][2])), { action: 'check' })
  for (const id of ['volatile', 'identity', 'credentials', 'status']) {
    collect(current, (node) => node.props?.id === `fsr-tab-${id}`)[0].props.onClick()
    current = render(Page, props())
    await settle()
  }
  assert.equal(checks().length, 1, 'tab switching does not re-check')
  const chip = collect(current, (node) => node.type === 'button' && node.props['data-fsr-focus'] === 'version-chip')[0]
  assert.ok(chip, 'version chip is a button')
  assert.ok(textOf(chip).includes('v0.22.0 → v0.23.0'))
  chip.props.onClick()
  await settle()
  current = render(Page, props())
  assert.equal(checks().length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(checks()[1][2])), { action: 'check' })
})

test('redesign: status tab splits metrics/cards and holds exactly one refresh control', async () => {
  const { tree, ctx } = await mount()
  const t = translatorOf(ctx)
  const statusPanel = collect(tree, (node) => node.props?.id === 'fsr-panel-status')[0]
  assert.ok(statusPanel)
  const buttons = collect(statusPanel, (node) => node.type === 'button' && textOf(node).includes(t('refresh')))
  assert.equal(buttons.length, 1, 'one refresh control in the status panel')
  const metricValues = collect(statusPanel, (node) => node.props?.className === 'fsr-metric-value')
  assert.equal(metricValues.length, 4, 'four metric cards')
  const cards = collect(statusPanel, (node) => node.type === 'section' && String(node.props?.className ?? '').includes('fsr-card'))
  assert.equal(cards.length, 6, 'six status cards: connection/runtime/version/actions/operators/credentials')
  const cardText = (needle) => {
    const card = cards.find((node) => textOf(node).includes(needle))
    assert.ok(card, `card containing ${needle}`)
    return textOf(card)
  }
  const connection = cardText(t('sectionConnection'))
  assert.ok(connection.includes(t('lastChat')))
  assert.equal(connection.includes(t('boundSession')), false, 'bound session lives in the metric card')
  const runtime = cardText(t('sectionRuntime'))
  assert.ok(runtime.includes(t('statePathRow')))
  assert.equal(runtime.includes(t('metricArmed')), false, 'armed lives in the metric card')
  const version = cardText(t('sectionVersion'))
  assert.ok(version.includes(t('currentVersion')) && version.includes(t('latestVersion')) && version.includes(t('updateStatusRow')))
  const actions = cardText(t('sectionActions'))
  assert.ok(actions.includes(t('unbind')) && actions.includes(t('reconnect')))
  assert.ok(cardText(t('operators')).includes(t('operatorsEffective')))
  assert.ok(cardText(t('credentials')).includes(t('credentialsReadOnlyHint').split('{')[0].trim()))
})

test('redesign: confirming a destructive action restores focus to the confirm button', async () => {
  const document = fakeDocument()
  const { tree, renderDoc } = await mount({ document })
  assert.equal(document.querySelector('[data-fsr-focus="not-in-tree"]'), null, 'unknown candidates are not focusable')
  const unbind = collect(tree, (node) => node.type === 'button' && node.props['data-fsr-focus'] === 'unbind')[0]
  assert.ok(unbind)
  unbind.props.onClick()
  renderDoc()
  await settle()
  assert.equal(document.activeElement, 'unbind-confirm')
  assert.ok(document.focused.some(([key, opts]) => key === 'unbind-confirm' && opts && opts.preventScroll === true))
})

test('redesign: invalid input sets aria-invalid, write failures roll back without aria-invalid', async () => {
  const { tree, render, Page, props, ctx } = await mount()
  let current = tree
  const numberInput = () => collect(current, (node) => node.type === 'input' && node.props?.id === 'fsr-f-statusIntervalMs')[0]
  numberInput().props.onChange({ currentTarget: { value: 'abc' } })
  current = render(Page, props())
  assert.equal(numberInput().props['aria-invalid'], 'true')
  assert.ok(textOf(current).includes('请输入数字'))
  numberInput().props.onChange({ currentTarget: { value: '10' } })
  current = render(Page, props())
  assert.equal(numberInput().props['aria-invalid'], 'true')
  assert.ok(textOf(current).includes('必须在 5000 到 600000 之间'))
  ctx.formSource.mutate = async () => { throw new Error('boom') }
  numberInput().props.onChange({ currentTarget: { value: '6000' } })
  await settle()
  current = render(Page, props())
  assert.equal(numberInput().props.value, '5000', 'failed write rolls back the draft')
  assert.notEqual(numberInput().props['aria-invalid'], 'true')
  assert.ok(textOf(current).includes('保存失败'))
  assert.ok(textOf(current).includes('boom'))

  const refInput = () => collect(current, (node) => node.type === 'input' && node.props?.id === 'fsr-f-appIdRef')[0]
  refInput().props.onChange({ currentTarget: { value: '1bad' } })
  current = render(Page, props())
  collect(current, (node) => node.type === 'button' && node.props['data-fsr-focus'] === 'save:appIdRef')[0].props.onClick()
  current = render(Page, props())
  assert.equal(refInput().props['aria-invalid'], 'true')
  assert.ok(textOf(current).includes('引用名只能由字母、数字、下划线组成'))
})

test('redesign: a stale concurrent write failure never overwrites newer input', async () => {
  const { tree, render, Page, props, ctx } = await mount()
  let current = tree
  const input = () => collect(current, (node) => node.type === 'input' && node.props?.id === 'fsr-f-statusIntervalMs')[0]
  const pending = []
  ctx.formSource.mutate = (ops, revision) => new Promise((resolve, reject) => {
    pending.push({ ops, revision, resolve, reject })
  })
  input().props.onChange({ currentTarget: { value: '6000' } })
  current = render(Page, props())
  assert.equal(pending.length, 1)
  input().props.onChange({ currentTarget: { value: '7000' } })
  current = render(Page, props())
  assert.equal(pending.length, 2)
  pending[0].reject(new Error('old write failed'))
  await settle()
  current = render(Page, props())
  assert.equal(input().props.value, '7000', 'newer draft survives the stale failure')
  assert.equal(textOf(current).includes('old write failed'), false, 'stale failure is not surfaced')
  pending[1].resolve(true)
  await settle()
  current = render(Page, props())
  assert.equal(input().props.value, '7000')
  assert.ok(textOf(current).includes('已保存'))
})

test('redesign: an unavailable credential service renders no inputs and one shared notice', async () => {
  const { tree, ctx } = await mount({ credentialsUnavailable: true })
  const panel = collect(tree, (node) => node.props?.id === 'fsr-panel-credentials')[0]
  assert.equal(collect(panel, (node) => node.type === 'input').length, 0)
  const message = translatorOf(ctx)('credUnavailable')
  const text = textOf(panel)
  assert.equal(text.split(message).length - 1, 1, 'one notice covers both credential fields')
})

test('redesign: a read-only credential service disables both fields and shows one shared notice', async () => {
  const { tree, ctx } = await mount({ credentialsReadOnly: true })
  const panel = collect(tree, (node) => node.props?.id === 'fsr-panel-credentials')[0]
  const inputs = collect(panel, (node) => node.type === 'input')
  assert.equal(inputs.length, 2)
  assert.ok(inputs.every((node) => node.props.disabled === true))
  const message = translatorOf(ctx)('credReadOnly')
  assert.equal(textOf(panel).split(message).length - 1, 1)
})

test('redesign: destructive confirm calls rpc, cancel does not, and busy confirm keeps focus', async () => {
  const document = fakeDocument()
  const { tree, renderDoc, ctx } = await mount({ document })
  let current = tree
  const button = (key) => collect(current, (node) => node.type === 'button' && node.props['data-fsr-focus'] === key)[0]
  button('unbind').props.onClick()
  current = renderDoc()
  button('unbind-cancel').props.onClick()
  current = renderDoc()
  assert.equal(collect(current, (node) => node.type === 'button' && node.props['data-fsr-focus'] === 'unbind-cancel').length, 0)
  assert.equal(ctx.recorded.rpc.filter(([, method]) => method === 'feishu/unbind').length, 0, 'cancel never calls rpc')
  let unbindCalls = 0
  let resolveUnbind
  const original = ctx.connection.rpc.call
  ctx.connection.rpc.call = (api, method, payload) => {
    if (method === 'feishu/unbind') {
      unbindCalls += 1
      return new Promise((resolve) => { resolveUnbind = () => resolve({ ok: true, value: { ok: true } }) })
    }
    return original(api, method, payload)
  }
  button('unbind').props.onClick()
  current = renderDoc()
  button('unbind-confirm').props.onClick()
  current = renderDoc()
  const busyConfirm = button('unbind-confirm')
  assert.ok(busyConfirm, 'confirm button stays mounted while busy')
  assert.notEqual(busyConfirm.props.disabled, true, 'busy confirm does not use native disabled')
  assert.equal(busyConfirm.props['aria-disabled'], 'true')
  assert.equal(document.activeElement, 'unbind-confirm', 'focus remains on the busy confirm button')
  resolveUnbind()
  await settle()
  current = renderDoc()
  assert.equal(unbindCalls, 1, 'confirm calls rpc once')
  assert.equal(document.activeElement, 'unbind', 'focus returns to the action after completion')
})

test('redesign: degraded and malformed status renders unknown values without placeholder cards or crashing', async () => {
  const empty = await mount({ status: {} })
  const tEmpty = translatorOf(empty.ctx)
  const emptyPanel = collect(empty.tree, (node) => node.props?.id === 'fsr-panel-status')[0]
  assert.equal(collect(emptyPanel, (node) => node.type === 'section' && String(node.props?.className ?? '').includes('fsr-card') && textOf(node).includes(tEmpty('sectionConnection'))).length, 0, 'no placeholder connection card')
  assert.ok(textOf(emptyPanel).includes(tEmpty('emptyStatusTitle')))
  const failed = await mount({ statusFails: true })
  const tFailed = translatorOf(failed.ctx)
  const failedPanel = collect(failed.tree, (node) => node.props?.id === 'fsr-panel-status')[0]
  assert.equal(collect(failedPanel, (node) => node.type === 'section' && String(node.props?.className ?? '').includes('fsr-card') && textOf(node).includes(tFailed('sectionConnection'))).length, 0)
  assert.ok(textOf(failedPanel).includes(tFailed('loadFailed')))
  const malformed = await mount({ status: [1, 2] })
  const malText = textOf(malformed.tree)
  assert.equal(malText.includes(translatorOf(malformed.ctx)('sectionUnavailable')), false, 'normalizeStatus null must not blank the page')
  assert.ok(malText.includes('未知'))
})

test('redesign: upgrade confirm keeps the confirm button mounted and focused while busy', async () => {
  const document = fakeDocument()
  const { tree, renderDoc, ctx } = await mount({ document })
  let current = tree
  const button = (key) => collect(current, (node) => node.type === 'button' && node.props['data-fsr-focus'] === key)[0]
  button('upgrade').props.onClick()
  current = renderDoc()
  assert.ok(button('upgrade-confirm'), 'confirm button appears after clicking upgrade')
  let runCalls = 0
  let resolveRun
  const original = ctx.connection.rpc.call
  ctx.connection.rpc.call = (api, method, payload) => {
    if (method === 'feishu/upgrade' && payload?.action === 'run') {
      runCalls += 1
      return new Promise((resolve) => { resolveRun = () => resolve({ ok: true, value: { version: payload.target } }) })
    }
    return original(api, method, payload)
  }
  button('upgrade-confirm').props.onClick()
  current = renderDoc()
  const busyConfirm = button('upgrade-confirm')
  assert.ok(busyConfirm, 'confirm button stays mounted while upgrading')
  assert.notEqual(busyConfirm.props.disabled, true, 'busy confirm does not use native disabled')
  assert.equal(busyConfirm.props['aria-disabled'], 'true')
  assert.equal(document.activeElement, 'upgrade-confirm', 'focus remains on the busy confirm button')
  resolveRun()
  await settle()
  current = renderDoc()
  assert.equal(runCalls, 1, 'confirm calls upgrade run once')
  assert.equal(document.activeElement, 'check', 'focus returns to the check control after completion')
})

test('redesign: cancelling the upgrade confirmation calls no rpc and returns focus to check', async () => {
  const document = fakeDocument()
  const { tree, renderDoc, ctx } = await mount({ document })
  let current = tree
  const button = (key) => collect(current, (node) => node.type === 'button' && node.props['data-fsr-focus'] === key)[0]
  button('upgrade').props.onClick()
  current = renderDoc()
  assert.ok(button('upgrade-cancel'))
  button('upgrade-cancel').props.onClick()
  current = renderDoc()
  const runs = ctx.recorded.rpc.filter(([, method, payload]) => method === 'feishu/upgrade' && payload?.action === 'run')
  assert.equal(runs.length, 0, 'cancel never calls upgrade run')
  assert.equal(collect(current, (node) => node.type === 'button' && node.props['data-fsr-focus'] === 'upgrade-cancel').length, 0)
  assert.equal(document.activeElement, 'check')
})

test('redesign: host theme tokens win over element resets and no hardcoded accent survives', () => {
  const css = /const CSS = `([\s\S]*?)`/.exec(source)[1]
  const offenders = []
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g
  let match
  while ((match = ruleRe.exec(css)) !== null) {
    const selector = match[1].trim()
    const body = match[2]
    if (!/(^|;)\s*(?:color|font|font-size|font-weight|font-family|font-style)\s*:/.test(body)) continue
    const parts = []
    let depth = 0
    let current = ''
    for (const ch of selector) {
      if (ch === '(') depth += 1
      if (ch === ')') depth -= 1
      if (ch === ',' && depth === 0) { parts.push(current.trim()); current = '' } else { current += ch }
    }
    parts.push(current.trim())
    for (const part of parts) {
      const ancestor = /(?:^|[\s>+~])\.fsr-page(?![a-zA-Z0-9_-])(?:[^\s>+~]*)([\s>+~]+)(.+)$/.exec(part)
      if (ancestor === null) continue
      const tail = ancestor[2].trim()
      if (/^:where\([^)]*\)$/.test(tail)) continue
      if (/(?<![.#:\w-])(?:\*|[a-z][a-z0-9-]*)(?![\w-])/.test(tail)) offenders.push(part)
    }
  }
  assert.deepEqual(offenders, [], `element resets must be wrapped in :where(): ${offenders.join(' | ')}`)
  assert.match(css, /\.fsr-btn-primary\{[^}]*color:var\(--dsw-alias-label-primary-foreground,/, 'primary button text uses the host foreground token')
  assert.equal(source.includes('#0C5B66'), false, 'no hardcoded light accent')
  assert.equal(source.includes('#74C7D0'), false, 'no hardcoded dark accent')
  assert.equal(source.includes('--fsr-accent'), false, 'no local accent variables left in controls')
  assert.ok(css.includes('.fsr-page :where(button,input,select,textarea){font:inherit;color:inherit}'), 'reset is :where()-wrapped')
})
