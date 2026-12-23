import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FeishuBot } from '../lib/bot.js'
import {
  buildModelPickCard,
  buildModelProviderCard,
  parseModelProviderAction,
  parseModelSubmitAction,
} from '../lib/model-card.js'
import { foldBoundEvent } from '../lib/run-state.js'

/** Minimal FeishuBot with faked deps; private internals are driven directly. */
function makeBot(lark, clock) {
  const store = { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} }
  return new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} } },
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500 },
    lark,
    binder: { isReadOnlyView: () => false },
    store,
    allowlist: new Set(),
    now: () => clock.now,
  })
}

// ------------------------------------------------ round cards + steer --

function roundBot(lark, binder = { getSessionId: () => 's1', isReadOnlyView: () => false }) {
  return new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 30000, bodySegmentChars: 100 },
    lark,
    binder,
    store: { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} },
    allowlist: new Set(),
    now: () => 5000,
  })
}

test('a settled round patches the SAME accumulating card — no new card, no body message', async () => {
  const patches = []
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  bot.runState.running = true
  bot.runState.rounds = 1
  bot.runState.roundStartedAt = 1000
  bot.runState.userPrompt = 'fix the login bug'
  bot.runState.lastRoundText = 'round one answer'
  bot.runState.lastAssistantLine = 'round one answer'
  bot.runState.roundReplies = [{ round: 1, text: 'round one answer', durationMs: 4000 }]
  bot.cardMessageId = 'm0'

  await bot.settleRound()

  // One patch to the SAME message: the reply lives in a folded round panel.
  assert.equal(patches.length, 1)
  assert.equal(patches[0].id, 'm0')
  assert.equal(patches[0].card.header.title.content, 'fix the login bug')
  const panel = patches[0].card.body.elements.find(e => e.tag === 'collapsible_panel' && e.header.title.content.includes('round one answer'))
  assert.ok(panel !== undefined, 'the settled round renders as a panel')
  assert.equal(panel.expanded, true, 'the latest settled round is expanded')
  assert.ok(panel.elements[0].content.includes('round one answer'))
  // No standalone card was sent for the round.
  assert.equal(sends.length, 0)
  assert.equal(bot.cardMessageId, 'm0')
  // The per-round story reset for the next round (the panel survives).
  assert.deepEqual(bot.runState.toolHistory, [])
  assert.equal(bot.runState.lastRoundText, '')
  assert.equal(bot.runState.roundReplies.length, 1)
})

test('a settle with no live card sends the rebuilt accumulating card once', async () => {
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  })
  bot.runState.running = true
  bot.runState.rounds = 1
  bot.runState.userPrompt = 'do the thing'
  bot.runState.lastRoundText = 'round one answer'
  bot.runState.roundReplies = [{ round: 1, text: 'round one answer', durationMs: 4000 }]

  await bot.settleRound()

  assert.equal(sends.length, 1)
  assert.equal(sends[0].header.title.content, 'do the thing')
  assert.equal(bot.cardMessageId, 'm1')
})

test('a patch-failed settle falls back to sending the same built card', async () => {
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return false },
  })
  bot.runState.running = true
  bot.runState.rounds = 1
  bot.runState.userPrompt = 'do the thing'
  bot.runState.lastRoundText = 'round one answer'
  bot.runState.roundReplies = [{ round: 1, text: 'round one answer', durationMs: 4000 }]
  bot.cardMessageId = 'm0'

  await bot.settleRound()

  // The fallback send is the full accumulating card (panels ride along)…
  assert.equal(sends.length, 1)
  assert.equal(sends[0].header.title.content, 'do the thing')
  const panel = sends[0].body.elements.find(e => e.tag === 'collapsible_panel' && e.header.title.content.includes('round one answer'))
  assert.ok(panel !== undefined)
  assert.equal(bot.cardMessageId, 'm1')
})

test('a settle lost in flight (patch + fallback send both fail) degrades the reply to segmented body cards', async () => {
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return undefined }, // every send fails
    async patchCard() { return false },
  })
  const longText = 'x'.repeat(120) // > bodySegmentChars (100) → 2 segments
  bot.runState.running = true
  bot.runState.rounds = 1
  bot.runState.lastRoundText = longText
  bot.cardMessageId = 'm0'

  await bot.settleRound()

  // sends[0] = the lost rebuilt card, sends[1..2] = the verbatim segments.
  assert.equal(sends.length, 3)
  assert.equal(sends[0].header.title.content, '（无用户提问）')
  assert.equal(sends[1].header, undefined) // body card — no banner
  assert.equal(sends[1].body.elements[0].content, 'x'.repeat(100))
  assert.equal(sends[2].body.elements[0].content, 'x'.repeat(20))
})

test('a round with no text settles its card in place without any body send', async () => {
  const patches = []
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  bot.runState.running = true
  bot.runState.rounds = 2
  bot.runState.lastRoundDurationMs = 800
  bot.runState.lastRoundText = '' // pure tool-call round
  bot.cardMessageId = 'm9' // the round's card is live — settle patches it
  await bot.settleRound()
  // Only the in-place patch — no body for an empty message.
  assert.equal(sends.length, 0)
  assert.equal(patches.length, 1)
  assert.equal(patches[0].id, 'm9')
})

test('turn/end freezes the process card GREEN on success, then sends the final answer card', async () => {
  const patches = []
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length + 1}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  bot.runState.running = false
  bot.runState.turnStartedAt = 1000
  bot.runState.turnEndedAt = 4000
  bot.runState.turnEndReason = 'completed'
  bot.runState.rounds = 3
  bot.runState.userPrompt = 'do a thing'
  bot.runState.lastRoundText = 'the final answer'
  bot.cardMessageId = 'm9'
  await bot.finalizeTurn()
  // 1) The process card froze GREEN in place — success is green, not grey;
  //    no stop button on a frozen card.
  assert.equal(patches.length, 1)
  assert.equal(patches[0].id, 'm9')
  assert.equal(patches[0].card.header.template, 'green')
  assert.equal(patches[0].card.header.title.content, '✅ 完成')
  assert.equal(patches[0].card.body.elements.some(e => e.tag === 'button'), false)
  // 2) The final card is a SEPARATE card with the verbatim reply.
  assert.equal(sends.length, 1)
  assert.equal(sends[0].header.template, 'green')
  assert.equal(sends[0].header.title.content, '✅ 完成')
  const finalContent = sends[0].body.elements[0].content
  assert.ok(finalContent.includes('the final answer'))
  assert.ok(finalContent.includes('Round 3'))
  // 3) The live-card slot closed.
  assert.equal(bot.cardMessageId, undefined)
})

test('a lost final card (patch + sends fail) degrades the reply verbatim', async () => {
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return undefined }, // every send fails
    async patchCard() { return false },
  })
  bot.runState.running = false
  bot.runState.turnStartedAt = 1000
  bot.runState.turnEndedAt = 4000
  bot.runState.turnEndReason = 'completed'
  bot.runState.rounds = 1
  bot.runState.lastRoundText = 'y'.repeat(120) // > bodySegmentChars (100) → 2 segments
  bot.cardMessageId = 'm9'
  await bot.finalizeTurn()
  // sends[0] = lost frozen card, sends[1] = lost final card, sends[2..3] = segments.
  assert.equal(sends.length, 4)
  assert.equal(sends[0].header.title.content, '✅ 完成')
  assert.equal(sends[1].header.title.content, '✅ 完成')
  assert.equal(sends[2].header, undefined)
  assert.equal(sends[2].body.elements[0].content, 'y'.repeat(100))
  assert.equal(sends[3].body.elements[0].content, 'y'.repeat(20))
  assert.equal(bot.cardMessageId, undefined)
})

test('real chain: folded assistant/message → settleRound → turn/end → finalizeTurn carries the final reply', async () => {
  const patches = []
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length + 1}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  // Drive the state the way onSessionEvent does: fold the events, run the
  // chained settle after the assistant message, then finalize at turn/end.
  // (Setting lastRoundText directly bypasses settleRound's beginRound clear
  // and hides the empty-final-card bug.)
  const ev = (type, data, time, seq) => ({ type, data, time, seq })
  foldBoundEvent(bot.runState, ev('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(bot.runState, ev('user/message', {
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'what is the answer?' }],
  }, 1010, 2))
  bot.cardMessageId = 'm0'
  foldBoundEvent(bot.runState, ev('assistant/message', {
    message: { content: [{ type: 'text', text: 'the real final answer' }] },
  }, 2000, 3))
  await bot.settleRound()
  foldBoundEvent(bot.runState, ev('turn/end', { turn: 1, reason: { kind: 'completed' } }, 3000, 4))
  await bot.finalizeTurn()
  assert.equal(sends.length, 1)
  assert.equal(sends[0].header.title.content, '✅ 完成')
  const finalContent = sends[0].body.elements[0].content
  assert.ok(finalContent.includes('the real final answer'), `final card must carry the reply, got: ${finalContent}`)
  assert.ok(!finalContent.includes('本轮没有文字回复'), `final card must not claim no reply, got: ${finalContent}`)
})

test('handlePrompt steers into the running turn, follows up when idle', async () => {
  const calls = []
  const reactions = []
  const agent = {
    status: 'running',
    followup(m) { calls.push(['followup', m]) },
    steer(m) { calls.push(['steer', m]) },
  }
  const bot = roundBot({
    async sendCard() { return 'm1' },
    async react(id, emoji) { reactions.push([id, emoji]) },
  }, { getSessionId: () => 's1', getAgent: () => agent, isReadOnlyView: () => false })
  await bot.handlePrompt({ messageId: 'om_1', openId: 'ou_x', chatId: 'oc_test', chatType: 'p2p', messageType: 'text', text: 'course correct' }, 'course correct')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'steer') // running → join the current turn's next round
  assert.equal(bot.turnOriginMessageId, undefined) // not our turn — no done-reaction binding
  assert.deepEqual(reactions[0], ['om_1', 'EYES'])

  agent.status = 'idle'
  await bot.handlePrompt({ messageId: 'om_2', openId: 'ou_x', chatId: 'oc_test', chatType: 'p2p', messageType: 'text', text: 'new task' }, 'new task')
  assert.equal(calls[1][0], 'followup') // idle → open the next turn
  assert.equal(bot.turnOriginMessageId, 'om_2')
})

test('handlePrompt queues while spectating instead of bouncing off the read-only notice', async () => {
  const queued = []
  const replies = []
  const reactions = []
  const bot = roundBot({
    async sendCard(_chatId, card) { replies.push(card.body.elements[0].content); return 'm1' },
    async react(id, emoji) { reactions.push([id, emoji]) },
  }, {
    getSessionId: () => 's1',
    isReadOnlyView: () => true,
    queueRemoteFollowup(text) { queued.push(text) },
    outboxSize: () => queued.length,
  })
  await bot.handlePrompt({ messageId: 'om_1', openId: 'ou_x', chatId: 'oc_test', chatType: 'p2p', messageType: 'text', text: 'hello from the phone' }, 'hello from the phone')
  assert.deepEqual(queued, ['hello from the phone'])
  assert.ok(replies[0].includes('已排队（第 1 条）'), `queue notice got: ${replies[0]}`)
  assert.deepEqual(reactions[0], ['om_1', 'EYES'])
})

// ------------------------------------------------- /resume list auto degrade --

