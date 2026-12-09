/**
 * dsh-orchestrator adaptation (0.19.0): the role record fold, the header
 * role badge, and the executor plan-todo section. The record is a plugin
 * record (`plugin:dsh-orchestrator/role`) — a firehose event outside the
 * SessionEventMap — so the fold is exercised through raw event objects,
 * exactly what `onSessionEvent` delivers.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildStatusCard,
  orchestratorRoleBadge,
  turnHeaderTitle,
} from '../lib/card.js'
import {
  cardTodos,
  foldBoundEvent,
  initialRunState,
  ORCHESTRATOR_MAX_REVIEW_ROUNDS,
  planTodosOf,
} from '../lib/run-state.js'

const ROLE_RECORD = 'plugin:dsh-orchestrator/role'

function event(type, data, time, seq) {
  return { type, data, time, seq }
}

/** A minimal but valid role record payload. */
function roleRecord(role, overrides = {}) {
  return { role, reason: 'activate', plan: null, reviewRound: 0, notes: null, prev: null, selection: null, ...overrides }
}

/** All markdown text on a card — status line, activity, and folded panels. */
function md(card) {
  return card.body.elements.flatMap(element => {
    if (element.tag === 'markdown') return [element.content]
    if (element.tag === 'collapsible_panel') {
      return element.elements.filter(child => child.tag === 'markdown').map(child => child.content)
    }
    return []
  }).join('\n')
}

// ------------------------------------------------------------------- fold --

test('fold: an executor role record arms the orchestrator state with plan and round', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', {
    reason: 'handoff',
    plan: '# P\n\n## Steps\n1. a\n2. b',
    reviewRound: 0,
  }), 1000, 1))
  assert.deepEqual(state.orchestrator, { role: 'executor', reason: 'handoff', plan: '# P\n\n## Steps\n1. a\n2. b', reviewRound: 0 })
})

test('fold: role null clears the state (off / done semantics)', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# P' }), 1000, 1))
  assert.ok(state.orchestrator !== undefined)
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord(null, { reason: 'off', prev: 'executor' }), 1100, 2))
  assert.equal(state.orchestrator, undefined)
})

test('fold: off / done / model-changed with a real role also clear the state', () => {
  for (const reason of ['off', 'done', 'model-changed']) {
    const state = initialRunState()
    foldBoundEvent(state, event(ROLE_RECORD, roleRecord('planner', { reason, plan: '# P' }), 1000, 1))
    assert.equal(state.orchestrator, undefined, reason)
  }
})

test('fold: whole-value replace — a new record replaces plan and round entirely', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# old', reviewRound: 0 }), 1000, 1))
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('planner', { reason: 'review', plan: null, reviewRound: 2, prev: 'executor' }), 1100, 2))
  assert.deepEqual(state.orchestrator, { role: 'planner', reason: 'review', plan: undefined, reviewRound: 2 })
})

test('fold: malformed records are no-ops, never throws', () => {
  const state = initialRunState()
  for (const junk of [undefined, null, 42, 'x', [], {}, { role: 'boss' }, { role: 1 }]) {
    foldBoundEvent(state, event(ROLE_RECORD, junk, 1000, 1))
  }
  assert.equal(state.orchestrator, undefined)
})

test('fold: a malformed record never clears a LIVE orchestrator state (no-op, not clear)', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', {
    reason: 'handoff',
    plan: '# P\n\n## Steps\n1. a\n2. b',
    reviewRound: 1,
  }), 1000, 1))
  const live = state.orchestrator
  assert.ok(live !== undefined)
  for (const junk of [undefined, null, 42, 'x', [], {}, { role: 'boss' }, { role: 1 }, { plan: '# drift' }]) {
    foldBoundEvent(state, event(ROLE_RECORD, junk, 1100, 2))
    assert.deepEqual(state.orchestrator, live, `junk=${JSON.stringify(junk)} must keep the armed state`)
  }
  // Control: a REAL role:null record still clears the armed state.
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord(null, { reason: 'off', prev: 'executor' }), 1200, 3))
  assert.equal(state.orchestrator, undefined)
})

