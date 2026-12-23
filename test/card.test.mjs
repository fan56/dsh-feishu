import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildBodyCard,
  buildFinalCard,
  buildFooter,
  buildSessionListAsMarkdown,
  buildSessionListCard,
  buildStatusCard,
  buildResumePickerCard,
  buildPushCard,
  parseResumeAction,
  parseRoundCardAction,
  footerFieldsOf,
  roundNumber,
  shortModelName,
  turnEndIcon,
  turnHeaderTitle,
  turnPhase,
} from '../lib/card.js'
import { foldBoundEvent, foldBoundStreamChunk, foldChildEvent, foldRequestError, foldTurnStopping, initialRunState } from '../lib/run-state.js'

function event(type, data, time, seq) {
  return { type, data, time, seq }
}

/** First markdown element of the turn card (the status line). */
function md(card) {
  return card.body.elements[0].content
}

/** All markdown elements of a card, in order. */
function markdowns(card) {
  return card.body.elements.filter(el => el.tag === 'markdown').map(el => el.content)
}

/** The live activity block (think/tool/streaming/error lines), pinned last. */
function activityOf(card) {
  return card.body.elements
    .slice(1)
    .filter(el => el.tag === 'markdown' && !el.content.startsWith('---'))
    .map(el => el.content)
    .find(content => /🤔 think|🔧 |✍️ _|⚠️ 请求失败/.test(content)) ?? ''
}

/** All collapsible panels of a card, in order. */
function panels(card) {
  return card.body.elements.filter(el => el.tag === 'collapsible_panel')
}

/** Build a running state with `count` settled non-empty round replies. */
function repliedState(count, opts = {}) {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  if (opts.prompt !== undefined) {
    foldBoundEvent(state, event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: opts.prompt }] }, 1010, 2))
  }
  for (let i = 1; i <= count; i++) {
    foldBoundEvent(state, event('assistant/message', {
      message: { content: [{ type: 'text', text: opts.text?.(i) ?? `reply ${i}` }] },
    }, 1000 + i * 1000, 10 + i))
  }
  return state
}

// ----------------------------------------------------------- accumulating --

test('running turn card: header = latest prompt first line over id8 · profile, blue template', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'fix the login bug\nwith a regression test' }] }, 1010, 2))
  foldBoundStreamChunk(state, { type: 'reasoning-delta', text: 'pondering' }, 1100)
  const { card, hash } = buildStatusCard(state, {
    sessionLabel: 'ab12cd34', profileName: 'desktop', displayThink: false, now: 2200,
  })
  assert.equal(card.schema, '2.0')
  assert.equal(card.header.template, 'blue')
  assert.equal(card.header.title.content, 'fix the login bug')
  assert.equal(card.header.subtitle.content, 'ab12cd34 · desktop')
  // Status line stays first; the one-line think activity is pinned to the
  // bottom (after any panels). The in-flight round has a collapsed
  // `（生成中）` placeholder; no settled reply panels yet.
  assert.match(md(card), /^\*\*Round 1\*\* · 🤔 thinking · 1s$/)
  assert.match(activityOf(card), /^🤔 think · 1s$/)
  assert.equal(panels(card).length, 1)
  assert.match(panels(card)[0].header.title.content, /\*\*Round 1\*\* · （生成中）· ⏳/)
  assert.equal(panels(card)[0].expanded, false)
  assert.ok(hash.length > 0)
})

test('header prompt: missing / non-human / blank lines fall back; >60 chars clipped; subtitle omits unknown profile', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  const ctx = { sessionLabel: 'x', displayThink: false, now: 1000 }
  assert.equal(buildStatusCard(state, ctx).card.header.title.content, '（无用户提问）')
  assert.equal(buildStatusCard(state, ctx).card.header.subtitle.content, 'x')
  foldBoundEvent(state, event('user/message', { source: { kind: 'goal' }, content: [{ type: 'text', text: 'goal injected' }] }, 1010, 2))
  assert.equal(buildStatusCard(state, ctx).card.header.title.content, '（无用户提问）')
  foldBoundEvent(state, event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '\n\n   \nreal question' }] }, 1020, 3))
  assert.equal(buildStatusCard(state, ctx).card.header.title.content, 'real question')
  foldBoundEvent(state, event('user/message', { source: { kind: 'steering' }, content: [{ type: 'text', text: 'x'.repeat(80) }] }, 1030, 4))
  const clipped = buildStatusCard(state, ctx).card.header.title.content
  assert.equal(clipped.length, 60)
  assert.ok(clipped.endsWith('…'))
})

test('status line carries round number, phase and elapsed; fresh turn has no activity lines', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  let card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1000 }).card
  assert.equal(md(card), '**Round 1** · ⚙️ processing · 0s')
  foldBoundEvent(state, event('tool/call', { callId: 'c', name: 'bash', arguments: '' }, 2000, 2))
  card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 3000 }).card
  assert.match(md(card), /^\*\*Round 1\*\* · 🔧 bash · 2s$/)
  assert.match(activityOf(card), /^🔧 bash · ⏳ 1s$/)
})

test('orchestrator role badge rides the status line, not the prompt header', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'do the thing' }] }, 1010, 2))
  foldBoundEvent(state, event('plugin:dsh-orchestrator/role', { role: 'executor', reason: 'handoff', plan: null, reviewRound: 0 }, 1100, 3))
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1200 }).card
  assert.equal(card.header.title.content, 'do the thing')
  assert.equal(md(card).split('\n')[0], '**Round 1** · ⚙️ processing · 0s · 🔧 Executor')
})

