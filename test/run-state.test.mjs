import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyChildBackfill,
  applyRouteBackfill,
  backfillFromChildLog,
  backfillRouteFromLog,
  beginCard,
  beginRound,
  contextTokensEstimate,
  foldBoundEvent,
  foldBoundStreamChunk,
  foldChildEvent,
  foldChildStreamChunk,
  foldRequestError,
  foldTurnStopping,
  finalReplyText,
  initialRunState,
  planTodosOf,
  reasoningTail,
  streamingTextTail,
  subagentDisplayLabel,
  subagentRows,
  toolResultFailed,
} from '../lib/run-state.js'

function event(type, data, time, seq) {
  return { type, data, time, seq }
}

function chunk(type, text) {
  return { chunk: { type, text } }
}

test('a full turn folds into counters, body and final reason', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundStreamChunk(state, chunk('reasoning-delta', 'thinking...\nabout it').chunk, 1100)
  foldBoundEvent(state, event('tool/call', { callId: 'c1', name: 'bash', arguments: '{}' }, 1200, 3))
  foldBoundEvent(state, event('tool/result', { callId: 'c1', message: { content: [{ toolCallId: 'c1', isError: false, content: [] }] } }, 2400, 4))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'first answer' }] } }, 2500, 5))
  foldBoundEvent(state, event('tool/call', { callId: 'c2', name: 'read', arguments: '{}' }, 2600, 6))
  foldBoundEvent(state, event('tool/result', { callId: 'c2', message: { content: [{ toolCallId: 'c2', isError: true, content: [] }] } }, 2700, 7))
  foldBoundEvent(state, event('todo/write', { todos: [
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'in_progress' },
  ] }, 2800, 8))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'final\nanswer' }] } }, 2900, 9))
  foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 3000, 10))

  assert.equal(state.running, false)
  assert.equal(state.turnEndReason, 'completed')
  assert.equal(state.rounds, 2)
  assert.equal(state.toolsDone, 1)
  assert.equal(state.toolsFailed, 1)
  assert.equal(state.toolHistory.length, 2)
  assert.deepEqual(state.toolHistory[1], { name: 'read', ok: false, durationMs: 100 })
  assert.equal(state.todo.length, 2)
  assert.equal(state.lastAssistantLine, 'answer')
  assert.equal(state.lastRoundText, 'final\nanswer')
  // Round boundaries: round 1 ran 1000→2500, round 2 2500→2900.
  assert.equal(state.rounds, 2)
  assert.equal(state.lastRoundDurationMs, 400)
  assert.equal(state.roundStartedAt, 2900)
  assert.equal(reasoningTail(state), 'about it')
  // thinkingSince is a live-phase marker: cleared by the landed assistant
  // messages and by turn/end — not retained after the turn.
  assert.equal(state.thinkingSince, undefined)
})

test('latest user prompt and every non-empty round reply survive across rounds', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'original question' }] }, 1010, 2))
  // Non-human sources never replace the header prompt.
  foldBoundEvent(state, event('user/message', { source: { kind: 'goal' }, content: [{ type: 'text', text: 'goal injected' }] }, 1020, 3))
  foldBoundEvent(state, event('user/message', { source: { kind: 'tool' }, content: [{ type: 'text', text: 'tool result injected' }] }, 1030, 4))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'first reply' }] } }, 1500, 5))
  // A mid-turn steer becomes the NEW header prompt; the first reply stays.
  foldBoundEvent(state, event('user/message', { source: { kind: 'steering' }, content: [{ type: 'text', text: 'course corrected' }] }, 1600, 6))
  beginRound(state)
  assert.equal(state.userPrompt, 'course corrected')
  assert.equal(state.roundReplies.length, 1)
  assert.deepEqual(state.roundReplies[0], { round: 1, time: 1500, text: 'first reply', durationMs: 500, tools: [] })
  // Empty-text (pure tool) rounds advance the counter but take NO reply panel.
  foldBoundEvent(state, event('assistant/message', { message: { content: [] } }, 1800, 7))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'second reply' }] } }, 2100, 8))
  foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 2200, 9))
  assert.equal(state.rounds, 3) // counter climbed through the empty round
  // Only the two text replies occupy panels; the empty round left no gap.
  assert.deepEqual(state.roundReplies.map(r => r.round), [1, 3])
  assert.deepEqual(state.roundReplies.map(r => r.text), ['first reply', 'second reply'])
  assert.deepEqual(state.roundReplies.map(r => r.time), [1500, 2100])
  assert.deepEqual(state.roundReplies.map(r => r.durationMs), [500, 300])
  // The NEXT turn clears the per-turn fields but NOT the session-level round
  // counter — a follow-up input starts at Round 4, never back at Round 1.
  foldBoundEvent(state, event('turn/start', { turn: 2 }, 3000, 10))
  assert.equal(state.userPrompt, undefined)
  assert.equal(state.rounds, 3) // survives turn/start
  assert.deepEqual(state.roundReplies, [])
})