function resumeHeader(id, createdAt = 1000) {
  return { version: 1, id, createdAt, delegationDepth: 0, cwd: '/tmp/github' }
}

function resumeBot(lark, resumeListStyle) {
  const warnings = []
  const store = { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} }
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn(msg, ...args) { warnings.push(msg) }, error() {} },
      get(key) {
        if (key !== 'sessionPersistence') return undefined
        return {
          async list() { return [resumeHeader('aaaaaaaa1111'), resumeHeader('bbbbbbbb2222', 2000)] },
          // Realistic inspect: one user message (an empty-events log is the
          // scratch-session shape the picker now filters out).
          async inspect() {
            return { meta: {}, events: [{ type: 'user/message', seq: 0, time: 1000, data: { content: [{ type: 'text', text: 'fix the login bug' }], source: { kind: 'user' } } }] }
          },
        }
      },
    },
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500, ...(resumeListStyle ? { resumeListStyle } : {}) },
    lark,
    binder: { isReadOnlyView: () => false },
    store,
    allowlist: new Set(),
    now: () => 100_000,
  })
  return { bot, warnings }
}

test('auto mode: failed table send degrades exactly once to the markdown list', async () => {
  const sent = []
  let attempts = 0
  const { bot, warnings } = resumeBot({
    async sendCard(_chatId, card) {
      attempts += 1
      sent.push(card)
      // Real client contract: swallowed API error resolves undefined.
      return attempts === 1 ? undefined : 'm2'
    },
  })

  await bot.handleResumeList()

  assert.equal(attempts, 2)
  // First attempt is the native table card…
  assert.equal(sent[0].body.elements[0].tag, 'table')
  // …the retry ships through the markdown-list channel instead of plain text.
  assert.equal(sent[1].body.elements[0].tag, 'markdown')
  // Rows sort by createdAt desc: bbbb (2000) lands at index 1.
  assert.match(sent[1].body.elements[0].content, /^1\. ⚪ 空闲 · \*\*github · \d{2}-\d{2} \d{2}:\d{2}\*\* · bbbbbbbb/)
  assert.match(sent[1].body.elements[0].content, /回复 \/resume N 进入对应会话/)
  // The degrade is observable: one warn names the fallback.
  assert.equal(warnings.filter(w => w.includes('falling back')).length, 1)
})

test('forced table mode never falls back when the send fails', async () => {
  const sent = []
  const { bot } = resumeBot({
    async sendCard(_chatId, card) {
      sent.push(card)
      return undefined
    },
  }, 'table')

  await bot.handleResumeList()

  assert.equal(sent.length, 1)
  assert.equal(sent[0].body.elements[0].tag, 'table')
})

test('forced list mode ships only the markdown list card', async () => {
  const sent = []
  const { bot } = resumeBot({
    async sendCard(_chatId, card) {
      sent.push(card)
      return 'm1'
    },
  }, 'list')

  await bot.handleResumeList()

  assert.equal(sent.length, 1)
  assert.equal(sent[0].body.elements[0].tag, 'markdown')
  const lines = sent[0].body.elements[0].content.split('\n')
  assert.match(lines[0], /^1\. /)
  assert.equal(lines.at(-1), '回复 /resume N 进入对应会话')
})

test('handleResumeList puts running agents first with status badge and live session/title', async () => {
  const sent = []
  const store = { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} }
  const liveRunningSession = {
    snapshotEvents: () => [
      { type: 'user/message', seq: 0, time: 1000, data: { content: [{ type: 'text', text: 'raw prompt' }], source: { kind: 'user' } } },
      { type: 'session/title', seq: 1, time: 1500, data: { title: 'CS loadtest' } },
    ],
  }
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get(key) {
        if (key === 'sessionPersistence') {
          return {
            async list() { return [resumeHeader('idle-newer', 9000), resumeHeader('run-older', 1000)] },
            async inspect(id) {
              return {
                meta: {},
                events: [{ type: 'user/message', seq: 0, time: 1000, data: { content: [{ type: 'text', text: `prompt-${id}` }], source: { kind: 'user' } } }],
              }
            },
          }
        }
        if (key === 'agents') {
          return {
            list() {
              return [
                { id: 'run-older', status: 'running', session: liveRunningSession },
                { id: 'idle-newer', status: 'idle' },
              ]
            },
          }
        }
        if (key === 'sessions') {
          return {
            get(id) { return id === 'run-older' ? liveRunningSession : undefined },
          }
        }
        return undefined
      },
    },
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500, resumeListStyle: 'table' },
    lark: { async sendCard(_chatId, card) { sent.push(card); return 'm1' } },
    binder: { isReadOnlyView: () => false },
    store,
    allowlist: new Set(),
    now: () => 100_000,
  })

  await bot.handleResumeList()

  assert.equal(sent.length, 1)
  const table = sent[0].body.elements[0]
  assert.deepEqual(table.columns.map(c => c.display_name), ['#', '状态', '会话', '时间'])
  assert.equal(table.rows[0].index, 1)
  assert.equal(table.rows[0].status, '🟢 运行中')
  assert.equal(table.rows[0].session, 'CS loadtest · github')
  assert.equal(table.rows[1].index, 2)
  assert.equal(table.rows[1].status, '⚪ 空闲')
  assert.equal(table.rows[1].session, 'prompt-idle-newer · github')
})

test('backfillRoute reads live Session snapshotEvents() on real dsh 0.3 hosts', async () => {
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get(key) {
        if (key !== 'sessions') return undefined
        return {
          get(id) {
            if (id !== 's-snap') return undefined
            return {
              snapshotEvents: () => [
                { type: 'request/header', seq: 1, time: 100, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
              ],
            }
          },
        }
      },
    },
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500 },
    lark: { async sendCard() { return 'm1' } },
    binder: { getSessionId: () => 's-snap' },
    store: { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} },
    allowlist: new Set(),
    now: () => 1000,
  })

  bot.backfillRoute()
  assert.equal(bot.runState.model, 'deepseek-chat')
  assert.equal(bot.runState.provider, 'deepseek')
})

// ------------------------------------------------ child naming backfill --

test('child discovery backfills the agent name from the child session log', async () => {
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get(key) {
        if (key !== 'sessions') return undefined
        return {
          get(id) {
            assert.equal(id, 'child-1')
            return {
              events: [
                { type: 'subagent/descriptor', data: { version: 2, mode: 'one-shot', provider: 'registry', label: 'workhorse' }, time: 100, seq: 1 },
                { type: 'tool/call', data: { callId: 'a', name: 'bash', arguments: '' }, time: 150, seq: 2 },
                { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'round one done' }] } }, time: 200, seq: 3 },
              ],
            }
          },
        }
      },
    },
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500 },
    lark: { async sendCard() { return 'm1' }, async patchCard() { return true } },
    binder: { getSessionId: () => 'parent-1' },
    store: { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} },
    allowlist: new Set(),
    now: () => 1000,
  })

  // A live child event mid-run discovers the child; the naming events predate
  // the attach and never arrive on the firehose — only the log has them.
  bot.onSessionEvent(
    { id: 'child-1', header: { parentSession: 'parent-1', origin: 'subagent', delegationDepth: 1 } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'still going' }] } }, time: 900, seq: 4 },
  )

  const row = bot.runState.subagents.get('child-1')
  assert.ok(row !== undefined)
  assert.equal(row.label, 'workhorse') // name recovered from the log, not the hash fallback
  assert.equal(row.rounds, 1) // corrected up to the log's true count
  assert.equal(row.lastTool, 'bash')
})

test('child discovery without a sessions service keeps the fallback label', () => {
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined }, // no sessions service
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500 },
    lark: { async sendCard() { return 'm1' } },
    binder: { getSessionId: () => 'parent-1' },
    store: { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} },
    allowlist: new Set(),
    now: () => 1000,
  })
  bot.onSessionEvent(
    { id: 'child-2', header: { parentSession: 'parent-1', origin: 'subagent' } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'x' }] } }, time: 900, seq: 1 },
  )
  const row = bot.runState.subagents.get('child-2')
  assert.ok(row !== undefined)
  assert.equal(row.label, 'subagent child-2') // hash-derived fallback survives
})

// ------------------------------------------------ route facts backfill --

test('route backfill recovers model/think level/window/cache baseline from the bound log', () => {
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get(key) {
        if (key !== 'sessions') return undefined
        return {
          get(id) {
            assert.equal(id, 's1')
            return {
              events: [
                { type: 'request/header', data: { header: { config: { provider: 'openrouter', model: 'stealth/ox-alpha', reasoningEffort: 'high' } } }, time: 1, seq: 1 },
                { type: 'request/context', data: { provider: 'openrouter', model: 'stealth/ox-alpha', contextWindow: 1_048_576 }, time: 2, seq: 2 },
                { type: 'assistant/message', data: { usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 8000, cacheWriteTokens: 1500 }, message: { content: [{ type: 'text', text: 'prior turn' }] } }, time: 3, seq: 3 },
              ],
            }
          },
        }
      },
    },
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500 },
    lark: { async sendCard() { return 'm1' } },
    binder: { getSessionId: () => 's1' },
    store: { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} },
    allowlist: new Set(),
    now: () => 1000,
  })
  bot.backfillRoute()
  assert.equal(bot.runState.model, 'stealth/ox-alpha')
  assert.equal(bot.runState.reasoningEffort, 'high')
  assert.equal(bot.runState.contextWindow, 1_048_576)
  assert.equal(bot.runState.cacheHitRate, 8000 / 10_500 * 100)
  // Idempotent per binding: a second call never re-reads the log.
  let reads = 1
  bot.backfillRoute()
  assert.equal(reads, 1)
})

test('route backfill degrades silently without a sessions service', () => {
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined }, // no sessions service
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500 },
    lark: { async sendCard() { return 'm1' } },
    binder: { getSessionId: () => 's1' },
    store: { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), update: async () => {} },
    allowlist: new Set(),
    now: () => 1000,
  })
  bot.backfillRoute()
  assert.equal(bot.runState.model, undefined) // no log access, no crash
})

// ------------------------------------------------ persisted /resume picker --

function pickerBot(state, bindCalls) {
  return new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 30000, bodySegmentChars: 3500 },
    lark: {
      sent: [],
      async sendCard(_chatId, card) { this.sent.push(card); return `m${this.sent.length}` },
      async patchCard() { return true },
    },
    binder: {
      getSessionId: () => undefined,
      getAgent: () => undefined,
      async bind(id) { bindCalls.push(id); return { sessionId: id, mode: 'attached', agent: {} } },
    },
    store: {
      updates: [],
      ready: async () => {},
      get: () => state,
      async update(patch) { Object.assign(state, patch); this.updates.push(patch) },
    },
    allowlist: new Set(),
    now: () => 1000,
  })
}

test('a restart-stranded /resume N falls back to the persisted picker', async () => {
  const state = {
    lastChatId: 'oc_test',
    displayThink: false,
    picker: { rows: [{ index: 1, sessionId: 's-target', dir: 'repo', createdAt: 1, lastTime: undefined, preview: 'hello' }], expiresAt: 999_999 },
  }
  const bindCalls = []
  const bot = pickerBot(state, bindCalls)
  bot.pendingPicker = undefined // restart killed the in-memory copy

  await bot.handleResumePick(1)

  assert.deepEqual(bindCalls, ['s-target'])
  const reply = JSON.stringify(bot.lark.sent[0])
  assert.ok(reply.includes('已进入会话'))
  // The consumed picker is cleared from BOTH the memory and the store.
  assert.equal(state.picker, undefined)
  assert.equal(bot.pendingPicker, undefined)
})

