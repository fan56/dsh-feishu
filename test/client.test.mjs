/**
 * client-half tests: evaluate src/client.js (verbatim, no transpile) inside
 * a VM with a FAKE `__ModuleLoader__` and a FAKE `require`, capture the
 * registered factory, and assert the whole mount contract against it:
 *
 * 1. The loader id is the package name; the factory returns { inject, apply }.
 * 2. `inject` names slots / locale / remote / remote.credentials / connection.
 * 3. apply() registers exactly the `plugins.row.config` slot under the
 *    `<package>#<row id>` key the bundle patch declares.
 * 4. The page actions call `connection.rpc.call('/api', 'feishu/<ep>', …)`
 *    and throw on a `{ok:false}` envelope.
 * 5. `view === 'summary'` returns a STRING; a missing `form` renders a
 *    degraded page (never throws).
 * 6. Source hygiene: no top-level import/export; the nine hot keys and the
 *    three endpoints all appear in the file text.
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
]

/** Evaluate the classic script and capture what it registers. */
function loadClient() {
  const captured = { registrations: [], effects: [], dictionaries: {} }
  const sandbox = {
    globalThis: {},
    console,
    setTimeout,
    clearTimeout,
  }
  sandbox.globalThis = sandbox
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
      }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') throw new Error('not in the client bundle')
    throw new Error(`unexpected require: ${id}`)
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  return { sandbox, captured }
}

/** Build a fake client ctx (services present, calls recorded). */
function fakeCtx() {
  const recorded = { slots: [], locale: [], style: [], rpc: [], credentials: [], effects: [], registrations: [] }
  const ctx = {
    recorded,
    locale: {
      register: (ns, dict) => {
        recorded.locale.push(ns)
        return () => {}
      },
      bind: (ns) => (key, args) => {
        let out = String(key)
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
        factory()
      },
      register: (options, component) => {
        recorded.registrations.push(options)
        recorded.pageComponent = component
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
          if (method === 'feishu/status') {
            return { ok: true, value: { armed: true, mode: 'on', domain: 'feishu', pairingMode: false, operators: { config: [], paired: [], env: [], effective: [] }, credentials: { appIdConfigured: false, appSecretConfigured: false, appIdRef: 'DSH_FEISHU_APP_ID', appSecretRef: 'DSH_FEISHU_APP_SECRET', source: 'none' }, boundSessionId: undefined, lastChatId: undefined, ts: 1 } }
          }
          return { ok: true, value: { ok: true } }
        },
      },
    },
  }
  return ctx
}

test('client: registers exactly one loader entry under the package id', () => {
  const { captured } = loadClient()
  assert.equal(captured.registrations.length, 1)
  assert.equal(captured.registrations[0].id, '@aiwayds/dsh-feishu')
})

test('client: the factory returns inject + apply; inject names all five services', () => {
  const { captured } = loadClient()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  assert.equal(typeof factoryResult.inject, 'object')
  assert.equal(typeof factoryResult.apply, 'function')
  for (const service of ['slots', 'locale', 'remote', 'remote.credentials', 'connection']) {
    assert.ok(factoryResult.inject.includes(service), `inject must include ${service}`)
  }
})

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
      }
    }
    throw new Error(`unexpected require: ${id}`)
  }
}

test('client: apply() registers the plugins.row.config slot under the row key', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const registered = ctx.recorded.registrations
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'plugins.row.config')
  assert.equal(registered[0].key, '@aiwayds/dsh-feishu#dsh-feishu')
  assert.equal(registered[0].locale, 'dshFeishuPanel')
  assert.deepEqual(ctx.recorded.slots, ['plugins.row.config'])
})

test('client: apply() registers dictionaries and a stylesheet effect', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  captured.registrations[0].factory(sandbox_require()).apply(ctx)
  assert.deepEqual(ctx.recorded.locale, ['dshFeishuPanel'])
  assert.equal(ctx.recorded.effects.length, 2)
  assert.match(ctx.recorded.effects[1], /style|panel/)
})

test('client: the row action rpc hits /api + feishu/<endpoint> with an empty payload', async () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const actions = ctx.recorded.registrations[0].inject()
  const status = await actions.rpc('status')
  assert.equal(status.armed, true)
  assert.equal(ctx.recorded.rpc.length, 1)
  assert.equal(ctx.recorded.rpc[0][0], '/api')
  assert.equal(ctx.recorded.rpc[0][1], 'feishu/status')
  assert.equal(typeof ctx.recorded.rpc[0][2], 'object')
  assert.equal(Object.keys(ctx.recorded.rpc[0][2]).length, 0, 'payload is empty')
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
  const RowPage = ctx.recorded.pageComponent
  assert.equal(typeof RowPage, 'function')
  const summary = RowPage({ t: (key) => key, view: 'summary', actions: {} })
  assert.equal(typeof summary, 'string', 'summary view must be a string')
})

test('client: a missing form renders the degraded page without throwing', () => {
  const { captured } = loadClient()
  const ctx = fakeCtx()
  const factoryResult = captured.registrations[0].factory(sandbox_require())
  factoryResult.apply(ctx)
  const component = ctx.recorded.pageComponent
  assert.notEqual(component, undefined, 'registration must expose the page component')
  const element = component({ t: (key) => key, view: 'page', form: undefined, actions: { rpc: async () => ({}) } })
  assert.notEqual(element, null)
  assert.notEqual(element, undefined)
})

test('client: source carries the three rpc endpoints and the /api prefix', () => {
  assert.ok(source.includes("'/api'"), 'the /api namespace literal')
  assert.ok(source.includes('feishu/status') || source.includes('`${RPC_NAMESPACE}/'), 'status endpoint via namespace')
  assert.ok(source.includes("RPC_NAMESPACE = 'feishu'"), 'namespace is feishu')
  for (const endpoint of ['status', 'unbind', 'reconnect']) {
    assert.ok(
      source.includes(`'${endpoint}'`),
      `endpoint ${endpoint} must appear as a call site`,
    )
  }
})

test('client: source references all nine hot keys', () => {
  for (const key of HOT_KEYS) {
    assert.ok(source.includes(`'${key}'`), `hot key ${key} must appear in the form`)
  }
})

test('client: source is a classic script (no top-level import/export)', () => {
  assert.equal(/^\s*import\s/m.test(source), false, 'no import statement')
  assert.equal(/^\s*export\s/m.test(source), false, 'no export statement')
})

test('client: the row key constant matches package#row-id', () => {
  assert.ok(source.includes(`'${'@aiwayds/dsh-feishu'}#dsh-feishu'`) || source.includes('ROW_KEY = `${PACKAGE}#dsh-feishu`'), 'row key derivation present')
})