test('think tail shows on the think line only when displayThink is on', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundStreamChunk(state, { type: 'reasoning-delta', text: 'deep thought' }, 1100)
  const off = activityOf(buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 }).card)
  assert.doesNotMatch(off, /deep thought/)
  const on = activityOf(buildStatusCard(state, { sessionLabel: 'x', displayThink: true, now: 2000 }).card)
  assert.match(on, /🤔 think · 1s — _deep thought_/)
})

test('in-flight tool shows only its own line; settled toolDetail digest lives in toolHistory', () => {
  const state = initialRunState('brief')
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('tool/call', { callId: 'c1', name: 'bash', arguments: '{"command":"npm test"}' }, 1100, 2))
  let card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1600 }).card
  assert.match(activityOf(card), /🔧 bash · ⏳ 1s/)
  assert.doesNotMatch(activityOf(card), /⮡ /, 'the in-flight tool has no settled digest yet')
  // The digest lands when the tool settles — toolHistory keeps it for the
  // activity line even though no tool is in flight any more.
  foldBoundEvent(state, event('tool/result', { callId: 'c1', isError: false }, 1500, 3))
  assert.equal(state.toolHistory[0].detail, '{"command":"npm test"}')
  card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1600 }).card
  assert.match(activityOf(card), /⮡ \{"command":"npm test"\}/)
})

test('streaming text lands as one ✍️ line; landing the message removes it and adds a folded reply panel', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundStreamChunk(state, { type: 'text-delta', text: 'the fix is in\nwriting tests now' }, 1100)
  let card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 }).card
  assert.match(activityOf(card), /✍️ _writing tests now_/)
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'the fix is in' }] } }, 1200, 3))
  card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 }).card
  assert.doesNotMatch(activityOf(card), /✍️/)
  // One settled panel + the in-flight `（生成中）` placeholder.
  assert.equal(panels(card).length, 2)
  assert.match(panels(card)[0].elements[0].content, /the fix is in/)
  assert.equal(panels(card)[0].expanded, true)
  assert.match(panels(card)[1].header.title.content, /（生成中）/)

  // At turn/end the placeholder is gone and the latest settled round stays
  // expanded so the conclusion is readable without a tap.
  foldBoundEvent(state, event('turn/end', { reason: { kind: 'completed' } }, 2500, 4))
  const ended = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2500 }).card
  assert.equal(panels(ended).length, 1)
  assert.doesNotMatch(panels(ended)[0].header.title.content, /生成中/)
  assert.equal(panels(ended)[0].expanded, true)
})

test('reply panels are in settlement order (old first), latest expanded, titled by a clipped first line', () => {
  const state = repliedState(3, { text: i => `reply number ${i}\nsecond line ${i}` })
  foldBoundEvent(state, event('turn/end', { reason: { kind: 'completed' } }, 9000, 99))
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 5000 }).card
  const ps = panels(card)
  assert.equal(ps.length, 3)
  assert.deepEqual(ps.map(p => p.expanded), [false, false, true])
  assert.match(ps[0].header.title.content, /Round 1.*reply number 1/)
  assert.match(ps[2].header.title.content, /Round 3.*reply number 3/)
  assert.equal(ps[0].elements[0].content, 'reply number 1\nsecond line 1')
})

test('panel body repairs mojibake and closes a dangling code fence; title clips with a clock prefix', () => {
  const state = repliedState(2, { text: i => i === 1 ? '很高兴见到你 ðŸ˜Š' : '```ts\nconst x = ' + 'y'.repeat(60) })
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 5000 }).card
  const ps = panels(card)
  assert.match(ps[0].elements[0].content, /很高兴见到你 😊/)
  assert.ok(ps[1].elements[0].content.endsWith('\n```')) // synthetic closer
  // Title = **HH:MM** · **Round N** · duration · <=48-char clipped preview.
  assert.match(ps[1].header.title.content, /^\*\*\d{2}:\d{2}\*\* · \*\*Round 2\*\* · /)
  assert.ok(ps[1].header.title.content.length <= 48 + 40) // preview + fixed prefix
})

test('panel budget: per-panel 4000 chars and total 18000 — oldest panels dropped with a notice', () => {
  const state = repliedState(6, { text: i => `round ${i}: ${'a'.repeat(5000)}` })
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 10_000 }).card
  const elements = card.body.elements
  const notice = elements.find(el => typeof el.content === 'string' && el.content.includes('更早'))
  assert.ok(notice)
  assert.match(notice.content, /更早 \d+ 条回复（已省略）/)
  const ps = panels(card)
  assert.ok(ps.length < 6)
  for (const p of ps) assert.ok(p.elements[0].content.length <= 4000 + 30) // truncation notice
  // The newest reply is always kept (the last panel is the `（生成中）`
  // placeholder because the turn is still running).
  assert.match(ps.at(-2).header.title.content, /Round 6/)
  assert.match(ps.at(-1).header.title.content, /（生成中）/)

  foldBoundEvent(state, event('turn/end', { reason: { kind: 'completed' } }, 11_000, 99))
  const ended = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 10_000 }).card
  assert.match(panels(ended).at(-1).header.title.content, /Round 6/)
  assert.equal(panels(ended).at(-1).expanded, true)
})