test('turn/start resets every per-turn field', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'x' }] } }, 1100, 2))
  foldBoundEvent(state, event('tool/call', { callId: 'c', name: 'bash', arguments: '' }, 1200, 3))
  foldBoundEvent(state, event('todo/write', { todos: [{ content: 't', status: 'pending' }] }, 1300, 4))
  foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 1400, 5))
  foldBoundEvent(state, event('turn/start', { turn: 2 }, 2000, 6))

  assert.equal(state.running, true)
  // `rounds` is a SESSION-level counter (like tool calls): turn/start no
  // longer resets it, so the second turn starts at the round it reached.
  assert.equal(state.rounds, 1)
  assert.equal(state.currentTool, undefined)
  assert.equal(state.todo, undefined)
  assert.equal(state.toolHistory.length, 0)
  assert.equal(state.lastRoundText, '')
  assert.equal(state.lastRoundDurationMs, undefined)
})

test('llm/retry counters update and assistant/message clears them', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('llm/retry', { retry: 1, maxRetries: 5 }, 1100, 2))
  assert.equal(state.retries, 1)
  assert.equal(state.maxRetries, 5)
  foldBoundEvent(state, event('llm/retry', { retry: 2, maxRetries: 5 }, 1200, 3))
  assert.equal(state.retries, 2)
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'ok' }] } }, 1300, 4))
  assert.equal(state.retries, 0)
  assert.equal(state.maxRetries, undefined)
})

test('reasoning buffer is capped', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  const big = 'x'.repeat(6000)
  foldBoundStreamChunk(state, chunk('reasoning-delta', big).chunk, 1100)
  foldBoundStreamChunk(state, chunk('reasoning-delta', big).chunk, 1200)
  foldBoundStreamChunk(state, chunk('reasoning-delta', big).chunk, 1300)
  assert.ok(state.reasoningBuffer.length <= 8192)
  assert.equal(reasoningTail(state), 'x'.repeat(4096).slice(0, 4096))
})

test('workflow agent-start/end track children on the parent fold', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 1, label: 'workhorse', childId: 'child1' }, 1100, 2))
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 2, label: 'oldfox', childId: 'child2' }, 1200, 3))
  foldBoundEvent(state, event('tool-workflow/agent-end', { runId: 'r', seq: 2, outcome: 'completed' }, 1300, 4))
  const rows = subagentRows(state)
  assert.equal(rows.length, 2)
  // Running children sort before settled ones.
  assert.equal(rows[0].childId, 'child1')
  assert.equal(rows[0].outcome, undefined)
  assert.equal(rows[1].childId, 'child2')
  assert.equal(rows[1].outcome, 'completed')
})

test('child fold counts rounds and keeps the content tail', () => {
  const state = initialRunState()
  foldChildStreamChunk(state, 'child1', chunk('text-delta', 'working\non it').chunk)
  foldChildEvent(state, 'child1', event('assistant/message', { message: { content: [{ type: 'text', text: 'step done' }] } }, 1200, 3))
  foldChildEvent(state, 'child1', event('tool/call', { callId: 'c', name: 'grep', arguments: '' }, 1300, 4))
  const row = state.subagents.get('child1')
  assert.equal(row.rounds, 1)
  assert.equal(row.tail, 'step done')
  assert.equal(row.lastTool, 'grep')
  // Child turn/end settles it.
  foldChildEvent(state, 'child1', event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 1400, 5))
  assert.equal(state.subagents.get('child1').outcome, 'completed')
})