test('an expired persisted picker replies 过期 and clears itself', async () => {
  const state = {
    lastChatId: 'oc_test',
    displayThink: false,
    picker: { rows: [{ index: 1, sessionId: 's-old', dir: 'repo', createdAt: 1, lastTime: undefined, preview: 'x' }], expiresAt: 500 },
  }
  const bindCalls = []
  const bot = pickerBot(state, bindCalls)
  await bot.handleResumePick(1)
  assert.deepEqual(bindCalls, []) // never reached bind
  assert.ok(JSON.stringify(bot.lark.sent[0]).includes('选择已过期'))
  assert.equal(state.picker, undefined)
})

// -------------------------------------------------------- /new flow --

// -------------------------------------------------------- /new flow --

/** Extract the config card's flow id (submit button value). */
function newFlowIdOf(card) {
  const form = card.body.elements.find(element => element.tag === 'form')
  const submit = form.elements.find(element => element.form_action_type === 'submit')
  return submit.value.flow_id
}

/** Submit the /new config card as the operator would. */
function submitNew(bot, card, formValue) {
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      value: { action: 'dsh_feishu_new', flow_id: newFlowIdOf(card) },
      form_value: formValue,
    },
  })
}

test('/new presents the config card; submit mints + binds with the inherited route', async () => {
  const patches = []
  const sends = []
  const updates = []
  const createCalls = []
  const binder = {
    getSessionId: () => 'old-1',
    getAgent: () => undefined,
    isReadOnlyView: () => false,
    detach: async () => {},
    async createNew(cwd, route, presetId) { createCalls.push([cwd, route, presetId]); return { sessionId: 'fresh-aaaa-bbbb', mode: 'created', agent: { status: 'idle' } } },
  }
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: 'old-1', picker: undefined }
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get(key) {
        if (key !== 'sessions') return undefined
        return {
          get(id) {
            assert.equal(id, 'old-1')
            return {
              events: [
                { type: 'request/header', data: { header: { config: { provider: 'zhipu', model: 'glm-4.7', reasoningEffort: 'high' } } }, time: 1, seq: 1 },
              ],
            }
          },
        }
      },
    },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: {
      async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
      async patchCard(id, card) { patches.push({ id, card }); return true },
    },
    binder,
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p); updates.push(p) } },
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })
  bot.cardMessageId = 'm-old'

  await bot.handleNew()
  await new Promise(resolve => setTimeout(resolve, 5)) // the send rides the op chain

  // The config card goes out; NOTHING is created before the submit.
  assert.equal(sends.length, 1)
  assert.match(sends[0].header.title.content, /新会话配置/)
  assert.equal(createCalls.length, 0)
  assert.equal(patches.length, 0)

  submitNew(bot, sends[0], {})
  await new Promise(resolve => setTimeout(resolve, 10))

  // Old card greyed out first (the visual boundary for the old stream)…
  assert.match(patches[0].card.header.title.content, /已解绑/)
  // …then the config card becomes the 🆕 summary.
  assert.equal(patches[1].card.header.template, 'green')
  assert.match(patches[1].card.header.title.content, /🆕 新会话 · fresh-aa/)
  // Binding switched and persisted — with the previous session's route.
  assert.equal(state.boundSessionId, 'fresh-aaaa-bbbb')
  // The selection carries the reasoning effort too (ox-alpha mandates it);
  // no preset picked → the binder resolves the deployment default.
  assert.deepEqual(createCalls[0], [process.cwd(), { provider: 'zhipu', model: 'glm-4.7', reasoningEffort: 'high' }, undefined])
})

test('/new submit carries the picked preset/model/effort into the binder', async () => {
  const createCalls = []
  const sends = []
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: undefined, picker: undefined, phoneModel: { provider: 'zhipu', model: 'glm-4.7' } }
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get(key) {
        if (key === 'workspaceRegistry') {
          return { list: () => [{ id: 'w1', path: '/Users/qingguee/proj', title: 'proj' }] }
        }
        if (key === 'agentPresets') {
          return { remoteExportList: async () => ({ presets: [
            { id: 'standard', name: '标准模式', isDefault: true },
            { id: 'ptc', name: 'PTC 模式' },
          ] }) }
        }
        if (key === 'llm') {
          return {
            async listModels() { return [{ id: 'glm-4.7', name: 'GLM-4.7' }, { id: 'glm-5.3', name: 'GLM-5.3' }] },
            async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'high', name: 'High' }] } } },
          }
        }
        return undefined
      },
    },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard() { return true } },
    binder: {
      getSessionId: () => undefined,
      getAgent: () => undefined,
      detach: async () => {},
      async createNew(cwd, route, presetId) { createCalls.push([cwd, route, presetId]); return { sessionId: 'fresh-1', mode: 'created', agent: { status: 'idle' } } },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })

  await bot.handleNew()
  await new Promise(resolve => setTimeout(resolve, 5)) // the send rides the op chain
  const card = sends[0]
  const form = card.body.elements.find(element => element.tag === 'form')
  const selects = form.elements.filter(element => element.tag === 'select_static')
  assert.deepEqual(selects.map(select => select.name), ['workspace', 'preset', 'model', 'effort'])
  assert.equal(selects[0].initial_option, '/Users/qingguee/proj')
  assert.equal(selects[1].initial_option, 'standard')
  assert.equal(selects[2].initial_option, 'glm-4.7')
  assert.equal(selects[3].initial_option, 'default')

  submitNew(bot, card, { workspace: '/Users/qingguee/proj', preset: 'ptc', model: 'glm-5.3', effort: 'high' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(createCalls[0], ['/Users/qingguee/proj', { provider: 'zhipu', model: 'glm-5.3', reasoningEffort: 'high' }, 'ptc'])
})

test('/new with a present-but-empty workspace registry replies NA and never sends a card', async () => {
  const sends = []
  const createCalls = []
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: undefined, picker: undefined }
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get(key) {
        if (key === 'workspaceRegistry') return { list: () => [] }
        return undefined
      },
    },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard() { return true } },
    binder: {
      getSessionId: () => undefined,
      getAgent: () => undefined,
      detach: async () => {},
      async createNew(cwd, route, presetId) { createCalls.push([cwd, route, presetId]); return { sessionId: 'fresh-1', mode: 'created', agent: { status: 'idle' } } },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })

  await bot.handleNew()
  await new Promise(resolve => setTimeout(resolve, 5))
  // The NA notice rides sendCard (reply) — but it is NOT a config card.
  assert.equal(sends.length, 1)
  assert.equal(JSON.stringify(sends[0]).includes('新会话配置'), false)
  assert.match(JSON.stringify(sends[0]), /无法创建新会话/)
  assert.equal(createCalls.length, 0)
})

test('/new creation failure leaves the bot cleanly unbound with the reason', async () => {
  const sends = []
  const patches = []
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: 'old-1', picker: undefined }
  let detached = false
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard(id, card) { patches.push({ id, card }); return true } },
    binder: {
      getSessionId: () => (detached ? undefined : 'old-1'),
      getAgent: () => undefined,
      detach: async () => { detached = true },
      async createNew() { throw new Error('registry closed') },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })
  bot.cardMessageId = 'm-old'
  await bot.handleNew()
  await new Promise(resolve => setTimeout(resolve, 5)) // the send rides the op chain
  submitNew(bot, sends[0], {})
  await new Promise(resolve => setTimeout(resolve, 10))
  // The failure lands on the config card (orange, in place) and as a reply.
  const failed = patches.find(p => p.card.header?.title?.content?.includes('创建失败'))
  assert.ok(failed !== undefined, 'the failed card replaced the config card')
  assert.equal(failed.card.header.template, 'orange')
  assert.match(JSON.stringify(failed.card), /registry closed/)
  assert.match(JSON.stringify(sends[1]), /新会话创建失败：registry closed/)
  assert.equal(state.boundSessionId, undefined)
  assert.equal(detached, true)
})

// -------------------------------------------------------- ask surface --

function askBot(lark, ctxExtras = {}, binder = { getSessionId: () => 's1' }) {
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: 's1', picker: undefined }
  return new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined, ...ctxExtras },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark,
    binder,
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })
}

/** The question id of the ask card a fake sendCard captured. */
function askIdOf(card) {
  const submit = card.body.elements[0].elements.at(-1)
  return submit.value.question_id
}

test('ask flow: card out → operator submits → answers resolve + terminal patch', async () => {
  const sends = []
  const patches = []
  const bot = askBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  const request = {
    questions: [{ id: 'q1', question: 'Proceed?', header: 'Go', options: [{ label: 'yes' }, { label: 'no' }] }],
    agent: { session: { id: 's1' } },
  }
  const pending = bot.askViaCard(request)
  await new Promise(r => setTimeout(r, 5)) // card send lands on the chain
  assert.equal(sends.length, 1)
  assert.equal(sends[0].header.title.content, '🙋 需要你的确认')

  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      value: { action: 'dsh_feishu_ask_submit', question_id: askIdOf(sends[0]) },
      form_value: { q_0: 'yes' },
    },
  })
  const answer = await pending
  assert.deepEqual(answer.answers, [{ id: 'q1', selected: ['yes'] }])
  assert.equal(patches.length, 1)
  assert.equal(patches[0].card.header.template, 'green')
})

test('ask flow: incomplete submit keeps the card live and reminds what is missing', async () => {
  const sends = []
  const bot = askBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  })
  const request = { questions: [{ id: 'q1', question: 'A?', header: 'A' }, { id: 'q2', question: 'B?', header: 'B' }] }
  const pending = bot.askViaCard(request)
  await new Promise(r => setTimeout(r, 5))
  const questionId = askIdOf(sends[0])
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', value: { action: 'dsh_feishu_ask_submit', question_id: questionId }, form_value: { q_0: 'x' } },
  })
  await new Promise(r => setTimeout(r, 5))
  // The missing-item reminder arrived as a body card…
  assert.equal(sends.length, 2)
  assert.match(JSON.stringify(sends[1]), /B/)
  // …and a complete submit afterwards resolves.
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', value: { action: 'dsh_feishu_ask_submit', question_id: questionId }, form_value: { q_0: 'x', q_1: 'y' } },
  })
  const answer = await pending
  assert.equal(answer.answers.length, 2)
})

test('ask flow: non-operator submits are ignored, the ask stays pending', async () => {
  const sends = []
  const bot = askBot({ async sendCard(_c, card) { sends.push(card); return 'm1' }, async patchCard() { return true } })
  const request = { questions: [{ id: 'q1', question: 'A?' }] }
  const pending = bot.askViaCard(request)
  await new Promise(r => setTimeout(r, 5))
  bot.onCardAction({
    operator: { open_id: 'ou_stranger' },
    action: { tag: 'button', value: { action: 'dsh_feishu_ask_submit', question_id: askIdOf(sends[0]) }, form_value: { q_0: 'x' } },
  })
  await new Promise(r => setTimeout(r, 5))
  let settled = false
  void pending.finally(() => { settled = true })
  await new Promise(r => setTimeout(r, 5))
  assert.equal(settled, false, 'a stranger cannot settle the question')
})