test('pure-tool rounds take no panel — only the LLM reply is rendered; the counter still climbs', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('tool/call', { callId: 'c1', name: 'bash', arguments: '' }, 1100, 2))
  foldBoundEvent(state, event('tool/result', { callId: 'c1', isError: false }, 1500, 3))
  foldBoundEvent(state, event('tool/call', { callId: 'c2', name: 'read', arguments: '' }, 1600, 4))
  foldBoundEvent(state, event('tool/result', { callId: 'c2', message: { content: [{ isError: true }] } }, 1800, 5))
  foldBoundEvent(state, event('assistant/message', { message: { content: [] } }, 2000, 6))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'done' }] } }, 3000, 7))
  foldBoundEvent(state, event('turn/end', { reason: { kind: 'completed' } }, 3100, 8))
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 3000 }).card
  const ps = panels(card)
  // One panel for the single LLM reply at Round 2; the pure-tool Round 1 has
  // no panel. The reply title carries its settlement clock at the left edge.
  assert.equal(ps.length, 1)
  assert.match(ps[0].header.title.content, /^\*\*\d{2}:\d{2}\*\* · \*\*Round 2\*\* · /)
  assert.match(ps[0].elements[0].content, /^done$/)
  assert.equal(ps[0].expanded, true)
  // The round counter reached 2 even though only one panel exists.
  assert.equal(state.rounds, 2)
})

test('subagent and Todo sections render as collapsed panels after the round panels', () => {
  const state = repliedState(1)
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 1, label: 'oldfox', childId: 'c2aa' }, 1100, 2))
  foldBoundEvent(state, event('todo/write', { todos: [
    { content: 'one', status: 'completed' },
    { content: 'two', status: 'in_progress' },
  ] }, 1200, 3))
  foldBoundEvent(state, event('turn/end', { reason: { kind: 'completed' } }, 2000, 4))
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 3000 }).card
  const ps = panels(card)
  assert.equal(ps.length, 3)
  assert.deepEqual(ps.map(p => p.expanded), [true, false, false])
  assert.match(ps[1].header.title.content, /子代理/)
  assert.match(ps[1].elements[0].content, /oldfox·c2aa · ⏳ round 0/)
  assert.match(ps[2].header.title.content, /Todo · ☑ 1\/2/)
  assert.match(ps[2].elements[0].content, /- \[x\] one/)
  assert.match(ps[2].elements[0].content, /- \[ \] ◐ two/)
})

test('stats footer is the LAST markdown element behind a divider (no Round repeat in the body)', () => {
  const state = repliedState(1)
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'high' } } }, 1015, 5))
  foldBoundEvent(state, event('request/context', { contextWindow: 1000 }, 1016, 6))
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 400, outputTokens: 100 },
    message: { content: [{ type: 'text', text: 'x' }] },
  }, 2000, 7))
  const { card, hash } = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 })
  const last = card.body.elements.at(-1)
  assert.equal(last.tag, 'markdown')
  assert.ok(last.content.startsWith('---\n\n'))
  assert.match(last.content, /⏱ 1s · 🤖 m · 🧠 high · 📊 ctx 50%/)
  // The status line is the only place Round appears — not in the footer.
  assert.doesNotMatch(last.content, /Round /)
  assert.ok(hash.includes('🧠 high'))
})

test('frozen process card: GREEN header on success, end phrase title, no action button, panels retained', () => {
  const state = repliedState(2)
  foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 4000, 20))
  const card = buildStatusCard(state, {
    sessionLabel: 'x', displayThink: false, now: 4000, frozen: true, actions: { stop: true },
  }).card
  assert.equal(card.header.template, 'green') // completed = green, no longer grey
  assert.equal(card.header.title.content, '✅ 完成')
  assert.equal(panels(card).length, 2)
  assert.ok(!card.body.elements.some(el => el.tag === 'button'))
})

test('archived card (mid-turn rotation): grey, 已归档 title, round-range status, no placeholder/activity/button, no end phrase', () => {
  // The turn is STILL RUNNING when an old card is archived — it must read as a
  // read-only record, never as an ended turn and never as a running one.
  const state = repliedState(10, { text: i => `reply ${i}` })
  const ctx = { sessionLabel: 'x', displayThink: false, now: 5000, actions: { stop: true }, archivedTo: 2 }
  const card = buildStatusCard(state, ctx).card
  assert.equal(card.header.template, 'grey')
  assert.equal(card.header.title.content, '📎 已归档 · 续见卡 2')
  assert.equal(card.body.elements[0].content, '**Round 1–10**')
  assert.equal(panels(card).length, 10, 'every settled round keeps its panel')
  const json = JSON.stringify(card)
  assert.ok(!json.includes('已结束'), 'an archived card never claims the turn ended')
  assert.ok(!json.includes('（生成中）'), 'an archived card carries no in-flight placeholder')
  assert.ok(!json.includes('processing') && !json.includes('⏳'), 'an archived card carries no live activity')
  assert.ok(!card.body.elements.some(el => el.tag === 'button'), 'an archived card is read-only')
  // The live build of the SAME state still shows the running phase + placeholder.
  const live = buildStatusCard(state, { ...ctx, archivedTo: undefined }).card
  assert.equal(live.header.template, 'blue')
  assert.match(live.body.elements[0].content, /^\*\*Round 11\*\* · /)
  assert.ok(JSON.stringify(live).includes('（生成中）'))
})