test('malformed events never throw', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('tool/result', { unexpected: true }, 1000, 1))
  foldBoundEvent(state, event('todo/write', { todos: 'not-an-array' }, 1100, 2))
  foldBoundStreamChunk(state, undefined, 1200)
  foldBoundEvent(state, event('turn/end', {}, 1300, 4))
  foldChildStreamChunk(state, 'c', undefined)
  assert.equal(state.turnEndReason, 'unknown')
})

test('tool result failure detection covers the error field and isError block', () => {
  assert.equal(toolResultFailed({ error: { name: 'x' } }), true)
  assert.equal(toolResultFailed({ message: { content: [{ toolCallId: 'c', isError: true, content: [] }] } }), true)
  assert.equal(toolResultFailed({ message: { content: [{ toolCallId: 'c', isError: false, content: [] }] } }), false)
  assert.equal(toolResultFailed({}), false)
})

test('request/header and request/context fold the route fields', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'deepseek', model: 'org/deepseek-v4', reasoningEffort: 'medium' } } }, 1000, 1))
  foldBoundEvent(state, event('request/context', { provider: 'deepseek', model: 'org/deepseek-v4', contextWindow: 128000 }, 1100, 2))
  assert.equal(state.provider, 'deepseek')
  assert.equal(state.model, 'org/deepseek-v4')
  assert.equal(state.reasoningEffort, 'medium')
  assert.equal(state.contextWindow, 128000)
})

test('route fields survive turn/start (they are session-scoped)', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'low' } } }, 1000, 1))
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 2000, 2))
  assert.equal(state.model, 'm')
  assert.equal(state.reasoningEffort, 'low')
})

test('malformed chunk text (truthy non-string) is a no-op for the estimate', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  // A truthy non-string text must not poison pendingChars with NaN.
  foldBoundStreamChunk(state, { type: 'text-delta', text: 42 }, 1100)
  assert.equal(state.pendingChars, 0)
  assert.equal(contextTokensEstimate(state), undefined)
})

test('usage snapshot prices the context; streamed deltas estimate the growth', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  // No usage yet — undefined until a billed message or pending chars exist.
  assert.equal(contextTokensEstimate(state), undefined)
  foldBoundStreamChunk(state, chunk('text-delta', 'x'.repeat(300)).chunk, 1100)
  assert.equal(contextTokensEstimate(state), Math.ceil(300 / 3))
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 500, cacheWriteTokens: 50 },
    message: { content: [{ type: 'text', text: 'done' }] },
  }, 1200, 3))
  // Billed snapshot replaces the pending estimate.
  assert.equal(state.lastUsageTokens, 1750)
  assert.equal(contextTokensEstimate(state), 1750)
  foldBoundStreamChunk(state, chunk('reasoning-delta', 'y'.repeat(90)).chunk, 1300)
  assert.equal(contextTokensEstimate(state), 1750 + 30)
  // A usage-less message keeps the baseline but restarts pending.
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'no usage' }] } }, 1400, 5))
  assert.equal(contextTokensEstimate(state), 1750)
})

test('subagent/descriptor on the child log refines the label', () => {
  const state = initialRunState()
  foldChildEvent(state, 'child1', event('assistant/message', { message: { content: [{ type: 'text', text: 'hi' }] } }, 1000, 1))
  assert.match(state.subagents.get('child1').label, /^subagent /)
  foldChildEvent(state, 'child1', event('subagent/descriptor', { version: 2, mode: 'one-shot', provider: 'workhorse', label: 'workhorse' }, 1100, 2))
  assert.equal(state.subagents.get('child1').label, 'workhorse')
})

test('subagentDisplayLabel appends a short hash or falls back to it', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 1, label: 'workhorse', childId: '49a621b2abcd' }, 1000, 1))
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 2, childId: 'abcdef123456' }, 1100, 2))
  const rows = subagentRows(state)
  assert.equal(subagentDisplayLabel(rows[0]), 'workhorse·49a6')
  // No real name in the events — raw hash prefix stands in.
  assert.equal(subagentDisplayLabel(rows[1]), 'abcdef12')
})