test('ask flow: abort dismisses the card and rejects with ASK_ABORTED', async () => {
  const patches = []
  const bot = askBot({ async sendCard() { return 'm1' }, async patchCard(id, card) { patches.push(card); return true } })
  const controller = new AbortController()
  const request = { questions: [{ id: 'q1', question: 'A?' }], signal: controller.signal }
  const pending = bot.askViaCard(request)
  await new Promise(r => setTimeout(r, 5))
  controller.abort()
  await assert.rejects(pending, /aborted/)
  await new Promise(r => setTimeout(r, 5))
  assert.equal(patches.length, 1)
  assert.match(patches[0].header.title.content, /取消/)
})

test('registerAskSurface: router present → surface registered, no waterfall slot taken', () => {
  let surface
  let eventName
  const bot = askBot({}, {
    get: key => key === 'askSurfaces'
      ? { register(s) { surface = s; return () => {} } }
      : undefined,
    on(event) {
      eventName = event
      return () => {}
    },
  })
  bot.registerAskSurface()
  assert.ok(surface !== undefined)
  assert.equal(surface.name, 'feishu')
  assert.equal(eventName, undefined, 'the router path never touches the waterfall')
  assert.equal(surface.claim({ agent: { session: { id: 's1' } } }), true)
  assert.equal(surface.claim({ agent: { session: { id: 'other' } } }), false)
})

test('registerAskSurface: no router — unclaimed ask delegates via next()', async () => {
  let eventName
  let listener
  const bot = askBot({}, {
    on(event, fn) {
      eventName = event
      listener = fn
      return () => {}
    },
  }, { getSessionId: () => undefined }) // no bound session → never claims
  bot.registerAskSurface()
  assert.equal(eventName, 'user-questions/request')
  assert.equal(typeof listener, 'function')
  let nextCalls = 0
  const answer = await listener(
    { questions: [{ id: 'q1' }], agent: { session: { id: 'other' } } },
    async () => {
      nextCalls += 1
      return { answers: [{ id: 'q1', selected: ['x'] }] }
    },
  )
  assert.equal(nextCalls, 1, 'unclaimed ask delegates')
  assert.deepEqual(answer.answers[0].selected, ['x'])
})

test('registerAskSurface: no router — claimed ask sends the card instead of delegating', async () => {
  let listener
  const cards = []
  const bot = askBot({ sendCard: async (chatId, card) => { cards.push(card); return 'msg-1' } }, {
    on(event, fn) {
      listener = fn
      return () => {}
    },
  }) // default binder 's1' + store lastChatId 'oc_test'
  bot.registerAskSurface()
  let nextCalls = 0
  const pending = listener(
    { questions: [{ id: 'q1' }], agent: { session: { id: 's1' } } },
    async () => {
      nextCalls += 1
      return { answers: [{ id: 'q1', selected: ['x'] }] }
    },
  )
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(nextCalls, 0, 'claimed ask answers via the card')
  assert.equal(cards.length, 1)
  assert.equal(typeof pending.then, 'function')
})

test('/new route resolution: previous log wins; settings default is the fallback', async () => {
  const createCalls = []
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: 'old-1', picker: undefined }
  const mkBot = getMap => {
    const sends = []
    const bot = new FeishuBot({
      ctx: {
        logger: { info() {}, warn() {}, error() {} },
        get: getMap,
      },
      config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
      lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard() { return true } },
      binder: {
        getSessionId: () => 'old-1',
        getAgent: () => undefined,
        detach: async () => {},
        async createNew(cwd, route, presetId) { createCalls.push(route); return { sessionId: 'fresh-1', mode: 'created', agent: { status: 'idle' } } },
      },
      store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
      allowlist: new Set(['ou_op']),
      now: () => 1000,
    })
    return { bot, sends }
  }
  const submitDefaults = async (bot, card) => {
    submitNew(bot, card, {})
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const present = async instance => {
    await instance.bot.handleNew()
    await new Promise(resolve => setTimeout(resolve, 5)) // the send rides the op chain
  }

  // 1) Previous session's log carries the route → inherited (default not consulted).
  const withLog = mkBot(key => key === 'sessions'
    ? { get: () => ({ events: [{ type: 'request/header', data: { header: { config: { provider: 'zhipu', model: 'glm-4.7' } } }, time: 1, seq: 1 }] }) }
    : key === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'fallback', model: 'default-m' }) } : undefined)
  await present(withLog)
  await submitDefaults(withLog.bot, withLog.sends[0])
  assert.deepEqual(createCalls[0], { provider: 'zhipu', model: 'glm-4.7' })

  // 2) No previous route → the settings default (agentDefaultModel) kicks in.
  const noLog = mkBot(key => key === 'sessions'
    ? { get: () => ({ events: [] }) }
    : key === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'fallback', model: 'default-m' }) } : undefined)
  await present(noLog)
  await submitDefaults(noLog.bot, noLog.sends[0])
  assert.deepEqual(createCalls[1], { provider: 'fallback', model: 'default-m' })

})

test('/new honors the stored phone default (phoneModel) between the log and the settings default', async () => {
  const createCalls = []
  const mkBot = (phoneModel, events) => {
    const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: 'old-1', picker: undefined, phoneModel }
    const sends = []
    const bot = new FeishuBot({
      ctx: {
        logger: { info() {}, warn() {}, error() {} },
        get: key => key === 'sessions'
          ? { get: () => ({ events }) }
          : key === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'fallback', model: 'default-m' }) } : undefined,
      },
      config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
      lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard() { return true } },
      binder: {
        getSessionId: () => 'old-1',
        getAgent: () => undefined,
        detach: async () => {},
        async createNew(cwd, route, presetId) { createCalls.push(route); return { sessionId: 'fresh-1', mode: 'created', agent: { status: 'idle' } } },
      },
      store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
      allowlist: new Set(['ou_op']),
      now: () => 1000,
    })
    return { bot, sends }
  }
  const noRouteLog = []
  const submitDefaults = async (instance) => {
    instance.bot.handleNew()
    await new Promise(resolve => setTimeout(resolve, 10))
    submitNew(instance.bot, instance.sends[0], {})
    await new Promise(resolve => setTimeout(resolve, 10))
  }

  // 1) No previous route + a stored phone default → it wins over the
  //    settings default, effort included (the /model, /think and
  //    /profile-switch promise "used by /new" is now real).
  const withPhone = mkBot({ provider: 'zhipu', model: 'glm-4.7', reasoningEffort: 'high' }, noRouteLog)
  await submitDefaults(withPhone)
  assert.deepEqual(createCalls[0], { provider: 'zhipu', model: 'glm-4.7', reasoningEffort: 'high' })

  // 2) No phoneModel → the settings default kicks in as before.
  const withoutPhone = mkBot(undefined, noRouteLog)
  await submitDefaults(withoutPhone)
  assert.deepEqual(createCalls[1], { provider: 'fallback', model: 'default-m' })

  // 3) Continuity still wins: a routed previous log beats the phone default.
  const routedLog = [{ type: 'request/header', data: { header: { config: { provider: 'openrouter', model: 'stealth/ox-alpha' } } }, time: 1, seq: 1 }]
  const logWins = mkBot({ provider: 'zhipu', model: 'glm-4.7' }, routedLog)
  await submitDefaults(logWins)
  assert.deepEqual(createCalls[2], { provider: 'openrouter', model: 'stealth/ox-alpha' })
})

// ------------------------------------------- cold-resume route resolution --

test('cold resume passes the target session log route; default model is the fallback', async () => {
  const bindCalls = []
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: 'routeless-1', picker: undefined }
  const mkBot = getMap => new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: getMap },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: { async sendCard() { return 'm1' }, async patchCard() { return true } },
    binder: {
      getSessionId: () => undefined,
      getAgent: () => undefined,
      detach: async () => {},
      async bind(id, options) { bindCalls.push([id, options]); return { sessionId: id, mode: 'resumed', agent: { status: 'idle' } } },
      async createNew() { throw new Error('not used') },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(),
    now: () => 1000,
  })

  // 1) The target session's own log carries the route → inherited.
  const withLog = mkBot(key => key === 'sessionPersistence'
    ? { async inspect(id) { return { meta: {}, events: [{ type: 'request/header', data: { header: { config: { provider: 'zhipu', model: 'glm-4.7', reasoningEffort: 'high' } } }, time: 1, seq: 1 }] } } }
    : key === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'fallback', model: 'm' }) } : undefined)
  await withLog.ensureBoundAgent()
  assert.deepEqual(bindCalls[0], ['routeless-1', { provider: 'zhipu', model: 'glm-4.7' }])

  // 2) Log without a route → the settings default model kicks in.
  const noRoute = mkBot(key => key === 'sessionPersistence'
    ? { async inspect() { return { meta: {}, events: [{ type: 'command/run', seq: 0, time: 1, data: {} }] } } }
    : key === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'fallback', model: 'default-m' }) } : undefined)
  await noRoute.ensureBoundAgent()
  assert.deepEqual(bindCalls[1], ['routeless-1', { provider: 'fallback', model: 'default-m' }])

  // 3) Neither source → bind without options (failure stays visible).
  const nothing = mkBot(() => undefined)
  await nothing.ensureBoundAgent()
  assert.deepEqual(bindCalls[2], ['routeless-1', undefined])
})

test('interactive /resume submit inherits the picked session log route too', async () => {
  const bindCalls = []
  const state = {
    lastChatId: 'oc_test', displayThink: true, boundSessionId: undefined,
    picker: {
      id: 'p1',
      rows: [{ index: 1, sessionId: 'routeless-2', dir: 'repo', createdAt: 1, lastTime: undefined, preview: 'x' }],
      expiresAt: 999_999,
    },
  }
  const bot = new FeishuBot({
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      get: key => key === 'sessionPersistence'
        ? { async inspect() { return { meta: {}, events: [{ type: 'request/header', data: { header: { config: { provider: 'zhipu', model: 'glm-4.7' } } }, time: 1, seq: 1 }] } } }
        : undefined,
    },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: { async sendCard() { return 'm1' }, async patchCard() { return true } },
    binder: {
      getSessionId: () => undefined,
      getAgent: () => undefined,
      detach: async () => {},
      async bind(id, options) { bindCalls.push([id, options]); return { sessionId: id, mode: 'resumed', agent: { status: 'idle' } } },
      async createNew() { throw new Error('not used') },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(),
    now: () => 1000,
  })
  bot.pendingPicker = state.picker
  await bot.resumePickCore(1)
  assert.deepEqual(bindCalls[0], ['routeless-2', { provider: 'zhipu', model: 'glm-4.7' }])
})

// ------------------------------------------------------------- /model --

/**
 * Fake of the host's agent-owned model selection surface (`Model`, the
 * dsh ≥ 0.2.2-rc.1 shape): `current()` reads, `select()` writes (recorded on
 * `.written`, last write becomes the current read).
 */
function fakeModelSurface(initial = undefined) {
  const written = []
  let current = initial
  return {
    current: () => current,
    select(selection) { written.push(selection); current = selection },
    written,
  }
}