test('archived card status: a single-round card states one round; an empty card states none', () => {
  const single = repliedState(1)
  const one = buildStatusCard(single, { sessionLabel: 'x', displayThink: false, now: 3000, archivedTo: 2 }).card
  assert.equal(one.header.title.content, '📎 已归档 · 续见卡 2')
  assert.equal(one.body.elements[0].content, '**Round 1**')
  // Archived before any round settled on it: no range line, and no live
  // status line leaks in either.
  const empty = initialRunState()
  foldBoundEvent(empty, event('turn/start', { turn: 1 }, 1000, 1))
  const none = buildStatusCard(empty, { sessionLabel: 'x', displayThink: false, now: 2000, archivedTo: 2 }).card
  assert.ok(!none.body.elements.some(el => el.tag === 'markdown' && /^\*\*Round/.test(el.content)), `no round status line, got: ${JSON.stringify(none.body.elements)}`)
  assert.ok(!JSON.stringify(none).includes('（生成中）'))
})

test('template colors follow the end reason: green / red / yellow / grey', () => {
  const ctx = { sessionLabel: 'x', displayThink: false, now: 4000 }
  for (const [reason, template] of [
    ['completed', 'green'], ['error', 'red'], ['blocked', 'red'],
    ['max-tokens', 'yellow'], ['aborted', 'grey'],
  ]) {
    const state = repliedState(1)
    foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: reason } }, 4000, 20))
    assert.equal(buildStatusCard(state, ctx).card.header.template, template)
  }
})

test('hash changes with content, not with an identical rebuild', () => {
  const state = repliedState(1)
  const ctx = { sessionLabel: 'x', displayThink: false, now: 2000 }
  const first = buildStatusCard(state, ctx)
  assert.equal(first.hash, buildStatusCard(state, ctx).hash)
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'another' }] } }, 2100, 9))
  assert.notEqual(first.hash, buildStatusCard(state, ctx).hash)
})

// ------------------------------------------------------------- final card --

test('final card: end-state header, one meta line, last reply verbatim; colors by reason', () => {
  const state = repliedState(2, { text: i => i === 2 ? 'the final answer' : 'earlier' })
  foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 5000, 20))
  const card = buildFinalCard(state, { sessionLabel: 'ab12cd34', profileName: 'desktop', displayThink: false, now: 5000 })
  assert.equal(card.schema, '2.0')
  assert.equal(card.header.template, 'green')
  assert.equal(card.header.title.content, '✅ 完成')
  assert.equal(card.header.subtitle.content, 'ab12cd34 · desktop')
  const body = card.body.elements[0].content
  assert.match(body, /^Round 2 · ✅ 完成 · ⏱ 4s/)
  assert.ok(body.includes('the final answer'))
  assert.ok(!body.includes('earlier'))
})

test('final card: error red, aborted grey, empty last reply explicit notice, mojibake/fence repaired', () => {
  const base = initialRunState()
  foldBoundEvent(base, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(base, event('turn/end', { turn: 1, reason: { kind: 'error', error: {} } }, 2000, 2))
  const ctx = { sessionLabel: 'x', displayThink: false, now: 2000 }
  assert.equal(buildFinalCard(base, ctx).header.template, 'red')
  assert.match(buildFinalCard(base, ctx).body.elements[0].content, /本轮没有文字回复（终止原因：error）/)
  const aborted = { ...base, turnEndReason: 'aborted' }
  assert.equal(buildFinalCard(aborted, ctx).header.template, 'grey')
  const repair = { ...base, turnEndReason: 'completed', lastRoundText: '```ts\nconst x = 1' }
  assert.ok(buildFinalCard(repair, ctx).body.elements[0].content.endsWith('\n```'))
})

test('final card after a rotation with no live text: explicit notice when no settled reply, live text otherwise', () => {
  // A card rotation (10th settle / settled ask) calls beginCard(), which clears
  // roundReplies and sets turnRoundBase = rounds. If the turn then ends on a
  // pure-tool round with no text, finalReplyText() must yield '' — the final
  // card carries an explicit notice, never a blank body. When the last round
  // did land text, the verbatim text wins.
  const ctx = { sessionLabel: 'x', displayThink: false, now: 2000 }
  const state = initialRunState()
  state.running = false
  state.turnEndReason = 'completed'
  state.rounds = 1
  state.cardRounds = 10
  state.turnRoundBase = 1
  state.roundReplies = []
  state.lastRoundText = ''
  const empty = buildFinalCard(state, ctx)
  assert.ok(empty.body.elements.some(el => el.tag === 'markdown' && el.content.includes('本轮没有文字回复（终止原因：completed）')), 'blank rotation end must carry an explicit notice, never a bare meta line')
  const withText = buildFinalCard({ ...state, lastRoundText: 'done' }, ctx)
  assert.match(withText.body.elements[0].content, /^Round 1 · ✅ 完成/)
  assert.ok(withText.body.elements.some(el => el.tag === 'markdown' && el.content.includes('done')))
})

// ------------------------------------------------------------------- phase --

test('turnPhase: tool beats thinking beats subagents; processing is the fallback', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  assert.equal(turnPhase(state).kind, 'processing')
  foldBoundStreamChunk(state, { type: 'reasoning-delta', text: 'hmm' }, 1100)
  assert.equal(turnPhase(state).kind, 'thinking')
  foldBoundEvent(state, event('tool-workflow/agent-start', { runId: 'r', seq: 1, label: 'w', childId: 'c1' }, 1200, 3))
  assert.equal(turnPhase(state).kind, 'thinking') // thinking still wins
  foldBoundEvent(state, event('tool/call', { callId: 'c', name: 'bash', arguments: '' }, 1300, 4))
  assert.equal(turnPhase(state).kind, 'tool') // a live tool beats everything
  foldBoundEvent(state, event('tool/result', { message: { content: [] } }, 1400, 5))
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'x' }] } }, 1500, 6))
  assert.equal(turnPhase(state).kind, 'subagent') // children still running
  foldBoundEvent(state, event('tool-workflow/agent-end', { runId: 'r', seq: 1, outcome: 'completed' }, 1600, 7))
  assert.equal(turnPhase(state).kind, 'processing')
  foldBoundEvent(state, event('turn/end', { reason: { kind: 'completed' } }, 1700, 8))
  assert.equal(turnPhase(state).kind, 'ended')
})