test('agent-start with a non-string label falls back to the hash placeholder', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 1, label: 42, childId: '49a621b2abcd' }, 1000, 1))
  // A numeric label must not leak into the state — hash fallback applies.
  assert.equal(state.subagents.get('49a621b2abcd').label, 'subagent 49a621b2')
})

test('agent-start label reaches a row that child events already created (race fix)', () => {
  const state = initialRunState()
  // Child events arrive first — the row is created lazily with the fallback.
  foldChildEvent(state, 'c1bb44aa', event('assistant/message', { message: { content: [{ type: 'text', text: 'digging' }] } }, 1000, 1))
  assert.equal(state.subagents.get('c1bb44aa').label, 'subagent c1bb44aa')
  // Then the parent's agent-start lands with the real spawn label.
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 1, label: 'workhorse', childId: 'c1bb44aa' }, 1100, 2))
  assert.equal(state.subagents.get('c1bb44aa').label, 'workhorse')
  assert.equal(subagentDisplayLabel(state.subagents.get('c1bb44aa')), 'workhorse·c1bb')
})

test('backfillFromChildLog derives label, rounds, last tool and tail from the log', () => {
  const events = [
    event('subagent/descriptor', { version: 2, mode: 'one-shot', provider: 'registry', label: 'oldfox' }, 1000, 1),
    event('tool/call', { callId: 'a', name: 'bash', arguments: '' }, 1100, 2),
    event('assistant/message', { message: { content: [{ type: 'text', text: 'first pass' }] } }, 1200, 3),
    event('tool/call', { callId: 'b', name: 'Edit', arguments: '' }, 1300, 4),
    event('assistant/message', { message: { content: [{ type: 'text', text: 'fixed it\nship it' }] } }, 1400, 5),
    event('garbage', { nope: true }, 1500, 6),
  ]
  const backfill = backfillFromChildLog(events)
  assert.equal(backfill.label, 'oldfox')
  assert.equal(backfill.rounds, 2)
  assert.equal(backfill.lastTool, 'Edit')
  assert.equal(backfill.tail, 'ship it')
  // No descriptor → no label; malformed payloads degrade to no-ops.
  const bare = backfillFromChildLog([
    event('subagent/descriptor', { version: 2, mode: 'one-shot', provider: 'p' }, 100, 1),
    event('assistant/message', { message: { content: [{ type: 'text', text: 'x' }] } }, 200, 2),
  ])
  assert.equal(bare.label, undefined)
  assert.equal(bare.rounds, 1)
})

test('applyChildBackfill: label replaces fallback, rounds only correct UP, holes only filled', () => {
  const state = initialRunState()
  // Row exists with fallback label and one live-folded round already.
  foldChildEvent(state, 'c1bb44aa', event('assistant/message', { message: { content: [{ type: 'text', text: 'live tail' }] } }, 1000, 1))
  applyChildBackfill(state, 'c1bb44aa', { label: 'workhorse', rounds: 6, lastTool: 'Edit', tail: undefined })
  const row = state.subagents.get('c1bb44aa')
  assert.equal(row.label, 'workhorse')
  assert.equal(row.rounds, 6) // corrected up past the live count
  assert.equal(row.lastTool, 'Edit') // hole filled
  assert.equal(row.tail, 'live tail') // live value wins, not overwritten with undefined
  // Rounds never go DOWN; a fallback-pattern backfill label is ignored.
  applyChildBackfill(state, 'c1bb44aa', { label: 'subagent deadbeef', rounds: 2, lastTool: 'bash', tail: 'stale' })
  assert.equal(row.rounds, 6)
  assert.equal(row.label, 'workhorse')
  assert.equal(row.tail, 'live tail')
  // Unknown child id: no-op.
  applyChildBackfill(state, 'nope', { label: 'x', rounds: 9, lastTool: 'x', tail: 'x' })
  assert.equal(state.subagents.has('nope'), false)
})

// ------------------------------------------- cache-hit accounting + backfill --