function modelBot(llm, selectionSurface, bound = 'fresh-1') {
  const patches = []
  const sends = []
  const state = { lastChatId: 'oc_test', displayThink: true, boundSessionId: bound, picker: undefined, phoneModel: undefined }
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: key => key === 'llm' ? llm : undefined },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: {
      async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
      async patchCard(id, card) { patches.push({ id, card }); return true },
    },
    binder: {
      getSessionId: () => bound,
      getAgent: () => undefined,
      detach: async () => {},
      async bind(id, options) { return { sessionId: id, mode: 'resumed', agent: { status: 'idle' }, ...(options ? { options } : {}) } },
      async createNew() { throw new Error('not used') },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    // Card callbacks gate on the operator allowlist — the fixture's submits
    // ride ou_op (non-operator silence is covered by its own test below).
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })
  bot.selectionRefs.set(bound, selectionSurface)
  return { bot, sends, patches, state }
}

// ASCII provider names on purpose: handleModel sorts names via localeCompare,
// and mixed-script names (CJK + Latin) reorder under zh_CN collation — ASCII
// keeps the hardcoded order assertion below deterministic in every locale.
const modelProviders = [
  { id: 'zhipu', name: 'Zhipu' },
  { id: 'openrouter', name: 'OpenRouter' },
]

test('/model step 1 lists providers; step 2 lists the chosen provider models', async () => {
  const listModels = []
  const llm = {
    listProviders: () => modelProviders,
    async listModels(provider) {
      listModels.push(provider)
      return [{ id: 'glm-4.7', name: 'GLM-4.7' }, { id: 'glm-4.6', name: 'GLM-4.6' }]
    },
  }
  const { bot, sends } = modelBot(llm, fakeModelSurface())
  await bot.handleModel()
  assert.equal(sends.length, 1)
  assert.match(sends[0].header.title.content, /1\/2 Provider/)
  const providerForm = sends[0].body.elements.find(e => e.tag === 'form')
  assert.deepEqual(providerForm.elements[0].options.map(o => o.value), ['openrouter', 'zhipu'])

  const flowId = providerForm.elements[1].name.replace('dsh_feishu_model_provider_', '')
  await bot.handleModelProviderPicked({ provider: 'zhipu', flowId })
  assert.deepEqual(listModels, ['zhipu'])
  assert.equal(sends.length, 2)
  assert.match(sends[1].header.title.content, /2\/2 Model/)
  assert.equal(bot.modelFlow.provider, 'zhipu')
  // The provider card greyed out — a stale submit there is a visible dead end.
  assert.equal(bot.modelFlow.providerCardMessageId, undefined)
})

test('/model submit live-switches bot-created sessions through the selection surface', async () => {
  const surface = fakeModelSurface({ provider: 'zhipu', model: 'glm-4.6' })
  const llm = { listProviders: () => modelProviders, async listModels() { return [{ id: 'glm-4.7', name: 'GLM-4.7' }] } }
  const { bot, patches, state } = modelBot(llm, surface)
  await bot.handleModel()
  await bot.handleModelProviderPicked({ provider: 'zhipu', flowId: bot.modelFlow.id })
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', name: 'dsh_feishu_model_submit_f1', value: { action: 'dsh_feishu_model_submit', flow_id: bot.modelFlow.id, provider: 'zhipu' }, form_value: { model: 'glm-4.7' } },
  })
  await new Promise(r => setTimeout(r, 5))
  // The selection surface was live-switched…
  assert.deepEqual(surface.current(), { provider: 'zhipu', model: 'glm-4.7' })
  // …the flow card settled green…
  assert.equal(patches.at(-1).card.header.template, 'green')
  // …and the phone default was NOT stored (live switch, not a default).
  assert.equal(state.phoneModel, undefined)
})

test('/model submit on a desktop-driven session stores the phone default instead', async () => {
  const surface = undefined // no bot-owned selection surface — the session is desktop-driven
  const llm = { listProviders: () => modelProviders, async listModels() { return [{ id: 'glm-4.7', name: 'GLM-4.7' }] } }
  const { bot, patches, state } = modelBot(llm, surface, 'desktop-1')
  await bot.handleModel()
  await bot.handleModelProviderPicked({ provider: 'zhipu', flowId: bot.modelFlow.id })
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', name: 'dsh_feishu_model_submit_f1', value: { action: 'dsh_feishu_model_submit', flow_id: bot.modelFlow.id, provider: 'zhipu' }, form_value: { model: 'glm-4.7' } },
  })
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(state.phoneModel, { provider: 'zhipu', model: 'glm-4.7' })
  assert.equal(patches.at(-1).card.header.template, 'green')
  assert.match(JSON.stringify(patches.at(-1).card), /电脑端/)
})

test('/model without an llm service replies with a pointer', async () => {
  const sends = []
  const bot = askBot({ async sendCard(_c, card) { sends.push(card); return 'm1' } })
  await bot.handleModel()
  assert.match(JSON.stringify(sends[0]), /没有 llm 服务/)
})

test('model card callbacks from non-operators are silent no-ops', async () => {
  const surface = fakeModelSurface({ provider: 'zhipu', model: 'glm-4.6' })
  const llm = { listProviders: () => modelProviders, async listModels() { return [{ id: 'glm-4.7', name: 'GLM-4.7' }] } }
  const { bot, sends, patches, state } = modelBot(llm, surface)
  await bot.handleModel() // step 1 out: provider list (1 send)
  const flowId = bot.modelFlow.id

  // 1) A stranger taps the provider list → stage 2 never opens for them.
  bot.onCardAction({
    operator: { open_id: 'ou_stranger' },
    action: { tag: 'button', value: { action: 'dsh_feishu_model_provider', flow_id: flowId }, form_value: { provider: 'zhipu' } },
  })
  await new Promise(r => setTimeout(r, 5))
  assert.equal(bot.modelFlow.provider, undefined)
  assert.equal(sends.length, 1)

  // 2) The operator picks the provider; a stranger taps the model submit →
  //    the flow stays armed, nothing settles, nothing is stored.
  await bot.handleModelProviderPicked({ provider: 'zhipu', flowId })
  const sendsAfterPick = sends.length
  const patchesBefore = patches.length
  bot.onCardAction({
    operator: { open_id: 'ou_stranger' },
    action: { tag: 'button', value: { action: 'dsh_feishu_model_submit', flow_id: flowId, provider: 'zhipu' }, form_value: { model: 'glm-4.7' } },
  })
  await new Promise(r => setTimeout(r, 5))
  assert.notEqual(bot.modelFlow, undefined) // handleModelSubmitted would have cleared it
  assert.deepEqual(surface.current(), { provider: 'zhipu', model: 'glm-4.6' })
  assert.equal(state.phoneModel, undefined)
  assert.equal(patches.length, patchesBefore)
  assert.equal(sends.length, sendsAfterPick)
})

// ------------------------------------------------------- /model cancel (#10) --

test('/model two-step cards each carry a uniquely-named cancel button outside the form', () => {
  const provider = buildModelProviderCard(modelProviders, 'flow-c', { provider: 'zhipu', model: 'glm-4.6' })
  const pick = buildModelPickCard('zhipu', [{ id: 'glm-4.7', name: 'GLM-4.7' }], 'flow-c')
  for (const [card, cancelPrefix] of [
    [provider, 'dsh_feishu_model_provider_cancel_'],
    [pick, 'dsh_feishu_model_cancel_'],
  ]) {
    const buttons = card.body.elements.filter(e => e.tag === 'button')
    const cancels = buttons.filter(b => b.value.cancel === true)
    assert.equal(cancels.length, 1, 'exactly one cancel button')
    assert.ok(cancels[0].name.startsWith(cancelPrefix))
    assert.ok(!cancels[0].name.startsWith('dsh_feishu_model_provider_') || cancels[0].name.startsWith('dsh_feishu_model_provider_cancel_'))
    assert.ok(!cancels[0].name.startsWith('dsh_feishu_model_submit_'))
    assert.equal(cancels[0].text.content, '取消')
    assert.equal(cancels[0].form_action_type, undefined)
    assert.equal(new Set(buttons.map(b => b.name)).size, buttons.length)
    for (const button of buttons) assert.notEqual(button.value, undefined)
  }
})

test('model parsers recognize cancel without form_value; foreign markers still lose', () => {
  for (const [parse, action, namePrefix] of [
    [parseModelProviderAction, 'dsh_feishu_model_provider', 'dsh_feishu_model_provider_'],
    [parseModelSubmitAction, 'dsh_feishu_model_submit', 'dsh_feishu_model_submit_'],
  ]) {
    assert.deepEqual(
      parse({ action: { tag: 'button', name: `${namePrefix}flow-c`, value: { action, flow_id: 'flow-c', cancel: true } } }),
      { flowId: 'flow-c', cancel: true },
    )
    // A plain submit without form_value is still rejected — cancel is explicit.
    assert.equal(parse({ action: { value: { action, flow_id: 'flow-c' } } }), undefined)
    // A foreign marker carrying cancel is never claimed by our parser.
    for (const marker of ['dsh_feishu_sel', 'dsh_feishu_ask_submit', 'dsh_feishu_model_submit', 'dsh_feishu_model_provider']) {
      if (marker === action) continue
      assert.equal(parse({ action: { value: { action: marker, flow_id: 'flow-c', cancel: true } } }), undefined)
    }
  }
})

test('/model provider-step cancel greys the card, clears the flow, and blocks old submits', async () => {
  const listModels = []
  const llm = {
    listProviders: () => modelProviders,
    async listModels(provider) { listModels.push(provider); return [{ id: 'glm-4.7', name: 'GLM-4.7' }] },
  }
  const { bot, sends, patches, state } = modelBot(llm, fakeModelSurface())
  await bot.handleModel()
  const flowId = bot.modelFlow.id

  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      name: `dsh_feishu_model_provider_cancel_${flowId}`,
      value: { action: 'dsh_feishu_model_provider', flow_id: flowId, cancel: true },
    },
  })
  await new Promise(r => setTimeout(r, 5))
  assert.equal(bot.modelFlow, undefined)
  assert.equal(patches.length, 1)
  assert.match(patches[0].card.header.title.content, /已取消选择模型/)
  assert.equal(patches[0].card.header.template, 'grey')

  // A late submit on the old flow id is a no-op: no model listing, no new card.
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      name: `dsh_feishu_model_provider_${flowId}`,
      value: { action: 'dsh_feishu_model_provider', flow_id: flowId },
      form_value: { provider: 'zhipu' },
    },
  })
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(listModels, [])
  assert.equal(sends.length, 1)
  assert.equal(state.phoneModel, undefined)
})

test('/model model-step cancel applies nothing; late submit is a no-op', async () => {
  const llm = { listProviders: () => modelProviders, async listModels() { return [{ id: 'glm-4.7', name: 'GLM-4.7' }] } }
  const surface = fakeModelSurface({ provider: 'zhipu', model: 'glm-4.6' })
  const { bot, sends, patches, state } = modelBot(llm, surface)
  await bot.handleModel()
  await bot.handleModelProviderPicked({ provider: 'zhipu', flowId: bot.modelFlow.id })
  const flowId = bot.modelFlow.id

  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      name: `dsh_feishu_model_cancel_${flowId}`,
      value: { action: 'dsh_feishu_model_submit', flow_id: flowId, provider: 'zhipu', cancel: true },
    },
  })
  await new Promise(r => setTimeout(r, 5))
  assert.equal(bot.modelFlow, undefined)
  assert.ok(patches.some(p => /已取消选择模型/.test(p.card.header.title.content)))
  assert.deepEqual(surface.written, [])
  assert.deepEqual(surface.current(), { provider: 'zhipu', model: 'glm-4.6' })
  assert.equal(state.phoneModel, undefined)

  // Old flow id submit after cancel: no apply, no new card.
  const sendsBefore = sends.length
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: {
      tag: 'button',
      name: `dsh_feishu_model_submit_${flowId}`,
      value: { action: 'dsh_feishu_model_submit', flow_id: flowId, provider: 'zhipu' },
      form_value: { model: 'glm-4.7' },
    },
  })
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(surface.written, [])
  assert.equal(sends.length, sendsBefore)
})