test('fold: the phase-seal record and unknown plugin records stay no-ops', () => {
  const state = initialRunState()
  foldBoundEvent(state, event('plugin:dsh-orchestrator/phase', { openSeq: 1, card: {} }, 1000, 1))
  foldBoundEvent(state, event('plugin:some-other/record', { anything: true }, 1000, 2))
  assert.equal(state.orchestrator, undefined)
})

test('fold: turn/start does not clear the orchestrator state (loop spans turns)', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# P' }), 1000, 1))
  foldBoundEvent(state, event('turn/start', { turn: 2 }, 2000, 2))
  assert.ok(state.orchestrator !== undefined)
  assert.equal(state.todo, undefined, 'plain todo/write still clears on turn/start')
})

// ------------------------------------------------------------ planTodosOf --

test('planTodosOf: parses ## Steps and Chinese ## 执行步骤, other headings close the section', () => {
  assert.deepEqual(planTodosOf('# P\n\n## Steps\n1. Inspect code\n2) Apply fix\n\n## Notes\n1. Ignored'), [
    { content: 'Inspect code', status: 'pending' },
    { content: 'Apply fix', status: 'pending' },
  ])
  assert.deepEqual(planTodosOf('# 计划\n\n## 执行步骤\n1. 写入 demo.txt\n2. 校验行数\n\n### 备注\n1. 忽略'), [
    { content: '写入 demo.txt', status: 'pending' },
    { content: '校验行数', status: 'pending' },
  ])
  assert.deepEqual(planTodosOf(null), [])
  assert.deepEqual(planTodosOf(undefined), [])
  assert.deepEqual(planTodosOf(''), [])
})

test('planTodosOf: skips fenced blocks and renumbers from 1 in document order', () => {
  assert.deepEqual(planTodosOf('## Steps\n0. bootstrap\n1. inspect\n```\n1. not a step\n```\n3. apply'), [
    { content: 'bootstrap', status: 'pending' },
    { content: 'inspect', status: 'pending' },
    { content: 'apply', status: 'pending' },
  ])
})

// --------------------------------------------------------------- cardTodos --

test('cardTodos: executor plan todos render while the executor runs', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '## Steps\n1. a\n2. b' }), 1000, 1))
  assert.deepEqual(cardTodos(state), [
    { content: 'a', status: 'pending' },
    { content: 'b', status: 'pending' },
  ])
})

test('cardTodos: live todo/write with the same item count overlays progress onto the plan', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '## Steps\n1. a\n2. b' }), 1000, 1))
  foldBoundEvent(state, event('todo/write', { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] }, 1100, 2))
  assert.deepEqual(cardTodos(state), [
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'in_progress' },
  ])
})

test('cardTodos: planner role or missing steps fall back to the plain todo snapshot', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('planner', { reason: 'review', plan: '## Steps\n1. a' }), 1000, 1))
  assert.equal(cardTodos(state), undefined)
  const withTodo = initialRunState()
  withTodo.todo = [{ content: 'plain', status: 'pending' }]
  assert.deepEqual(cardTodos(withTodo), [{ content: 'plain', status: 'pending' }])
})

test('cardTodos: a restructured live snapshot (different item count) wins over the plan list', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '## Steps\n1. a\n2. b' }), 1000, 1))
  // The executor rewrote the breakdown to 3 items — the live snapshot must
  // render as-is, not be replaced by the stale full-pending plan list.
  foldBoundEvent(state, event('todo/write', { todos: [
    { content: 'a (split)', status: 'completed' },
    { content: 'b (new)', status: 'in_progress' },
    { content: 'c (added)', status: 'pending' },
  ] }, 1100, 2))
  assert.deepEqual(cardTodos(state), [
    { content: 'a (split)', status: 'completed' },
    { content: 'b (new)', status: 'in_progress' },
    { content: 'c (added)', status: 'pending' },
  ])
})