test('cache hit is session-cumulative: output excluded, route changes never reset', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'm1' } } }, 1000, 1))
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 100, outputTokens: 10_000, cacheReadTokens: 0, cacheWriteTokens: 400 },
    message: { content: [{ type: 'text', text: 'cold' }] },
  }, 1100, 2))
  // Output tokens are huge but must not dilute: 0/(100+0+400) = 0%.
  assert.equal(state.cacheHitRate, 0)
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 20, outputTokens: 30, cacheReadTokens: 380, cacheWriteTokens: 30 },
    message: { content: [{ type: 'text', text: 'warm' }] },
  }, 1200, 3))
  assert.equal(state.cacheHitRate, 380 / 930 * 100)
  // A provider/model change (even a same-model re-emission) must NOT reset:
  // the rate describes the whole session's input traffic.
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'm2' } } }, 1400, 5))
  assert.equal(state.cacheHitRate, 380 / 930 * 100)
  assert.equal(state.cacheReadTokens, 380)
  assert.equal(state.model, 'm2')
})

test('usage without cache components (zhipu) leaves the CH accumulators at zero', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 28_995, outputTokens: 777 },
    message: { content: [{ type: 'text', text: 'x' }] },
  }, 1000, 1))
  assert.equal(state.cacheReadTokens + state.cacheWriteTokens, 0)
  assert.equal(state.lastUsageTokens, 28_995 + 777)
})

test('backfillRouteFromLog recovers route facts and segments the cache history', () => {
  const events = [
    event('request/header', { header: { config: { provider: 'openrouter', model: 'stealth/ox-alpha', reasoningEffort: 'high' } } }, 1000, 1),
    event('request/context', { provider: 'openrouter', model: 'stealth/ox-alpha', contextWindow: 1_048_576 }, 1100, 2),
    event('assistant/message', {
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 8000, cacheWriteTokens: 1500 },
      message: { content: [{ type: 'text', text: 'on route A' }] },
    }, 1200, 3),
    // Route switch mid-log: the cache segment restarts from here.
    event('request/header', { header: { config: { provider: 'p2', model: 'other-model' } } }, 1300, 4),
    event('assistant/message', {
      usage: { inputTokens: 500, outputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 100 },
      message: { content: [{ type: 'text', text: 'on route B' }] },
    }, 1400, 5),
  ]
  const backfill = backfillRouteFromLog(events)
  assert.equal(backfill.provider, 'p2')
  assert.equal(backfill.model, 'other-model')
  assert.equal(backfill.reasoningEffort, 'high') // persists from the earlier header
  assert.equal(backfill.contextWindow, 1_048_576)
  // BOTH routes' usage counts (session scope): 8300 / (1500 + 8300 + 1600).
  assert.equal(backfill.cacheHitRate, 8300 / 11_400 * 100)
})

test('applyRouteBackfill fills route holes and assigns the authoritative cache totals', () => {
  const state = initialRunState()
  applyRouteBackfill(state, backfillRouteFromLog([
    event('request/header', { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'low' } } }, 1000, 1),
    event('request/context', { contextWindow: 200_000 }, 1100, 2),
    event('assistant/message', {
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 8000, cacheWriteTokens: 1500 },
      message: { content: [{ type: 'text', text: 'x' }] },
    }, 1200, 3),
  ]))
  assert.equal(state.model, 'm')
  assert.equal(state.reasoningEffort, 'low')
  assert.equal(state.contextWindow, 200_000)
  assert.equal(state.cacheHitRate, 8000 / 10_500 * 100)
  // The occupancy baseline rides along — ctx% renders on the very first card.
  assert.equal(state.lastUsageTokens, 1000 + 8000 + 1500 + 200)
  // Live values are never overwritten by a later backfill.
  state.model = 'live-model'
  applyRouteBackfill(state, backfillRouteFromLog([]))
  assert.equal(state.model, 'live-model')
})

// ---------------------------------------------- orchestrator role backfill --

const ROLE_RECORD = 'plugin:dsh-orchestrator/role'

function roleRecord(role, overrides = {}) {
  return { role, reason: 'activate', plan: null, reviewRound: 0, notes: null, prev: null, selection: null, ...overrides }
}