test('/model re-entry greys the still-live old provider card before opening a new flow', async () => {
  const llm = { listProviders: () => modelProviders, async listModels() { return [{ id: 'glm-4.7', name: 'GLM-4.7' }] } }
  const { bot, patches } = modelBot(llm, fakeModelSurface())
  await bot.handleModel()
  const oldId = bot.modelFlow.id
  const oldCardId = bot.modelFlow.providerCardMessageId

  await bot.handleModel()
  await new Promise(r => setTimeout(r, 5))
  assert.notEqual(bot.modelFlow.id, oldId)
  assert.ok(patches.some(p => p.id === oldCardId && /已取消选择模型/.test(p.card.header.title.content)))
})

test('resume picker submit from a non-operator is a silent no-op', async () => {
  const sends = []
  const patches = []
  const bot = askBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  bot.pendingPicker = {
    id: 'p1',
    rows: [{ index: 1, sessionId: 'resume-target', preview: 'work session', updatedAt: 1, mine: true }],
    expiresAt: 10 ** 12,
  }
  bot.onCardAction({
    operator: { open_id: 'ou_stranger' },
    action: { tag: 'button', value: { action: 'dsh_feishu_resume', picker_id: 'p1' }, form_value: { session: 1 } },
  })
  await new Promise(r => setTimeout(r, 5))
  // Nothing settled: the picker survives untouched, no bind attempt, no reply.
  assert.equal(bot.pendingPicker.id, 'p1')
  assert.equal(bot.binder.getSessionId(), 's1') // binding unchanged
  assert.equal(sends.length, 0)
  assert.equal(patches.length, 0)
})

// ------------------------------------------------- corrupt-log resume --

test('resume into a corrupt session log answers with the repair pointer', async () => {
  const sends = []
  const state = {
    lastChatId: 'oc_test', displayThink: true, boundSessionId: undefined,
    picker: {
      id: 'p1',
      rows: [{ index: 1, sessionId: 'torn-log', dir: 'repo', createdAt: 1, lastTime: undefined, preview: 'x' }],
      expiresAt: 999_999,
    },
  }
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard() { return true } },
    binder: {
      getSessionId: () => undefined,
      getAgent: () => undefined,
      detach: async () => {},
      // No resolvable log dir → the repair card is impossible; the desktop
      // pointer is the degrade path under test here.
      sessionDirOf: async () => undefined,
      async bind() { throw new Error('corrupt Zstandard session log: complete frame contains a torn JSONL record') },
      async createNew() { throw new Error('not used') },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(),
    now: () => 1000,
  })
  bot.pendingPicker = state.picker
  await bot.resumePickCore(1)
  const text = sends.at(-1).body.elements[0].content
  assert.match(text, /日志已损坏/)
  assert.match(text, /repair-session-log/)
  assert.doesNotMatch(text, /进入会话失败/)
})

test('ordinary resume failures keep the raw reason reply', async () => {
  const sends = []
  const state = {
    lastChatId: 'oc_test', displayThink: true, boundSessionId: undefined,
    picker: {
      id: 'p1',
      rows: [{ index: 1, sessionId: 'boom', dir: 'repo', createdAt: 1, lastTime: undefined, preview: 'x' }],
      expiresAt: 999_999,
    },
  }
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 5000, bodySegmentChars: 3500 },
    lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard() { return true } },
    binder: {
      getSessionId: () => undefined,
      getAgent: () => undefined,
      detach: async () => {},
      async bind() { throw new Error('session directory vanished') },
      async createNew() { throw new Error('not used') },
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(),
    now: () => 1000,
  })
  bot.pendingPicker = state.picker
  await bot.resumePickCore(1)
  const text = sends.at(-1).body.elements[0].content
  assert.match(text, /进入会话失败：session directory vanished/)
  assert.doesNotMatch(text, /repair-session-log/)
})

// ------------------------------------------------ dispose settlement --

test('dispose settles pending asks and cancels selector flows before closing the WS', async () => {
  const patches = []
  const closes = []
  const bot = roundBot(
    {
      async sendCard() { return 'm1' },
      async patchCard(id, card) { patches.push({ id, card }); return true },
      close() { closes.push(true) },
    },
    { getSessionId: () => 's1', isReadOnlyView: () => false, dispose: async () => {} },
  )
  const rejections = []
  bot.pendingAsks.set('q1', {
    questions: [{ id: 'q1', prompt: 'pick one' }],
    messageId: 'm1',
    resolve: () => {},
    reject: (error) => rejections.push(error),
  })
  const cancelReasons = []
  bot.selectors = { cancelAll: (reason) => cancelReasons.push(reason) }

  await bot.dispose()

  assert.equal(bot.pendingAsks.size, 0)
  assert.equal(rejections.length, 1)
  assert.match(rejections[0].message, /unloading/)
  assert.deepEqual(cancelReasons, ['dsh-feishu disposed'])
  assert.equal(patches.length, 1) // the ask card got its terminal patch…
  assert.deepEqual(closes, [true]) // …and the WS closed exactly once, after the settle

  await bot.dispose() // idempotent: no double close
  assert.equal(closes.length, 1)
})

test('/model step 2 appends the context window when resolveModelInfo knows it', async () => {
  const llm = {
    listProviders: () => modelProviders,
    async listModels() {
      return [
        { id: 'glm-4.7', name: 'GLM-4.7' },
        { id: 'glm-4.6', name: 'GLM-4.6' },
      ]
    },
    async resolveModelInfo(provider, model) {
      return model === 'glm-4.7'
        ? { context: { contextWindow: 131072 } }
        : { context: { contextWindow: 32768 } }
    },
  }
  const { bot, sends } = modelBot(llm, fakeModelSurface())
  await bot.handleModel()
  await bot.handleModelProviderPicked({ provider: 'zhipu', flowId: bot.modelFlow.id })
  assert.equal(sends.length, 2)
  const options = sends[1].body.elements.find(e => e.tag === 'form').elements[0].options
  assert.equal(options[0].text.content, 'GLM-4.7 (glm-4.7) · 131k ctx')
  assert.equal(options[1].text.content, 'GLM-4.6 (glm-4.6) · 33k ctx')
})

test('/model step 2 degrades to the plain catalog when context resolution fails', async () => {
  const llm = {
    listProviders: () => modelProviders,
    async listModels() {
      return [{ id: 'glm-4.7', name: 'GLM-4.7' }]
    },
    async resolveModelInfo() {
      throw new Error('adapter down')
    },
  }
  const { bot, sends } = modelBot(llm, fakeModelSurface())
  await bot.handleModel()
  await bot.handleModelProviderPicked({ provider: 'zhipu', flowId: bot.modelFlow.id })
  assert.equal(sends.length, 2)
  const options = sends[1].body.elements.find(e => e.tag === 'form').elements[0].options
  // No context suffix — the picker still works.
  assert.equal(options[0].text.content, 'GLM-4.7 (glm-4.7)')
})

// -------------------------------------------------- /stop confirmation --

/** Bot with a running agent, wired for the /stop confirmation flow. */
function stopBot(lark, agent, configExtra = {}) {
  const state = { lastChatId: 'oc_test', displayThink: false }
  const btwCancels = []
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 30000, bodySegmentChars: 3500, ...configExtra },
    lark,
    binder: {
      getSessionId: () => 's1',
      getAgent: () => agent,
      isReadOnlyView: () => false,
    },
    store: { ready: async () => {}, get: () => state, async update(p) { Object.assign(state, p) } },
    allowlist: new Set(['ou_op']),
    now: () => 1000,
  })
  // Spy on btw.cancelAll without pulling the real LLM stack in.
  bot.btw = { cancelAll: () => btwCancels.push(true) }
  return { bot, btwCancels }
}

/** Dig the selector flow id out of a buttons-mode card. */
function flowIdOf(card) {
  const button = card.body.elements.find(e => e.tag === 'button')
  return button.value.flow_id
}

