import test from 'node:test'
import assert from 'node:assert/strict'
import { mountUiSurface, resolveUiSurface, buildFeishuStatusSpec, buildFeishuPanelBlocks, formatFeishuStatusText } from '../lib/ui-surface.js'

const sampleSnap = (overrides = {}) => ({
  version: '0.29.3',
  mode: 'on',
  domain: 'feishu',
  armed: true,
  connectionState: 'connected',
  boundSessionId: 'sess-abc123',
  lastChatId: 'oc_test',
  operatorCount: 2,
  credentialsConfigured: true,
  stateScope: 'shared',
  ...overrides,
})

function makeMockSurface() {
  const statuses = []
  const updates = []
  const opened = []
  let disposed = 0
  let panel
  const surface = {
    forPlugin() { return surface },
    registerStatus(spec) {
      statuses.push(spec)
      return { dispose() { disposed++ } }
    },
    registerPanel(spec) {
      panel = spec
      return { dispose() { disposed++ } }
    },
    updatePanel(id, patch) {
      updates.push({ id, patch })
    },
    openPanel(id) {
      opened.push(id)
    },
  }
  return { surface, statuses, updates, opened, get disposed() { return disposed }, get panel() { return panel } }
}

test('resolveUiSurface guards Cordis 4 throwing getter and scopes via forPlugin', () => {
  let scoped
  const base = {
    registerStatus() { return { dispose() {} } },
    registerPanel() { return { dispose() {} } },
    openPanel() {},
    updatePanel() {},
    forPlugin(name) {
      scoped = name
      return { ...base, scoped: true }
    },
  }
  const ctx = {
    get(key) { return key === 'uiSurface' ? base : undefined },
    get uiSurface() { throw new Error('cannot get property "uiSurface" without inject') },
  }
  assert.equal(resolveUiSurface(ctx, '@aiwayds/dsh-feishu')?.scoped, true)
  assert.equal(scoped, '@aiwayds/dsh-feishu')

  const bare = {
    get uiSurface() { throw new Error('cannot get property "uiSurface" without inject') },
  }
  assert.equal(resolveUiSurface(bare), undefined)
  assert.equal(resolveUiSurface({ get: () => ({ setStatus() {} }) }), undefined)
})

test('without ctx.uiSurface degrades cleanly and never leaks secret-like fields', () => {
  const ui = mountUiSurface({ ctx: {}, getSnapshot: () => sampleSnap() })
  assert.equal(ui.active, false)
  const text = formatFeishuStatusText(sampleSnap({ appSecret: 'SUPER_SECRET' }))
  assert.doesNotMatch(text, /SUPER_SECRET/)
  assert.match(text, /connected/)
  assert.match(text, /credentials: configured/)
})

test('with ctx.uiSurface registers status + 2-tab panel per ui-protocol v1, refreshes, opens, and disposes without secrets', () => {
  const mock = makeMockSurface()
  let current = sampleSnap()

  const ui = mountUiSurface({
    ctx: { get: k => (k === 'uiSurface' ? mock.surface : undefined) },
    getSnapshot: () => current,
  })
  assert.equal(ui.active, true)
  assert.equal(mock.statuses[0].text, 'Feishu online · 1')
  assert.equal(mock.statuses[0].tone, 'success')
  assert.equal(mock.panel.blocks[0].type, 'tabs')
  assert.equal(mock.panel.blocks[0].tabs.length, 2)
  assert.doesNotMatch(JSON.stringify(mock.panel.blocks), /appSecret|token/i)

  current = sampleSnap({ mode: 'off', armed: false, boundSessionId: undefined })
  mock.panel.onAction('refresh')
  assert.equal(mock.statuses.at(-1).text, 'Feishu off')
  assert.equal(mock.updates.at(-1).id, 'overview')
  assert.equal(buildFeishuStatusSpec(current).tone, 'muted')
  assert.equal(buildFeishuPanelBlocks(current, 'bridge').some(b => b.type === 'kv'), true)

  ui.openPanel()
  assert.deepEqual(mock.opened, ['overview'])

  ui.dispose()
  assert.equal(mock.disposed, 2)
})
