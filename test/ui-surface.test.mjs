import test from 'node:test'
import assert from 'node:assert/strict'
import { mountUiSurface, resolveUiSurface, buildFeishuStatusSpec, buildFeishuPanelBlocks, formatFeishuStatusText } from '../lib/ui-surface.js'

const sampleSnap = (overrides = {}) => ({
  version: '0.29.2',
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

test('resolveUiSurface guards Cordis 4 throwing getter and scopes via forPlugin', () => {
  let scoped
  const base = {
    forPlugin(name) {
      scoped = name
      return { scoped: true, setStatus() {}, registerPanel() {} }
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
})

test('without ctx.uiSurface degrades cleanly and never leaks secret-like fields', () => {
  const ui = mountUiSurface({ ctx: {}, getSnapshot: () => sampleSnap() })
  assert.equal(ui.active, false)
  const text = formatFeishuStatusText(sampleSnap({ appSecret: 'SUPER_SECRET' }))
  assert.doesNotMatch(text, /SUPER_SECRET/)
  assert.match(text, /connected/)
  assert.match(text, /credentials: configured/)
})

test('with ctx.uiSurface registers status + 2-tab panel, refreshes, opens, and disposes without secrets', () => {
  const statuses = []
  const updates = []
  let opened = 0
  let disposed = 0
  let panel
  let current = sampleSnap()
  const surface = {
    forPlugin() { return surface },
    setStatus(spec) {
      statuses.push(spec)
      return { dispose() { disposed++ } }
    },
    registerPanel(spec) {
      panel = spec
      return {
        update(next) { updates.push(next) },
        open() { opened++ },
        dispose() { disposed++ },
      }
    },
  }

  const ui = mountUiSurface({
    ctx: { get: k => (k === 'uiSurface' ? surface : undefined) },
    getSnapshot: () => current,
  })
  assert.equal(ui.active, true)
  assert.equal(statuses[0].text, 'Feishu online · 1')
  assert.equal(statuses[0].tone, 'ok')
  assert.equal(panel.tabs.length, 2)

  panel.onTab('config')
  const configUpdate = updates.at(-1)
  assert.equal(configUpdate.activeTab, 'config')
  assert.doesNotMatch(JSON.stringify(configUpdate), /appSecret|token/i)

  current = sampleSnap({ mode: 'off', armed: false, boundSessionId: undefined })
  panel.onAction('refresh')
  assert.equal(statuses.at(-1).text, 'Feishu off')
  assert.equal(buildFeishuStatusSpec(current).tone, 'muted')
  assert.equal(buildFeishuPanelBlocks(current, 'bridge').some(b => b.kind === 'kv'), true)

  ui.openPanel()
  assert.equal(opened, 1)

  ui.dispose()
  assert.equal(disposed, 2)
})