test('roundNumber: in-flight round while running, total once ended', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  assert.equal(roundNumber(state), 1)
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'x' }] } }, 1100, 2))
  assert.equal(roundNumber(state), 2)
  foldBoundEvent(state, event('turn/end', { reason: { kind: 'completed' } }, 1200, 3))
  assert.equal(roundNumber(state), 1)
})

test('turnHeaderTitle and turnEndIcon cover the remaining reasons', () => {
  assert.equal(turnEndIcon('aborted'), '⛔')
  assert.equal(turnEndIcon('max-tokens'), '⚠️')
  const idle = initialRunState()
  assert.match(turnHeaderTitle(idle, 0), /Round 0 · ❕ 已结束/)
})

test('buildBodyCard ships the body verbatim in a schema 2.0 markdown element', () => {
  const body = [
    '**done** · rounds 3', '- item one', '- item two',
    '```bash', 'echo hi', '```', '| a | b |', '| --- | --- |', '| 1 | 2 |',
  ].join('\n')
  const card = buildBodyCard(body)
  assert.equal(card.schema, '2.0')
  assert.deepEqual(card.config, { width_mode: 'fill' })
  assert.equal(card.header, undefined)
  assert.equal(card.body.elements.length, 1)
  assert.equal(card.body.elements[0].tag, 'markdown')
  assert.equal(card.body.elements[0].content, body)
})

// ------------------------------------------------------------------ footer --

test('buildFooter renders every field in order with · separators', () => {
  const line = buildFooter({
    elapsedMs: 754_000, rounds: 8, model: 'org/deepseek-v4', contextPercent: 43.2,
    cacheHitPercent: 85.04, toolCalls: 23, thinking: 'high', preset: 'standard',
  })
  assert.equal(line, '⏱ 12m34s · 🤖 deepseek-v4 · 🧠 high · 🧩 standard · 📊 ctx 43% · ⚡ CH 85.0% · 🔧 23 calls')
})

test('buildFooter omits missing fields without leaving separators', () => {
  assert.equal(buildFooter({}), '')
  assert.equal(buildFooter({ model: 'deepseek-v4' }), '🤖 deepseek-v4')
  assert.equal(buildFooter({ toolCalls: 0, elapsedMs: 5000 }), '⏱ 5s')
})

test('buildFooter falls back from percent to raw tokens; CH stays absent without cache data', () => {
  assert.match(buildFooter({ contextPercent: -5, contextTokens: 12_300 }), /📊 ctx 0%/)
  assert.equal(buildFooter({ contextTokens: 950 }), '📊 ctx 950')
  assert.equal(buildFooter({ contextTokens: 1_234_000 }), '📊 ctx 1.2M')
  assert.ok(!buildFooter({ contextPercent: 43, cacheHitPercent: undefined }).includes('CH'))
})

test('buildFooter shows thinking/preset only when known; ttft and output tokens when present', () => {
  assert.equal(buildFooter({ thinking: 'medium' }), '🧠 medium')
  assert.equal(buildFooter({ thinking: 'off' }), '🧠 off')
  assert.equal(buildFooter({}), '')
  assert.equal(buildFooter({ preset: 'standard' }), '🧩 standard')
  assert.equal(buildFooter({ preset: '', model: 'm' }), '🤖 m')
  assert.equal(buildFooter({ firstTokenMs: 250 }), '⚡ ttft 250ms')
  assert.equal(buildFooter({ outputTokens: 850 }), '📤 850 tok')
  assert.equal(buildFooter({ firstTokenMs: 1200, outputTokens: 2500 }), '⚡ ttft 1s · 📤 2.5k tok')
  assert.equal(buildFooter({ outputTokens: 0 }), '')
})

