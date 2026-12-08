import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FeishuBot } from '../lib/bot.js'

const SPEC = {
  title: '挑选回滚策略',
  options: [
    { value: 'revert', label: 'Revert' },
    { value: 'fix', label: 'Fix forward' },
  ],
}

const tick = () => new Promise(resolve => setTimeout(resolve, 5))

/** Minimal FeishuBot with faked deps; private internals are driven directly. */
function selectorBot(lark, allowlist = new Set(['ou_op'])) {
  const state = { lastChatId: 'oc_test', displayThink: false }
  return new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} } },
    config: { statusIntervalMs: 30000, bodySegmentChars: 3500 },
    lark,
    binder: { getSessionId: () => 's1', isReadOnlyView: () => false },
    store: { ready: async () => {}, get: () => state, update: async () => {} },
    allowlist,
    now: () => 1000,
  })
}

/**
 * #10: the four interactive pickers must NOT block the inbound drain. Drive
 * the real process() path for /select-skill: once its card is out, a second
 * /status must be answered while the selection card is still pending.
 */
test('/select-skill card does not block the inbound queue; /status lands while it is pending', async () => {
  const sends = []
  const patches = []
  const state = { lastChatId: 'oc_test', displayThink: false }
  const agent = {
    status: 'idle',
    steer() {},
    followup() {},
    session: { header: { cwd: '/w' } },
  }
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get: key => key === 'skills'
        ? { async list() { return [{ name: 'aaa', invocation: { userInvocable: true } }] } }
        : undefined,
    },
    config: { statusIntervalMs: 30000, bodySegmentChars: 3500 },
    lark: {
      async sendCard(_c, card) { sends.push(card); return `m${sends.length + 1}` },
      async patchCard(id, card) { patches.push({ id, card }); return true },
      async react() {},
      start: async () => {},
      close() {},
    },
    binder: { getSessionId: () => 's1', getAgent: () => agent, isReadOnlyView: () => false },
    store: { ready: async () => {}, get: () => state, update: async () => {} },
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })

  const inbound = text => ({
    chatType: 'p2p', openId: 'ou_op', chatId: 'oc_test', messageType: 'text', text, mentions: [],
  })

  // process() must RETURN while the picker is pending (detached) — before
  // the fix this promise only settled after the card was tapped.
  await bot.process(inbound('/select-skill'))
  await tick()
  await tick()
  assert.equal(bot.selectors.pendingCount, 1)
  assert.equal(sends.length, 1)
  assert.match(sends[0].header.title.content, /选择技能/)

  // A second inbound message must be processed NOW, not queued behind the card.
  await bot.process(inbound('/status'))
  assert.equal(sends.length, 2, 'the /status reply was sent before the card settled')
  assert.match(JSON.stringify(sends.at(-1)), /🧷/)
  assert.equal(bot.selectors.pendingCount, 1, 'the selector card is still pending')

  // Cancel the still-live card: the flow settles cancelled and the card greys.
  const flowId = sends[0].body.elements.find(e => e.tag === 'form').elements.at(-1).value.flow_id
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      name: `dsh_feishu_sel_${flowId}_cancel`,
      value: { action: 'dsh_feishu_sel', flow_id: flowId, cancel: true },
    },
  })
  await tick()
  assert.equal(bot.selectors.pendingCount, 0)
  assert.ok(patches.some(p => /已取消选择/.test(p.card.header.title.content)))
})

test('presentSelection sends through the card chain; onCardAction routes the submit to the flow', async () => {
  const sends = []
  const patches = []
  const bot = selectorBot({
    async sendCard(_c, card) { sends.push({ id: `m${sends.length + 1}`, card }); return `m${sends.length}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  const pending = bot.presentSelection('oc_test', SPEC)
  await tick()
  assert.equal(sends.length, 1)
  assert.equal(sends[0].card.header.title.content, '挑选回滚策略')
  const form = sends[0].card.body.elements.find(e => e.tag === 'form')
  const flowId = form.elements.at(-1).value.flow_id

  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      name: `dsh_feishu_sel_${flowId}`,
      value: { action: 'dsh_feishu_sel', flow_id: flowId },
      form_value: { pick: 'fix' },
    },
  })

  assert.deepEqual(await pending, { status: 'picked', value: 'fix', label: 'Fix forward' })
  await tick()
  assert.equal(patches.length, 1)
  assert.equal(patches[0].id, 'm1')
  assert.equal(patches[0].card.header.template, 'green')
  assert.equal(bot.selectors.pendingCount, 0)
})

test('selector submits from non-operators are ignored, the flow stays pending', async () => {
  const sends = []
  const bot = selectorBot({
    async sendCard(_c, card) { sends.push({ id: `m${sends.length + 1}`, card }); return `m${sends.length}` },
    async patchCard() { return true },
  })
  const pending = bot.presentSelection('oc_test', SPEC)
  await tick()
  const flowId = sends[0].card.body.elements.find(e => e.tag === 'form').elements.at(-1).value.flow_id

  bot.onCardAction({
    operator: { open_id: 'ou_stranger' },
    action: { tag: 'button', value: { action: 'dsh_feishu_sel', flow_id: flowId }, form_value: { pick: 'revert' } },
  })
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', value: { action: 'dsh_feishu_sel', flow_id: 'no-such-flow' }, form_value: { pick: 'revert' } },
  })

  let settled = false
  void pending.then(() => { settled = true })
  await tick()
  assert.equal(settled, false)
  assert.equal(bot.selectors.pendingCount, 1)

  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', value: { action: 'dsh_feishu_sel', flow_id: flowId }, form_value: { pick: 'revert' } },
  })
  assert.deepEqual(await pending, { status: 'picked', value: 'revert', label: 'Revert' })
})

test('resetRunView cancels pending selection flows', async () => {
  const sends = []
  const patches = []
  const bot = selectorBot({
    async sendCard(_c, card) { sends.push({ id: `m${sends.length + 1}`, card }); return `m${sends.length}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  const pending = bot.presentSelection('oc_test', SPEC)
  await tick()
  assert.equal(bot.selectors.pendingCount, 1)

  bot.resetRunView()

  assert.deepEqual(await pending, { status: 'cancelled' })
  await tick()
  assert.equal(patches.length, 1)
  assert.equal(patches[0].card.header.template, 'grey')
  assert.equal(bot.selectors.pendingCount, 0)
})