test('cardTodos: an absent or empty live snapshot falls back to the plan todos', () => {
  const state = initialRunState()
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '## Steps\n1. a\n2. b' }), 1000, 1))
  assert.deepEqual(cardTodos(state), [
    { content: 'a', status: 'pending' },
    { content: 'b', status: 'pending' },
  ], 'no todo/write yet → the plan list renders')
  // The executor wrote and then cleared the list (turn/start semantics or an
  // explicit empty write) — back to the plan list, never an empty section.
  foldBoundEvent(state, event('todo/write', { todos: [] }, 1100, 2))
  assert.deepEqual(cardTodos(state), [
    { content: 'a', status: 'pending' },
    { content: 'b', status: 'pending' },
  ])
})

// ------------------------------------------------------------- card badge --

test('role badge: planner, executor, review round; inactive renders nothing', () => {
  const idle = initialRunState()
  assert.equal(orchestratorRoleBadge(idle), '')
  const planner = initialRunState()
  planner.orchestrator = { role: 'planner', reason: 'user', plan: undefined, reviewRound: 0 }
  assert.equal(orchestratorRoleBadge(planner), ' · 🧠 Planner')
  const executor = initialRunState()
  executor.orchestrator = { role: 'executor', reason: 'handoff', plan: '# P', reviewRound: 0 }
  assert.equal(orchestratorRoleBadge(executor), ' · 🔧 Executor')
  const review = initialRunState()
  review.orchestrator = { role: 'planner', reason: 'review', plan: '# P', reviewRound: 3 }
  assert.equal(orchestratorRoleBadge(review), ` · 🔁 Review 3/${ORCHESTRATOR_MAX_REVIEW_ROUNDS}`)
})

test('header title: the badge trails every live phase; no badge when the loop is off', () => {
  const plain = initialRunState()
  foldBoundEvent(plain, event('turn/start', { turn: 1 }, 1000, 1))
  assert.equal(turnHeaderTitle(plain, 1000), 'Round 1 · ⚙️ processing')

  const orchestrated = initialRunState()
  orchestrated.running = true
  orchestrated.turnStartedAt = 1000
  orchestrated.roundStartedAt = 1000
  orchestrated.orchestrator = { role: 'executor', reason: 'handoff', plan: '# P', reviewRound: 1 }
  assert.equal(turnHeaderTitle(orchestrated, 1000), 'Round 1 · ⚙️ processing · 🔧 Executor')
})

test('status card: executor plan todos render as the Todo section; byte-identical regression without the loop', () => {
  const plain = initialRunState()
  foldBoundEvent(plain, event('turn/start', { turn: 1 }, 1000, 1))
  const plainCard = buildStatusCard(plain, { sessionLabel: 'x', displayThink: false, now: 1000 }).card
  assert.doesNotMatch(md(plainCard), /📋 Todo/)

  const state = initialRunState()
  foldBoundEvent(state, event('turn/start', { turn: 1 }, 1000, 1))
  foldBoundEvent(state, event(ROLE_RECORD, roleRecord('executor', { reason: 'handoff', plan: '# P\n## Steps\n1. alpha\n2. beta' }), 1100, 2))
  const card = buildStatusCard(state, { sessionLabel: 'x', displayThink: false, now: 1200 }).card
  // Todo now lives in a collapsed panel: its progress header is the panel
  // title, the task items are the panel's markdown element.
  const todoPanel = card.body.elements.find(el =>
    el.tag === 'collapsible_panel' && String(el.header?.title?.content ?? '').includes('📋 Todo'))
  assert.ok(todoPanel !== undefined, 'a collapsed Todo panel rendered')
  assert.equal(todoPanel.expanded, false)
  assert.match(todoPanel.header.title.content, /📋 Todo · ☑ 0\/2/)
  assert.match(todoPanel.elements[0].content, /- \[ \] alpha/)
  assert.match(todoPanel.elements[0].content, /- \[ \] beta/)
})