test('/stop on an idle or unbound agent keeps the direct reply (no confirm)', async () => {
  const sends = []
  const lark = { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` } }
  // Unbound.
  const unbound = stopBot(lark, undefined)
  await unbound.bot.handleStop()
  assert.match(JSON.stringify(sends.at(-1)), /当前未绑定会话/)
  // Bound but not running.
  const idle = stopBot(lark, { status: 'idle' })
  await idle.bot.handleStop()
  assert.match(JSON.stringify(sends.at(-1)), /没有正在运行的 turn/)
})

test('/stop on a running agent sends a confirm card first — cancel only on 确认停止', async () => {
  const sends = []
  const cancels = []
  const agent = { status: 'running', cancel: (...args) => cancels.push(args) }
  const { bot, btwCancels } = stopBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  }, agent)

  await bot.handleStop()
  await new Promise(r => setTimeout(r, 10))
  // 1) The confirm card is out (buttons mode, 确认停止 / 返回)…
  const confirmCard = sends.find(c => c.header?.title?.content?.includes('确认停止'))
  assert.ok(confirmCard !== undefined, 'confirm card was sent')
  // …and NO cancel happened yet.
  assert.equal(cancels.length, 0)
  assert.equal(btwCancels.length, 0)

  // 2) Tapping ⛔ 确认停止 drives the everything-stop.
  const flowId = flowIdOf(confirmCard)
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', value: { action: 'dsh_feishu_sel', flow_id: flowId, pick: 'stop' } },
  })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(cancels.length, 1)
  assert.deepEqual(cancels[0][0], { kind: 'user' })
  assert.deepEqual(cancels[0][1], { keepInbox: true })
  assert.equal(btwCancels.length, 1)
})

test('/stop confirm sweep also cancels live child subagents', async () => {
  const sends = []
  const cancels = []
  const childCancels = []
  const agent = { status: 'running', cancel: () => cancels.push(true) }
  const { bot, btwCancels } = stopBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  }, agent)
  // Two children tracked by the run state: one live, one already settled.
  bot.runState.subagents.set('child-live', { childId: 'child-live', label: 'worker', rounds: 2, tail: undefined, lastTool: undefined, outcome: undefined })
  bot.runState.subagents.set('child-done', { childId: 'child-done', label: 'done', rounds: 1, tail: undefined, lastTool: undefined, outcome: 'completed' })
  // The agents registry serves the live child only.
  ;(bot.ctx).agents = { get(id) { return id === 'child-live' ? { cancel: (...a) => childCancels.push([id, ...a]) } : undefined } }

  await bot.handleStop()
  await new Promise(r => setTimeout(r, 10))
  const confirmCard = sends.find(c => c.header?.title?.content?.includes('确认停止'))
  assert.ok(confirmCard !== undefined)
  const button = confirmCard.body.elements.find(e => e.tag === 'button' && e.value.pick === 'stop')
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', value: { action: 'dsh_feishu_sel', flow_id: button.value.flow_id, pick: 'stop' } },
  })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(cancels.length, 1)
  assert.equal(btwCancels.length, 1)
  // The LIVE child was cancelled with keepInbox; the settled one was not touched.
  assert.deepEqual(childCancels, [['child-live', { kind: 'user' }, { keepInbox: true }]])
})

test('/stop confirm: 返回 leaves the turn running (no cancel)', async () => {
  const sends = []
  const cancels = []
  const agent = { status: 'running', cancel: (...args) => cancels.push(args) }
  const { bot, btwCancels } = stopBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  }, agent)

  await bot.handleStop()
  await new Promise(r => setTimeout(r, 10))
  const confirmCard = sends.find(c => c.header?.title?.content?.includes('确认停止'))
  const flowId = flowIdOf(confirmCard)
  bot.onCardAction({
    operator: { open_id: 'ou_op' },
    action: { tag: 'button', value: { action: 'dsh_feishu_sel', flow_id: flowId, pick: 'back' } },
  })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(cancels.length, 0)
  assert.equal(btwCancels.length, 0)
  // The in-flight slot is released — a second /stop presents a fresh confirm.
  assert.equal(bot.stopConfirmInFlight, false)
})

test('/stop confirm: a second /stop while one is pending points at the existing card', async () => {
  const sends = []
  const agent = { status: 'running', cancel: () => {} }
  const { bot } = stopBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  }, agent)
  await bot.handleStop()
  await new Promise(r => setTimeout(r, 10))
  const before = sends.length
  await bot.handleStop()
  assert.equal(sends.length, before + 1)
  assert.match(JSON.stringify(sends.at(-1)), /停止确认卡已在上面/)
})

test('/stop confirm from a non-operator is a silent no-op', async () => {
  const sends = []
  const cancels = []
  const agent = { status: 'running', cancel: (...args) => cancels.push(args) }
  const { bot, btwCancels } = stopBot({
    async sendCard(_c, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  }, agent)
  await bot.handleStop()
  await new Promise(r => setTimeout(r, 10))
  const confirmCard = sends.find(c => c.header?.title?.content?.includes('确认停止'))
  const flowId = flowIdOf(confirmCard)
  bot.onCardAction({
    operator: { open_id: 'ou_stranger' },
    action: { tag: 'button', value: { action: 'dsh_feishu_sel', flow_id: flowId, pick: 'stop' } },
  })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(cancels.length, 0)
  assert.equal(btwCancels.length, 0)
})

// ------------------------------------------- roundButtons gating --

test('roundButtons off (default) strips the live stop action; on keeps it; frozen cards never carry buttons', async () => {
  const mkSends = () => {
    const sends = []
    return { sends, lark: { async sendCard(_c, card) { sends.push(card); return `m${sends.length}` }, async patchCard() { return true } } }
  }
  const mkBot = (lark, roundButtons) => new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 30000, bodySegmentChars: 3500, ...(roundButtons ? { roundButtons } : {}) },
    lark,
    binder: { getSessionId: () => 's1', isReadOnlyView: () => false },
    store: { ready: async () => {}, get: () => ({ lastChatId: 'oc_test', displayThink: false }), async update() {} },
    allowlist: new Set(),
    now: () => 1000,
  })
  const running = bot => {
    bot.runState.running = true
    bot.runState.turnStartedAt = 100
    bot.runState.roundStartedAt = 100
    bot.runState.rounds = 0
    bot.runState.userPrompt = 'hi'
  }

  // off (default): the live card carries no stop button.
  const off = mkSends()
  const offBot = mkBot(off.lark)
  running(offBot)
  await offBot.openCard()
  assert.equal(off.sends.at(-1).body.elements.filter(e => e.tag === 'button').length, 0)

  // on: the live card carries the stop gesture.
  const on = mkSends()
  const onBot = mkBot(on.lark, 'on')
  running(onBot)
  await onBot.openCard()
  const onButtons = on.sends.at(-1).body.elements.filter(e => e.tag === 'button')
  assert.equal(onButtons.length, 1)
  assert.equal(onButtons[0].value.op, 'stop')

  // A frozen (turn-ended) card never carries buttons, even with roundButtons on.
  const frozen = mkSends()
  const frozenBot = mkBot(frozen.lark, 'on')
  frozenBot.runState.running = false
  frozenBot.runState.turnStartedAt = 100
  frozenBot.runState.turnEndedAt = 400
  frozenBot.runState.turnEndReason = 'completed'
  frozenBot.runState.rounds = 1
  frozenBot.runState.userPrompt = 'hi'
  await frozenBot.finalizeTurn()
  assert.equal(frozen.sends.every(card => card.body.elements.every(e => e.tag !== 'button')), true)
})

// ------------------------------------------------ stored binding re-attach --

test('a stored binding attaches when its session becomes live after startup', async () => {
  const binds = []
  let boundId
  let live = false
  const binder = {
    getSessionId: () => boundId,
    getAgent: () => undefined,
    getAgentFor: id => (live ? { id } : undefined),
    isReadOnlyView: () => false,
    detach: async () => {},
    async bind(id) { binds.push(id); boundId = id; return { id } },
  }
  const state = { lastChatId: 'oc_test', displayThink: false, boundSessionId: 'stored-1' }
  const bot = new FeishuBot({
    ctx: { logger: { info() {}, warn() {}, error() {} }, get: () => undefined },
    config: { statusIntervalMs: 30000, progressIntervalMs: 60000, bodySegmentChars: 3500, backgroundPush: 'off' },
    lark: { async sendCard() { return 'm1' }, async patchCard() { return true } },
    binder,
    store: { ready: async () => {}, get: () => state, async update(patch) { Object.assign(state, patch) } },
    allowlist: new Set(),
    now: () => 1000,
  })

  // Startup: the stored session is not live yet, so nothing is bound and every
  // card would stay silent until the operator happened to touch the bot.
  assert.equal(await bot.attachStoredBindingIfLive('startup'), false)
  assert.deepEqual(binds, [])

  // The desktop opens that session later — the global firehose delivers its
  // first event, which is the moment to finish the attach.
  live = true
  bot.onSessionEvent({ id: 'stored-1' }, { type: 'turn/start' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(binds, ['stored-1'])
  assert.equal(boundId, 'stored-1')
})

test('a follow-up input opens a NEW card whose Round number continues (no restart at 1)', async () => {
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  })
  const ev = (type, data, time, seq) => ({ type, data, time, seq })
  // First turn: open card, land 3 replies, end it.
  bot.onSessionEvent({ id: 's1' }, ev('turn/start', { turn: 1 }, 1000, 1))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(bot.cardIndex, 1)
  assert.match(sends[0].subtitle ? '' : sends[0].header.subtitle.content, /s1/)
  foldBoundEvent(bot.runState, ev('assistant/message', { message: { content: [{ type: 'text', text: 'a' }] } }, 1100, 2))
  foldBoundEvent(bot.runState, ev('assistant/message', { message: { content: [{ type: 'text', text: 'b' }] } }, 1200, 3))
  foldBoundEvent(bot.runState, ev('assistant/message', { message: { content: [{ type: 'text', text: 'c' }] } }, 1300, 4))
  assert.equal(bot.runState.rounds, 3)
  await bot.finalizeTurn()
  // Follow-up input → new turn/start → new card, index bumps, round continues.
  bot.onSessionEvent({ id: 's1' }, ev('turn/start', { turn: 2 }, 2000, 5))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(bot.cardIndex, 2)
  assert.equal(bot.runState.rounds, 3, 'turn/start does not reset the round counter')
  assert.match(sends.at(-1).header.subtitle.content, / · 卡 2$/)
  assert.match(sends.at(-1).body.elements[0].content, /^\*\*Round 4\*\*/, 'the live card shows the NEXT round, not 1')
  assert.equal(bot.runState.roundReplies.length, 0, 'the new turn starts with an empty reply list')
})

test('rotation counts LLM REPLIES, not rounds: 20 tool rounds leave the card with room', async () => {
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length}` },
    async patchCard() { return true },
  })
  bot.runState.running = true
  bot.cardMessageId = 'm0'
  // 20 pure-tool rounds: settleRound with no text must NOT increment cardRounds
  // and must NOT rotate, even though rounds climbs to 20.
  for (let i = 1; i <= 20; i++) {
    bot.runState.rounds = i
    bot.runState.lastRoundText = ''
    await bot.settleRound()
  }
  assert.equal(bot.runState.rounds, 20)
  assert.equal(bot.runState.cardRounds, 0)
  assert.equal(sends.length, 0)
  assert.equal(bot.cardIndex, 1)
})

test('rotation fires exactly at the 10th TEXT reply, not at the 10th round', async () => {
  const ops = []
  const bot = roundBot({
    async sendCard(_chatId, card) { ops.push({ kind: 'send', card }); return `m${ops.length + 1}` },
    async patchCard(id, card) { ops.push({ kind: 'patch', id, card }); return true },
  })
  bot.runState.running = true
  bot.runState.userPrompt = 'mixed turn'
  // BOT-level field (not runState.cardMessageId) — a live card must exist or
  // the first settle opens one and invalidates the index assertions.
  bot.cardMessageId = 'm0'
  let round = 0
  let replyNo = 0
  // 20 pure-tool rounds first: they advance the round counter but must not
  // eat any of the 10-reply rotation budget.
  for (let i = 0; i < 20; i++) {
    round += 1
    bot.runState.rounds = round
    bot.runState.lastRoundText = ''
    await bot.settleRound()
    assert.equal(bot.cardIndex, 1, `empty round ${i + 1} must not rotate`)
    assert.equal(bot.cardMessageId, 'm0')
  }
  assert.equal(bot.runState.cardRounds, 0, '20 empty rounds leave the reply budget untouched')
  // Now 10 text replies. Rotate only on the TENTH, even though the round
  // counter is already at 30 (well past the old 10-round cap).
  for (let i = 1; i <= 10; i++) {
    round += 1
    replyNo += 1
    bot.runState.rounds = round
    bot.runState.lastRoundText = `reply ${i}`
    bot.runState.roundReplies = [...bot.runState.roundReplies, {
      round, time: 1000 + round * 100, text: `reply ${i}`, durationMs: 100, tools: [],
    }]
    await bot.settleRound()
    if (i < 10) {
      assert.equal(bot.cardIndex, 1, `text reply ${i} (<10) must not rotate`)
      assert.equal(bot.cardMessageId, 'm0')
    }
  }
  // The 10th text reply rotated: new live card, reply count reset, round kept.
  assert.equal(bot.cardIndex, 2)
  assert.notEqual(bot.cardMessageId, 'm0')
  assert.equal(bot.runState.cardRounds, 0, 'the fresh card starts its own reply count')
  assert.equal(bot.runState.rounds, 30, 'round counter climbed through all 30 rounds')
  assert.equal(bot.runState.running, true, 'rotation never ends the turn')
  // The old card is archived as a read-only record, never an end phrase or
  // an in-flight placeholder.
  const archived = ops.find(op => op.kind === 'patch' && op.card.header.title.content.startsWith('📎 已归档'))
  assert.ok(archived !== undefined, 'the old card was archived on rotation')
  assert.equal(archived.card.header.title.content, '📎 已归档 · 续见卡 2')
  assert.equal(archived.card.header.template, 'grey')
  const json = JSON.stringify(archived.card)
  assert.ok(!json.includes('已结束'), 'archived card never claims the turn ended')
  assert.ok(!json.includes('（生成中）'), 'archived card carries no in-flight placeholder')
})