test('footerFieldsOf derives fields from the run state and clock', () => {
  assert.equal(footerFieldsOf(initialRunState(), 0).thinking, undefined)
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'org/deepseek-v4' } } }, 1100, 2))
  foldBoundEvent(state, event('request/context', { contextWindow: 1000 }, 1200, 3))
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 400, outputTokens: 100 }, message: { content: [{ type: 'text', text: 'x' }] },
  }, 1300, 4))
  foldBoundEvent(state, event('tool/call', { callId: 'c', name: 'bash', arguments: '' }, 1400, 5))
  foldBoundEvent(state, event('tool/result', { message: { content: [] } }, 1500, 6))
  const fields = footerFieldsOf(state, 2000)
  assert.equal(fields.model, 'org/deepseek-v4')
  assert.equal(fields.elapsedMs, 1000)
  assert.equal(fields.toolCalls, 1)
  assert.equal(fields.contextPercent, 50)
  assert.equal(fields.contextTokens, undefined)
  assert.equal(fields.cacheHitPercent, undefined)
  assert.equal(fields.thinking, 'off')
})

test('footerFieldsOf carries the segment cache-hit rate once cache usage arrives', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'm' } } }, 1100, 2))
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 400 },
    message: { content: [{ type: 'text', text: 'cold start' }] },
  }, 1200, 3))
  assert.equal(footerFieldsOf(state, 1300).cacheHitPercent, 0)
  foldBoundEvent(state, event('assistant/message', {
    usage: { inputTokens: 20, outputTokens: 30, cacheReadTokens: 380, cacheWriteTokens: 30 },
    message: { content: [{ type: 'text', text: 'warm' }] },
  }, 1400, 4))
  assert.equal(footerFieldsOf(state, 1500).cacheHitPercent, 380 / 930 * 100)
})

test('shortModelName strips the provider path', () => {
  assert.equal(shortModelName('deepseek-v4'), 'deepseek-v4')
  assert.equal(shortModelName('org/nested/deepseek-v4'), 'deepseek-v4')
})

test('no built card ever carries a note element (schema V2 rejects it)', () => {
  const state = repliedState(1)
  const turn = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 }).card
  const final = buildFinalCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 })
  for (const card of [turn, final, buildBodyCard('b')]) {
    assert.equal(JSON.stringify(card).includes('"tag":"note"'), false)
  }
})

test('the footer carries the session preset from the context, omitted when unknown', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('request/header', { header: { config: { provider: 'p', model: 'm' } } }, 1100, 2))
  const withPreset = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000, preset: 'standard' }).card
  assert.match(withPreset.body.elements.at(-1).content, /🧩 standard/)
  const without = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 }).card
  assert.doesNotMatch(without.body.elements.at(-1).content, /🧩/)
})

// ------------------------------------------------------- /resume table card --

function resumeRow(overrides = {}) {
  return { index: 1, sessionId: 'abcdefgh1234', dir: 'repo', createdAt: 1000, lastTime: undefined, preview: '', ...overrides }
}