test('backfill: a role record in the log restores state.orchestrator (mid-run bind badge/todos recovery)', () => {
  const events = [
    event('request/header', { header: { config: { provider: 'p', model: 'm' } } }, 1000, 1),
    // The orchestrator armed mid-run — the log is the only source a mid-run
    // bind has for it.
    event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# P\n\n## Steps\n1. a\n2. b', reviewRound: 0 }), 1100, 2),
    event('assistant/message', { usage: { inputTokens: 100, outputTokens: 10 }, message: { content: [{ type: 'text', text: 'x' }] } }, 1200, 3),
  ]
  const backfill = backfillRouteFromLog(events)
  assert.notEqual(backfill.orchestratorRecord, undefined, 'the last valid role record is captured')
  const state = initialRunState()
  applyRouteBackfill(state, backfill)
  assert.deepEqual(state.orchestrator, { role: 'executor', reason: 'handoff', plan: '# P\n\n## Steps\n1. a\n2. b', reviewRound: 0 })
})

test('backfill: the LAST role record wins (whole-value replace, same as the live fold)', () => {
  const events = [
    event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# old', reviewRound: 0 }), 1000, 1),
    event(ROLE_RECORD, roleRecord('planner', { reason: 'review', plan: null, reviewRound: 2, prev: 'executor' }), 1100, 2),
  ]
  const state = initialRunState()
  applyRouteBackfill(state, backfillRouteFromLog(events))
  assert.deepEqual(state.orchestrator, { role: 'planner', reason: 'review', plan: undefined, reviewRound: 2 })
})

test('backfill: no role record produces no orchestrator state', () => {
  const state = initialRunState()
  applyRouteBackfill(state, backfillRouteFromLog([
    event('request/header', { header: { config: { provider: 'p', model: 'm' } } }, 1000, 1),
    event('assistant/message', { message: { content: [{ type: 'text', text: 'x' }] } }, 1100, 2),
  ]))
  assert.equal(state.orchestrator, undefined)
})

test('backfill: malformed role records are no-ops and never clear an earlier valid record', () => {
  // Only malformed records → no state (and never a throw).
  const junkOnly = initialRunState()
  applyRouteBackfill(junkOnly, backfillRouteFromLog([
    event(ROLE_RECORD, { role: 'boss' }, 1000, 1),
    event(ROLE_RECORD, 42, 1100, 2),
    event(ROLE_RECORD, null, 1200, 3),
  ]))
  assert.equal(junkOnly.orchestrator, undefined)
  // A malformed record AFTER a valid one must not clear the armed state —
  // the scan keeps the last VALID record, exactly like replaying the live fold.
  const armed = initialRunState()
  applyRouteBackfill(armed, backfillRouteFromLog([
    event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# P' }), 1000, 1),
    event(ROLE_RECORD, { plan: '# drift' }, 1100, 2),
  ]))
  assert.deepEqual(armed.orchestrator, { role: 'executor', reason: 'handoff', plan: '# P', reviewRound: 0 })
  // A REAL role:null record still clears (off/done semantics ride the backfill).
  applyRouteBackfill(armed, backfillRouteFromLog([
    event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# P' }), 1000, 1),
    event(ROLE_RECORD, roleRecord(null, { reason: 'off', prev: 'executor' }), 1100, 2),
  ]))
  assert.equal(armed.orchestrator, undefined)
})

test('planTodosOf: a level-1 heading (# 附录) closes the ## Steps section', () => {
  assert.deepEqual(planTodosOf('# P\n\n## Steps\n1. a\n2. b\n\n# 附录\n1. not a step'), [
    { content: 'a', status: 'pending' },
    { content: 'b', status: 'pending' },
  ])
})


// ------------------------------------------------ round boundaries + reset --

test('round boundaries track start time, duration and verbatim text', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'first pass' }] } }, 4000, 2))
  assert.equal(state.rounds, 1)
  assert.equal(state.lastRoundDurationMs, 3000)
  assert.equal(state.roundStartedAt, 4000)
  assert.equal(state.lastRoundText, 'first pass')
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'second pass' }] } }, 9000, 3))
  assert.equal(state.rounds, 2)
  assert.equal(state.lastRoundDurationMs, 5000)
  assert.equal(state.lastRoundText, 'second pass')
})