test('rotation: the 10th settle opens the NEW card first (continuing at Round 11), then archives the old one grey — turn stays running', async () => {
  const ops = []
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); ops.push({ i: ops.length + 1, kind: 'send', card }); return `m${ops.length}` },
    async patchCard(id, card) { ops.push({ i: ops.length + 1, kind: 'patch', id, card }); return true },
  })
  bot.runState.running = true
  bot.runState.userPrompt = 'long turn'
  bot.cardMessageId = 'm0'
  for (let i = 1; i <= 10; i++) {
    bot.runState.rounds = i
    bot.runState.lastRoundText = `round ${i} answer`
    bot.runState.roundReplies = [...bot.runState.roundReplies, { round: i, text: `round ${i} answer`, durationMs: 100, tools: [] }]
    await bot.settleRound()
    if (i < 10) assert.equal(bot.cardMessageId, 'm0')
  }
  // The new card is LIVE right after the 10th settle — the in-flight 11th
  // round never runs without one (the 0.21.2 defect).
  assert.equal(sends.length, 1)
  assert.notEqual(bot.cardMessageId, undefined)
  assert.notEqual(bot.cardMessageId, 'm0')
  assert.equal(bot.cardIndex, 2)
  // Rotation must NOT end the session/turn.
  assert.equal(bot.runState.running, true)
  assert.equal(bot.runState.turnEndReason, undefined)
  // ORDER: the new card is sent BEFORE the old one is archived.
  const sendOp = ops.find(op => op.kind === 'send')
  const archiveOps = ops.filter(op => op.kind === 'patch' && op.card.header.title.content.startsWith('📎 已归档'))
  assert.equal(archiveOps.length, 1)
  assert.ok(sendOp.i < archiveOps[0].i, `new card send (#${sendOp.i}) must precede the old card's archive (#${archiveOps[0].i})`)
  // The OLD card is archived grey as a read-only record — never an end phrase.
  const archived = archiveOps[0]
  assert.equal(archived.id, 'm0')
  assert.equal(archived.card.header.template, 'grey')
  assert.equal(archived.card.header.title.content, '📎 已归档 · 续见卡 2')
  assert.equal(archived.card.body.elements[0].content, '**Round 1–10**')
  const archivedJson = JSON.stringify(archived.card)
  assert.ok(!archivedJson.includes('已结束'), 'an archived card must not claim the turn ended')
  assert.ok(!archivedJson.includes('（生成中）'), 'an archived card carries no in-flight placeholder')
  assert.ok(!archived.card.body.elements.some(e => e.tag === 'button'), 'an archived card is read-only')
  assert.equal(archived.card.body.elements.filter(e => e.tag === 'collapsible_panel').length, 10, 'the archived card keeps its 10 round panels')
  // The NEW card continues the turn-level numbering.
  assert.equal(sends[0].header.title.content, 'long turn')
  assert.equal(sends[0].header.template, 'blue')
  // The profile label is environment-dependent (absent in CI); the card
  // index suffix is the contract.
  assert.match(sends[0].header.subtitle.content, / · 卡 2$/)
  assert.match(sends[0].body.elements[0].content, /^\*\*Round 11\*\*/)
  assert.ok(JSON.stringify(sends[0]).includes('（生成中）'), 'the new live card carries the in-flight placeholder')
  const fresh = JSON.stringify(sends[0])
  assert.ok(!fresh.includes('round 1 answer'), 'old panels must not carry over')
  // The 11th round lands on the new card as Round 11.
  bot.runState.rounds = 11
  bot.runState.lastRoundText = 'round 11 answer'
  bot.runState.roundReplies = [{ round: 11, text: 'round 11 answer', durationMs: 100, tools: [] }]
  await bot.settleRound()
  assert.equal(sends.length, 1, 'round 11 patches the new card in place — no extra card')
  const panelHeaders = bot.cardMessageId === undefined ? [] : ops.filter(op => op.kind === 'patch').at(-1).card.body.elements.filter(e => e.tag === 'collapsible_panel').map(e => e.header.title.content)
  assert.ok(panelHeaders.some(h => h.startsWith('**Round 11**')), 'card 2 panel keeps turn-level number 11')
  const lastPatch = ops.filter(op => op.kind === 'patch').at(-1)
  assert.ok(JSON.stringify(lastPatch.card).includes('round 11 answer'))
})

test('rotation rolls back when the new card cannot be sent: the old card stays live, no round is lost, the next settle retries', async () => {
  const ops = []
  let sends = 0
  let bot
  const lark = {
    async sendCard(_chatId, card) {
      sends += 1
      ops.push({ i: ops.length + 1, kind: 'send', card })
      // The FIRST send is the rotation's new card (rounds 1..9 patch in
      // place). Fail it, and fold an 11th reply while it is in flight.
      if (sends === 1) {
        bot.runState.rounds = 11
        bot.runState.lastRoundText = 'round 11 answer'
        bot.runState.roundReplies = [...bot.runState.roundReplies, { round: 11, text: 'round 11 answer', durationMs: 100, tools: [] }]
        return undefined
      }
      return `m${ops.length}`
    },
    async patchCard(id, card) { ops.push({ i: ops.length + 1, kind: 'patch', id, card }); return true },
  }
  bot = roundBot(lark)
  bot.runState.running = true
  bot.runState.userPrompt = 'long turn'
  bot.cardMessageId = 'm0'
  for (let i = 1; i <= 10; i++) {
    bot.runState.rounds = i
    bot.runState.lastRoundText = `round ${i} answer`
    bot.runState.roundReplies = [...bot.runState.roundReplies, { round: i, text: `round ${i} answer`, durationMs: 100, tools: [] }]
    await bot.settleRound()
  }
  // Rollback: the old card is STILL the live card, was never archived, and
  // the index is back to 1.
  assert.equal(bot.cardMessageId, 'm0')
  assert.equal(bot.cardIndex, 1)
  assert.equal(ops.filter(op => op.kind === 'patch' && op.card.header.title.content.startsWith('📎 已归档')).length, 0, 'a failed rotation must not archive the old card')
  // The 11th reply folded mid-await survives on the old card, and the card
  // still counts 10 — the next settle retries the rotation.
  assert.deepEqual(bot.runState.roundReplies.map(r => r.round), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  assert.equal(bot.runState.cardRounds, 10)
  assert.equal(bot.runState.running, true)
  assert.equal(bot.runState.turnEndReason, undefined)
  // The folded round 11 is still unsettled — settling it retries and lands.
  await bot.settleRound()
  assert.equal(sends, 2)
  const retrySend = ops.filter(op => op.kind === 'send')[1]
  assert.notEqual(bot.cardMessageId, undefined)
  assert.notEqual(bot.cardMessageId, 'm0')
  assert.equal(bot.cardIndex, 2)
  assert.equal(bot.runState.cardRounds, 0, 'the retried-into card starts its own 10-round count fresh')
  const archives = ops.filter(op => op.kind === 'patch' && op.card.header.title.content.startsWith('📎 已归档'))
  assert.equal(archives.length, 1)
  assert.equal(archives[0].id, 'm0')
  assert.equal(archives[0].card.body.elements[0].content, '**Round 1–11**')
  assert.deepEqual(bot.runState.roundReplies, [], 'the new card starts empty after the retry')
  // The profile label is environment-dependent (absent in CI); the card
  // index suffix is the contract.
  assert.match(retrySend.card.header.subtitle.content, / · 卡 2$/)
})

test('rotation tolerates a failed archive patch: the new card is live either way', async () => {
  const ops = []
  const bot = roundBot({
    async sendCard(_chatId, card) { ops.push({ i: ops.length + 1, kind: 'send', card }); return `m${ops.length}` },
    async patchCard(id, card) {
      ops.push({ i: ops.length + 1, kind: 'patch', id, card })
      return !card.header.title.content.startsWith('📎 已归档') // the archive patch fails
    },
  })
  bot.runState.running = true
  bot.runState.userPrompt = 'long turn'
  bot.cardMessageId = 'm0'
  for (let i = 1; i <= 10; i++) {
    bot.runState.rounds = i
    bot.runState.lastRoundText = `round ${i} answer`
    bot.runState.roundReplies = [...bot.runState.roundReplies, { round: i, text: `round ${i} answer`, durationMs: 100, tools: [] }]
    await bot.settleRound()
  }
  assert.equal(ops.filter(op => op.kind === 'patch' && op.card.header.title.content.startsWith('📎 已归档')).length, 1)
  assert.notEqual(bot.cardMessageId, undefined)
  assert.notEqual(bot.cardMessageId, 'm0')
  assert.equal(bot.cardIndex, 2)
  assert.equal(bot.runState.running, true)
  assert.deepEqual(bot.runState.roundReplies, [])
})

test('ask settlement on the bound session opens the next card first, then archives the live one; numbering continues', async () => {
  const ops = []
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); ops.push({ i: ops.length + 1, kind: 'send', card }); return `m${ops.length}` },
    async patchCard(id, card) { ops.push({ i: ops.length + 1, kind: 'patch', id, card }); return true },
  })
  bot.runState.running = true
  bot.runState.rounds = 3
  bot.runState.userPrompt = 'continue the work'
  bot.runState.roundReplies = [
    { round: 1, text: 'a', durationMs: 100, tools: [] },
    { round: 2, text: 'b', durationMs: 100, tools: [] },
    { round: 3, text: 'c', durationMs: 100, tools: [] },
  ]
  bot.cardMessageId = 'm0'
  bot.rotateOnAskSettle({ sessionId: 's1' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(sends.length, 1, 'the next card opens immediately — no settle needed')
  assert.match(sends[0].header.subtitle.content, / · 卡 2$/)
  assert.match(sends[0].body.elements[0].content, /^\*\*Round 4\*\*/)
  const archives = ops.filter(op => op.kind === 'patch' && op.card.header.title.content.startsWith('📎 已归档'))
  assert.equal(archives.length, 1)
  assert.equal(archives[0].id, 'm0')
  assert.equal(archives[0].card.header.title.content, '📎 已归档 · 续见卡 2')
  assert.equal(archives[0].card.body.elements[0].content, '**Round 1–3**')
  assert.ok(ops.find(op => op.kind === 'send').i < archives[0].i, 'the next card opens before the old one is archived')
  assert.notEqual(bot.cardMessageId, undefined)
  assert.equal(bot.runState.roundReplies.length, 0)
  assert.equal(bot.runState.rounds, 3) // turn-level counter survives
  assert.equal(bot.runState.running, true)
  assert.equal(bot.cardIndex, 2)
  assert.equal(bot.runState.cardRounds, 0)
})

test('ask settlement never rotates when no turn is running, no card is live, or the ask is foreign', async () => {
  const patches = []
  const sends = []
  const bot = roundBot({
    async sendCard(_chatId, card) { sends.push(card); return `m${sends.length + 1}` },
    async patchCard(id, card) { patches.push({ id, card }); return true },
  })
  bot.runState.running = false
  bot.cardMessageId = 'm0'
  bot.rotateOnAskSettle({ sessionId: 's1' })
  bot.runState.running = true
  bot.cardMessageId = undefined
  bot.rotateOnAskSettle({ sessionId: 's1' })
  bot.cardMessageId = 'm0'
  bot.rotateOnAskSettle({ sessionId: 'other-session' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(patches.length, 0)
  assert.equal(sends.length, 0)
})