test('resume picker card renders table + text hint + interactive form', () => {
  const rows = [
    resumeRow({ index: 1, status: 'running', preview: 'first prompt', lastTime: 86_400_000 }),
    resumeRow({ index: 2, dir: 'tmp', createdAt: 3_600_000, preview: 'tmp · zz' }),
  ]
  const card = buildResumePickerCard(rows, 'picker-1', 100_000_000)
  assert.equal(card.schema, '2.0')
  assert.deepEqual(card.config, { width_mode: 'fill' })
  assert.equal(card.body.elements.length, 3)
  const table = card.body.elements[0]
  assert.equal(table.tag, 'table')
  assert.equal(table.page_size, 2)
  assert.deepEqual(table.columns.map(c => c.display_name), ['#', '状态', '会话', '时间'])
  assert.deepEqual(table.columns.map(c => [c.name, c.data_type]), [
    ['index', 'number'], ['status', 'text'], ['session', 'text'], ['time', 'text'],
  ])
  assert.equal(table.rows.length, rows.length)
  assert.deepEqual(table.rows.map(r => r.index), [1, 2])
  // Running renders active badge; absent status degrades cleanly to idle.
  assert.deepEqual(table.rows.map(r => r.status), ['🟢 运行中', '⚪ 空闲'])
  assert.match(table.rows[0].time, /^\d{2}-\d{2} \d{2}:\d{2}$/)
  assert.equal(typeof table.rows[1].time, 'string')
  assert.equal(card.body.elements[1].tag, 'markdown')
  assert.match(card.body.elements[1].content, /\/resume N/)
  const form = card.body.elements[2]
  assert.equal(form.tag, 'form')
  const select = form.elements[0]
  assert.equal(select.tag, 'select_static')
  assert.deepEqual(select.options.map(o => o.value), ['1', '2'])
  assert.match(select.options[0].text.content, /^#1 · 🟢 /)
  assert.doesNotMatch(select.options[1].text.content, /🟢/)
  const submit = form.elements[1]
  assert.equal(submit.form_action_type, 'submit')
  assert.deepEqual(submit.value, { action: 'dsh_feishu_resume', picker_id: 'picker-1' })
})

test('parseResumeAction recognizes our submit via value; falls back to the name', () => {
  const payload = value => ({
    operator: { open_id: 'ou_x' },
    action: { tag: 'button', name: `dsh_feishu_resume_submit_p1`, value, form_value: { session: '2' } },
  })
  assert.deepEqual(parseResumeAction(payload({ action: 'dsh_feishu_resume', picker_id: 'p1' })), { pickerId: 'p1', index: 2 })
  assert.deepEqual(parseResumeAction(payload(undefined)), { pickerId: 'p1', index: 2 })
  assert.equal(parseResumeAction(payload({ action: 'other', picker_id: 'p1' })), undefined)
  assert.equal(parseResumeAction({ action: { tag: 'button', name: 'dsh_feishu_resume_submit_p1', value: { action: 'dsh_feishu_resume', picker_id: 'p1' }, form_value: {} } }), undefined)
  assert.equal(parseResumeAction(null), undefined)
})

test('session list cell appends the project dir unless the fallback already has it', () => {
  const rows = [
    resumeRow({ preview: 'fix the login bug', dir: 'dsh-feishu' }),
    resumeRow({ index: 2, preview: 'repo · ab12cd34', dir: 'repo' }),
    resumeRow({ index: 3, preview: 'fix repo bugs', dir: 'repo' }),
  ]
  const { body } = buildSessionListCard(rows, 0)
  assert.equal(body.elements[0].rows[0].session, 'fix the login bug · dsh-feishu')
  assert.equal(body.elements[0].rows[1].session, 'repo · ab12cd34')
  assert.equal(body.elements[0].rows[2].session, 'fix repo bugs · repo')
})

test('session list page_size clamps to the official [1, 10] range', () => {
  const many = Array.from({ length: 12 }, (_, i) => resumeRow({ index: i + 1 }))
  assert.equal(buildSessionListCard(many, 0).body.elements[0].page_size, 10)
  assert.equal(buildSessionListCard([resumeRow()], 0).body.elements[0].page_size, 1)
})

test('session list normalizes unsorted rows so # matches the /resume N position', () => {
  const rows = [resumeRow({ index: 1, preview: 'first' }), resumeRow({ index: 2, preview: 'second' }), resumeRow({ index: 3, preview: 'third' })]
  const { body } = buildSessionListCard(rows, 0)
  assert.deepEqual(body.elements[0].rows.map(r => r.session), ['first · repo', 'second · repo', 'third · repo'])
  assert.deepEqual(body.elements[0].rows.map(r => r.index), [1, 2, 3])
})

test('session list throws when indexes are not contiguous from 1 (caller bug)', () => {
  assert.throws(() => buildSessionListCard([resumeRow({ index: 1 }), resumeRow({ index: 3 })], 0), /index contract broken/)
  assert.throws(() => buildSessionListCard([
    resumeRow({ index: 2, preview: 'second' }), resumeRow({ index: 1, preview: 'first' }), resumeRow({ index: 3, preview: 'third' }),
  ], 0), /index contract broken/)
})

test('empty session list degrades to a markdown notice without a table', () => {
  const card = buildSessionListCard([], 0)
  assert.equal(card.schema, '2.0')
  assert.equal(card.body.elements.length, 1)
  assert.equal(card.body.elements[0].content, '没有可恢复的会话。')
})

// --------------------------------------------- /resume markdown list fallback --

test('markdown session list renders a GFM ordered list with preview and the hint tail line', () => {
  const rows = [
    resumeRow({ index: 1, status: 'running', dir: 'github', lastTime: 86_400_000, preview: 'fix the login bug' }),
    resumeRow({ index: 2, status: 'idle', dir: 'tmp', createdAt: 3_600_000, sessionId: 'zz9876543210', preview: 'tmp · zz987654' }),
    resumeRow({ index: 3, dir: 'tmp', createdAt: 1_800_000, sessionId: 'yy7777777777', preview: '' }),
  ]
  const card = buildSessionListAsMarkdown(rows, 100_000_000)
  assert.equal(card.schema, '2.0')
  assert.deepEqual(card.config, { width_mode: 'fill' })
  assert.equal(card.body.elements.length, 1)
  assert.equal(card.body.elements[0].tag, 'markdown')
  const lines = card.body.elements[0].content.split('\n')
  assert.match(lines[0], /^1\. 🟢 运行中 · \*\*github · \d{2}-\d{2} \d{2}:\d{2}\*\* · abcdefgh · fix the login bug$/)
  assert.match(lines[1], /^2\. ⚪ 空闲 · \*\*tmp · \d{2}-\d{2} \d{2}:\d{2}\*\* · zz987654$/)
  assert.match(lines[2], /^3\. ⚪ 空闲 · \*\*tmp · \d{2}-\d{2} \d{2}:\d{2}\*\* · yy777777$/)
  assert.equal(lines.at(-1), '回复 /resume N 进入对应会话')
})

test('markdown session list clips long previews; throws on non-contiguous or out-of-order indexes', () => {
  const clipped = buildSessionListAsMarkdown([resumeRow({ index: 1, preview: 'x'.repeat(100) })], 0).body.elements[0].content.split('\n')
  assert.ok(clipped[0].length < 100)
  assert.match(clipped[0], /· x+…$/)
  assert.throws(() => buildSessionListAsMarkdown([resumeRow({ index: 1 }), resumeRow({ index: 3 })], 0), /index contract broken/)
  assert.throws(() => buildSessionListAsMarkdown([
    resumeRow({ index: 2, sessionId: 'bbbb00000001' }), resumeRow({ index: 1, sessionId: 'aaaa00000001' }),
  ], 0), /index contract broken/)
})

test('empty markdown session list reuses the shared empty notice', () => {
  const card = buildSessionListAsMarkdown([], 0)
  assert.equal(card.body.elements.length, 1)
  assert.equal(card.body.elements[0].content, '没有可恢复的会话。')
})

// --------------------------------------------------------- quick actions / push --

test('running cards carry the stop button; frozen/read-only views carry none', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  const live = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1100, actions: { stop: true } }).card
  const stopButton = live.body.elements.at(-1)
  assert.equal(stopButton.tag, 'button')
  assert.equal(stopButton.value.action, 'dsh_feishu_round')
  assert.equal(stopButton.value.op, 'stop')
  assert.equal(stopButton.name, 'dsh_feishu_round_stop')
  const plain = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1100 }).card
  assert.ok(!plain.body.elements.some(el => el.tag === 'button'))
})