test('beginRound clears the per-round story; turn-level state survives', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundStreamChunk(state, chunk('reasoning-delta', 'pondering').chunk, 1100)
  foldBoundEvent(state, event('tool/call', { callId: 'c1', name: 'bash', arguments: '{}' }, 1200, 3))
  foldBoundEvent(state, event('tool/result', { callId: 'c1', message: { content: [] } }, 2400, 4))
  foldBoundEvent(state, event('todo/write', { todos: [{ content: 't', status: 'pending' }] }, 2500, 5))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'round one done' }] } }, 2600, 6))
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'm' } } }, 2650, 7))
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 900, cacheWriteTokens: 0 },
    message: { content: [{ type: 'text', text: 'x' }] },
  }, 2700, 8))
  const roundsBefore = state.rounds
  const todoBefore = state.todo
  const rateBefore = state.cacheHitRate
  beginRound(state)
  assert.equal(state.currentTool, undefined)
  assert.equal(state.thinkingSince, undefined)
  assert.equal(state.reasoningBuffer, '')
  assert.deepEqual(state.toolHistory, [])
  assert.equal(state.lastAssistantLine, undefined)
  assert.equal(state.lastRoundText, '')
  assert.equal(state.lastRoundDurationMs, undefined)
  // Turn-level facts survive the round reset.
  assert.equal(state.rounds, roundsBefore)
  assert.equal(state.todo, todoBefore)
  assert.equal(state.cacheHitRate, rateBefore)
  assert.equal(state.model, 'm')
})


// ------------------------------------------------ streaming text buffer --

test('text deltas accumulate a capped streaming buffer that drains on landing', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundStreamChunk(state, chunk('text-delta', 'hello ').chunk, 1100)
  foldBoundStreamChunk(state, chunk('text-delta', 'world\nsecond line').chunk, 1200)
  assert.equal(streamingTextTail(state), 'second line')
  // The buffer caps instead of growing without bound.
  foldBoundStreamChunk(state, chunk('text-delta', 'x'.repeat(20_000)).chunk, 1300)
  assert.ok(state.textBuffer.length <= 8192)
  // The message lands — the buffer drains into it.
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'hello world' }] } }, 1400, 5))
  assert.equal(state.textBuffer, '')
  assert.equal(streamingTextTail(state), undefined)
  // beginRound also clears (fresh story for the next card).
  foldBoundStreamChunk(state, chunk('text-delta', 'next round text').chunk, 1500)
  beginRound(state)
  assert.equal(state.textBuffer, '')
})

test('turn-stopping marks the card stopping and turn/start resets it', () => {
  const state = initialRunState()
  // Not running — no-op.
  foldTurnStopping(state)
  assert.equal(state.stopping, false)
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldTurnStopping(state)
  assert.equal(state.stopping, true)
  // turn/end clears the marker (the reason takes over the header).
  foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: 'aborted' } }, 1500, 2))
  assert.equal(state.stopping, false)
  // Next turn/start resets it too.
  foldBoundEvent(state, event('turn/start', { turn: 2 }, 2000, 3))
  foldTurnStopping(state)
  assert.equal(state.stopping, true)
  foldBoundEvent(state, event('turn/start', { turn: 3 }, 3000, 4))
  assert.equal(state.stopping, false)
})

test('request-error records a one-line summary cleared on landing or turn start', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldRequestError(state, 'provider timeout after 30s')
  assert.equal(state.lastError, 'provider timeout after 30s')
  // Empty / undefined message clears the marker.
  foldRequestError(state, undefined)
  assert.equal(state.lastError, undefined)
  foldRequestError(state, '429 rate limited')
  // An assistant/message proves the request round-tripped — clears it.
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'ok' }] } }, 1500, 2))
  assert.equal(state.lastError, undefined)
  // turn/start also resets (fresh turn).
  foldRequestError(state, 'boom')
  foldBoundEvent(state, event('turn/start', { turn: 2 }, 2000, 3))
  assert.equal(state.lastError, undefined)
})

test('assistant/message rebuilds first-token latency and output tokens from the stream', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  // Round starts at 1000; the stream's first token lands at 1200 (time0) →
  // TTFT 200ms. Output tokens ride the usage snapshot.
  const stream = [
    { type: 'reasoning-chunks', time0: 1200, index: 0, dt: [50], texts: ['thinking...', 'more'] },
    { type: 'text-chunks', time0: 1300, index: 1, dt: [40], texts: ['', 'hello'] },
  ]
  foldBoundEvent(state, event('assistant/message', {
    message: { content: [{ type: 'text', text: 'hello' }] },
    stream,
    usage: { inputTokens: 100, outputTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }, 1400, 2))
  assert.equal(state.lastRoundFirstTokenMs, 200) // 1200 - 1000
  assert.equal(state.lastRoundOutputTokens, 25)
  assert.equal(state.rounds, 1)
})

test('assistant/message without a stream leaves the perf fields undefined', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'x' }] } }, 1400, 2))
  assert.equal(state.lastRoundFirstTokenMs, undefined)
  assert.equal(state.lastRoundOutputTokens, undefined)
})

test('a name-bearing tool-call run counts as the first token at time0', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  const stream = [
    { type: 'tool-call-chunks', time0: 1050, index: 0, dt: [], id: 'c1', name: 'bash', args: ['ec', 'ho'] },
  ]
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: '' }] }, stream }, 1200, 2))
  assert.equal(state.lastRoundFirstTokenMs, 50) // 1050 - 1000
})

test('round counter is session-level: it keeps climbing across turns, never back to 1', () => {
  const state = initialRunState()
  let seq = 1
  let time = 1000
  // Three separate turns, two replies each. Turns 2/3 are follow-up inputs
  // (turn/start) — the round counter must NOT restart at each one.
  for (let turn = 1; turn <= 3; turn++) {
    foldBoundEvent(state, event('turn/start', { turn }, time, seq++))
    for (let r = 0; r < 2; r++) {
      time += 1000
      foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: `t${turn}r${r}` }] } }, time, seq++))
    }
    foldBoundEvent(state, event('turn/end', { turn, reason: { kind: 'completed' } }, time + 100, seq++))
    time += 500
  }
  assert.equal(state.rounds, 6) // 2 per turn × 3 turns
  // A run view reset (/new, /resume) is the ONLY thing that zeroes it.
  const fresh = initialRunState()
  assert.equal(fresh.rounds, 0)
})

test('twenty pure-tool rounds and two replies: counter reaches 22 but only 2 reply panels', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  let seq = 2
  let time = 1100
  for (let i = 0; i < 20; i++) {
    foldBoundEvent(state, event('assistant/message', { message: { content: [] } }, time, seq++))
    time += 100
  }
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'first' }] } }, time, seq++))
  time += 100
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'second' }] } }, time, seq++))
  assert.equal(state.rounds, 22)
  assert.equal(state.roundReplies.length, 2)
  assert.deepEqual(state.roundReplies.map(r => r.round), [21, 22])
})

test('beginCard starts a fresh card mid-turn: round numbers continue, turn still running', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'one' }] } }, 2000, 2))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'two' }] } }, 3000, 3))
  assert.deepEqual(state.roundReplies.map(r => r.round), [1, 2])
  beginCard(state)
  assert.equal(state.cardRounds, 0)
  assert.equal(state.roundReplies.length, 0)
  assert.equal(state.rounds, 2) // turn-level counter survives
  assert.equal(state.running, true) // rotation never ends the turn
  assert.equal(state.turnEndReason, undefined)
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'three' }] } }, 4000, 4))
  assert.equal(state.roundReplies[0].round, 3) // card 2 continues at Round 3
  assert.equal(state.rounds, 3)
})

test('a pure-tool round takes no panel but still advances the counter; finalReplyText skips empty text', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('tool/call', { callId: 'c1', name: 'bash', arguments: '' }, 1100, 2))
  foldBoundEvent(state, event('tool/result', { callId: 'c1', isError: false }, 1300, 3))
  foldBoundEvent(state, event('assistant/message', { message: { content: [] } }, 1400, 4))
  // No text → no reply entry. The round counter still moved to 1.
  assert.equal(state.roundReplies.length, 0)
  assert.equal(state.rounds, 1)
  assert.equal(finalReplyText(state), '')
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'the answer' }] } }, 2000, 5))
  assert.equal(finalReplyText(state), 'the answer')
  // A trailing empty round after an earlier answer falls back to that answer.
  foldBoundEvent(state, event('assistant/message', { message: { content: [] } }, 2100, 6))
  assert.equal(state.rounds, 3)
  assert.equal(state.roundReplies.length, 1)
  assert.equal(finalReplyText(state), 'the answer')
})