test('round action parser accepts value, name fallback, and rejects foreign payloads', () => {
  const cardAction = op => ({ action: { value: { action: 'dsh_feishu_round', op }, name: `dsh_feishu_round_${op}` } })
  assert.equal(parseRoundCardAction(cardAction('stop')), 'stop')
  assert.equal(parseRoundCardAction(cardAction('continue')), 'continue')
  assert.equal(parseRoundCardAction({ action: { name: 'dsh_feishu_round_stop' } }), 'stop')
  assert.equal(parseRoundCardAction({ action: { value: { action: 'dsh_feishu_ask_submit' }, name: 'dsh_feishu_round_stop' } }), undefined)
  assert.equal(parseRoundCardAction({ action: { value: { action: 'dsh_feishu_round', op: 'reset' } } }), undefined)
  assert.equal(parseRoundCardAction({}), undefined)
  assert.equal(parseRoundCardAction(null), undefined)
})

test('push cards show cause + end state, session label and the last output line', () => {
  const card = buildPushCard({
    cause: '⏰ 定时任务', reason: 'completed', sessionLabel: 'ab12cd34',
    lastAssistant: ' nightly backup finished, 12 files archived', durationMs: 65_000,
  })
  assert.equal(card.header.title.content, '⏰ 定时任务 · ✅ 完成')
  assert.equal(card.header.template, 'blue')
  const body = card.body.elements[0].content
  assert.match(body, /\*\*会话 ab12cd34\*\* · ✅ 完成 · 1m5s/)
  assert.match(body, /nightly backup finished, 12 files archived/)
  assert.match(body, /\/resume/)
})

test('push cards render errors red and omit an absent duration/assistant line', () => {
  const card = buildPushCard({
    cause: '🖥️ 桌面回合完成', reason: 'error', sessionLabel: 'ef901234',
    lastAssistant: undefined, durationMs: undefined,
  })
  assert.equal(card.header.template, 'red')
  const body = card.body.elements[0].content
  assert.doesNotMatch(body, /· \d/)
  assert.doesNotMatch(body, /^> /m)
})

test('stopping phase renders "⛔ 停止中" in the status line and wins over live phases', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundStreamChunk(state, { type: 'text-delta', text: 'hi' }, 1100)
  foldTurnStopping(state)
  assert.equal(turnPhase(state).kind, 'stopping')
  assert.match(md(buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 2000 }).card), /⛔ 停止中/)
  foldBoundEvent(state, event('turn/end', { turn: 1, reason: { kind: 'aborted' } }, 2500, 2))
  assert.match(turnHeaderTitle(state, 2600), /已停止/)
})

test('request-error adds a warning line to the activity section, cleared by a landing message', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldRequestError(state, 'provider timeout after 30s')
  assert.match(activityOf(buildStatusCard(state, { sessionLabel: 'demo', displayThink: false, now: 1500 }).card), /⚠️ 请求失败：provider timeout after 30s/)
  foldBoundEvent(state, event('assistant/message', { message: { content: [{ type: 'text', text: 'ok' }] } }, 1600, 2))
  assert.doesNotMatch(activityOf(buildStatusCard(state, { sessionLabel: 'demo', displayThink: false, now: 1700 }).card), /请求失败/)
})

test('layout: think/tool activity is pinned below the round panels, above the footer', () => {
  const state = repliedState(2)
  foldBoundEvent(state, event('tool/call', { callId: 'cx', name: 'bash', arguments: '' }, 4000, 99))
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 5000 }).card
  const tags = card.body.elements.map(el => el.tag)
  const panelIdx = tags.indexOf('collapsible_panel')
  assert.ok(panelIdx >= 0)
  const actIdx = card.body.elements.findIndex(el => el.tag === 'markdown' && el.content.includes('🔧 bash · ⏳'))
  assert.ok(actIdx > panelIdx, 'activity element must come after the round panels')
  assert.match(md(card), /^\*\*Round 3\*\*/)
  // Nothing but (footer / buttons) may follow the activity block.
  const after = card.body.elements.slice(actIdx + 1)
  assert.ok(after.every(el => el.tag === 'button' || (el.tag === 'markdown' && el.content.startsWith('---'))),
    `unexpected elements after activity: ${JSON.stringify(after.map(el => el.tag))}`)
})

test('layout: no panels and no activity → status line is the only markdown element (plus footer)', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1000 }).card
  assert.equal(activityOf(card), '')
})

test('child output lines never replace the operator prompt in the header', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'my question' }] }, 1010, 2))
  foldChildEvent(state, 'c1', event('assistant/message', { message: { content: [{ type: 'text', text: 'child answer' }] } }, 1200, 3))
  assert.equal(buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1300 }).card.header.title.content, 'my question')
})
