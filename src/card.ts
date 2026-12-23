/**
 * Turn-card builder: projects the pure {@link RunState} into a Feishu card
 * (JSON schema 2.0) plus a content hash the publisher uses to skip no-op
 * updates. ONE card per TURN: opened at turn/start, patched in place on the
 * status beat (hash-gated) as replies settle, frozen GREEN at a completed
 * turn/end (red on error, pale yellow on max-tokens, grey otherwise). Every
 * non-empty assistant reply is a `collapsible_panel` (latest expanded, older
 * ones collapsed), titled with the settlement clock at its left edge. `round`
 * is a session-level counter shown as a stat — pure-tool rounds advance it
 * without taking a panel; a card carries at most 10 reply panels before it
 * rotates. A separate final card at turn/end carries the last reply verbatim.
 *
 * Layout: header = latest user prompt (first line) over `<id8> · <profile>`;
 * body = Round status line, one-line think / tool activity, all round reply
 * panels, then folded subagent / todo panels. The stats footer closes the
 * markdown body after an `---` divider — schema V2 cards REJECT the legacy
 * `note` tag (server error 200861), so no note element may appear in a 2.0
 * body. The think tail text appears only when the operator turns it on
 * (`/feishu-plugin think off` hides it; on by default).
 *
 * Feishu collapses panel state on a whole-card patch (im.message.patch
 * rebuilds the card) — accepted for this release; a frozen card no longer
 * patches, so a reader can expand panels freely after the turn ends.
 */

import type { RunState } from './run-state.ts'
import { cardTodos, contextTokensEstimate, finalReplyText, ORCHESTRATOR_MAX_REVIEW_ROUNDS, reasoningTail, streamingTextTail, subagentDisplayLabel, subagentRows } from './run-state.ts'
import { clipLine, closeOpenFence, formatClock, formatDuration, formatWhen, repairMojibake, truncateBody } from './text.ts'
import type { ResumeRow } from './resume-table.ts'

/**
 * Feishu card JSON schema 2.0 (sent as JSON string, msg_type stays
 * `interactive`): markdown elements in the body render headings, task lists,
 * fenced code blocks (with language highlighting) and GFM tables natively.
 * The header is optional — body cards ship without one (a reply should not
 * repeat the turn-card banner).
 */
export interface Schema2Card {
  schema: '2.0'
  config: { width_mode: string }
  header?: {
    title: { tag: 'plain_text'; content: string }
    subtitle?: { tag: 'plain_text'; content: string }
    template: 'blue' | 'green' | 'red' | 'grey' | 'orange' | 'yellow'
  }
  body: { elements: Array<Record<string, unknown>> }
}

/** Any card shape the gateway can send. */
export type AnyCard = Schema2Card

/** Card build inputs beyond the run state. */
export interface CardContext {
  /** Short (8-char) bound session id for the header subtitle. */
  sessionLabel: string
  /** Whether the think tail line is shown (default off). */
  displayThink: boolean
  /** Rendering clock (epoch ms) — elapsed timers derive from it. */
  now: number
  /**
   * Quick actions rendered as buttons under the body (taps arrive via
   * card.action.trigger → parseRoundCardAction). The running card carries the
   * stop gesture; absent = no buttons (frozen card / read-only views).
   */
  actions?: { readonly stop?: boolean; readonly continue?: boolean }
  /**
   * Agent-preset id of the bound session — a session-level fact the run
   * state never observes, so it rides the context like sessionLabel.
   * undefined = unknown; the footer omits the field entirely.
   */
  preset?: string
  /** Profile name of the launching dsh profile — header subtitle when known. */
  profileName?: string
  /** 1-based card index after a mid-turn rotation; ≥2 adds `· 卡 N` to the subtitle. */
  cardIndex?: number
  /** True for the turned-end process card frozen to grey (no stop button). */
  frozen?: boolean
  /**
   * Set on an old card archived by a mid-turn rotation: the number of the NEW
   * card that continues this turn. Rendered grey with a `📎 已归档 · 续见卡 N`
   * title — deliberately NOT an end phrase, because the turn is still running.
   * Mutually exclusive with `frozen` (turn/end) in practice.
   */
  archivedTo?: number
}

/** Tail-line clip for the think tail inside the activity list. */
const TAIL_CLIP = 200
/** Clip for the latest-LLM-message bullet. */
const MSG_CLIP = 120
/** Clip for a subagent's last output line. */
const SUB_TAIL_CLIP = 80
/** Clip for one todo task-list item. */
const TODO_CLIP = 60
/** Subagent rows listed in the subagent section. */
const SUBAGENT_ITEMS = 5
/** Header line: first line of the user prompt, clipped to this width. */
const PROMPT_CLIP = 60
/** Folded-panel header: one clipped line of the round's reply. */
const PANEL_TITLE_CLIP = 48
/** Max characters kept in one folded round body. */
const PANEL_BODY_CHARS = 4000
/** Total characters of all folded round bodies before the oldest are dropped. */
const PANEL_BUDGET_CHARS = 18000

/** Emoji for a turn-end reason kind. */
export function turnEndIcon(reason: string | undefined): string {
  switch (reason) {
    case 'completed': return '✅'
    case 'error': return '❌'
    case 'aborted': return '⛔'
    case 'max-tokens': return '⚠️'
    case 'blocked': return '🚫'
    default: return '❕'
  }
}

/** Header title word for a turn-end reason kind (空 for mid-run). */
function turnEndWord(reason: string | undefined): string {
  switch (reason) {
    case 'completed': return '完成'
    case 'error': return '失败'
    case 'aborted': return '已停止'
    case 'max-tokens': return '达到长度上限'
    case 'blocked': return '被拦截'
    default: return '已结束'
  }
}

// ------------------------------------------------------------------- phase --

/** Live phase of the turn, in header-priority order. */
export type TurnPhase =
  | { readonly kind: 'ended'; readonly reason: string | undefined }
  | { readonly kind: 'stopping' }
  | { readonly kind: 'tool'; readonly name: string; readonly since: number }
  | { readonly kind: 'thinking'; readonly since: number }
  | { readonly kind: 'subagent'; readonly live: number }
  | { readonly kind: 'processing' }

/**
 * Classify the turn's current phase: a running tool beats thinking, thinking
 * beats waiting on subagents, everything else running is "processing". The
 * subagent phase means the main agent is between rounds while child sessions
 * still work (no live tool call, no reasoning deltas). A stop in flight
 * (agent/turn-stopping observed, settlement pending) beats every live phase.
 */
export function turnPhase(state: RunState): TurnPhase {
  if (!state.running) return { kind: 'ended', reason: state.turnEndReason }
  if (state.stopping) return { kind: 'stopping' }
  if (state.currentTool !== undefined) {
    return { kind: 'tool', name: state.currentTool.name, since: state.currentTool.startedAt }
  }
  if (state.thinkingSince !== undefined) return { kind: 'thinking', since: state.thinkingSince }
  const live = subagentRows(state).filter(row => row.outcome === undefined).length
  if (live > 0) return { kind: 'subagent', live }
  return { kind: 'processing' }
}

/**
 * Round number for the header/status line: the round IN FLIGHT while running
 * (completed rounds + 1 — "Round 3 · 🤔 thinking" reads as the third round
 * underway), or the total count once the turn ended. This is TURN-level and
 * never resets on a card rotation — card 2 continues at Round 11.
 */
export function roundNumber(state: RunState): number {
  return state.running ? state.rounds + 1 : state.rounds
}

/**
 * Role badge of the dsh-orchestrator loop, appended to the header title when
 * the bound session runs the loop: `· 🧠 Planner`, `· 🔧 Executor`, and a
 * review round shows `· 🔁 Review N/10` (the denominator is the loop's
 * documented default cap — the role record does not carry the configured
 * value). Inactive sessions render nothing (byte-identical to 0.18.1).
 */
export function orchestratorRoleBadge(state: RunState): string {
  const orch = state.orchestrator
  if (orch === undefined) return ''
  if (orch.role === 'planner') {
    // A review transition means the planner is judging the executor's report.
    return orch.reason === 'review'
      ? ` · 🔁 Review ${orch.reviewRound}/${ORCHESTRATOR_MAX_REVIEW_ROUNDS}`
      : ' · 🧠 Planner'
  }
  return ' · 🔧 Executor'
}

/**
 * Header title line: `Round 3 · 🔧 bash · 8s` while running,
 * `Round 3 · ✅ 完成 · 3m12s` once ended. The orchestrator role badge (when
 * the loop is active) trails the phase.
 */
export function turnHeaderTitle(state: RunState, now: number, settledRoundMs?: number): string {
  const round = roundNumber(state)
  const badge = orchestratorRoleBadge(state)
  if (settledRoundMs !== undefined && state.running) {
    return `Round ${state.rounds} · 💬 回复 · ${formatDuration(settledRoundMs)}${badge}`
  }
  const phase = turnPhase(state)
  switch (phase.kind) {
    case 'ended': {
      const elapsed = state.turnStartedAt !== undefined && state.turnEndedAt !== undefined
        ? state.turnEndedAt - state.turnStartedAt
        : 0
      return `Round ${round} · ${turnEndIcon(phase.reason)} ${turnEndWord(phase.reason)} · ${formatDuration(elapsed)}${badge}`
    }
    case 'tool':
      return `Round ${round} · 🔧 ${phase.name} · ${formatDuration(Math.max(0, now - phase.since))}${badge}`
    case 'thinking':
      return `Round ${round} · 🤔 thinking · ${formatDuration(Math.max(0, now - phase.since))}${badge}`
    case 'stopping':
      return `Round ${round} · ⛔ 停止中${badge}`
    case 'subagent':
      return `Round ${round} · ⏳ subagent ×${phase.live}${badge}`
    case 'processing':
      return `Round ${round} · ⚙️ processing${badge}`
  }
}

/**
 * End-state color. Green is strictly "ran to completion"; red = error/blocked,
 * pale yellow = hit the length ceiling, grey = stopped / unknown end reason.
 */
export function endTemplate(reason: string | undefined): NonNullable<Schema2Card['header']>['template'] {
  if (reason === 'completed') return 'green'
  if (reason === 'error' || reason === 'blocked') return 'red'
  if (reason === 'max-tokens') return 'yellow'
  return 'grey'
}

/** Header color: blue while running, end-state color once settled. */
function turnTemplate(state: RunState): NonNullable<Schema2Card['header']>['template'] {
  return state.running ? 'blue' : endTemplate(state.turnEndReason)
}

// ---------------------------------------------------------------- sections --

/**
 * Activity lines of the accumulating card: think state, tool state and the
 * streaming tail are each capped to ONE latest line so a phone never has to
 * scroll through the round's whole history. Tool calls accumulate in the
 * stats footer; only the in-flight tool (and its optional digest) shows here.
 */
function activityLines(state: RunState, now: number, displayThink: boolean): string[] {
  const lines: string[] = []
  if (state.thinkingSince !== undefined) {
    const duration = formatDuration(Math.max(0, now - state.thinkingSince))
    const tail = displayThink ? reasoningTail(state) : undefined
    lines.push(`🤔 think · ${duration}${tail === undefined ? '' : ` — _${clipLine(tail, TAIL_CLIP)}_`}`)
  }
  const tool = state.currentTool
  if (tool !== undefined) {
    lines.push(`🔧 ${tool.name} · ⏳ ${formatDuration(Math.max(0, now - tool.startedAt))}`)
  } else {
    // Only the LATEST settled tool shows here (the status line stays one
    // line); its toolDetail digest rides as an indented continuation.
    const settled = state.toolHistory.at(-1)
    if (settled !== undefined) {
      const detail = toolDetailDigest(state, settled.name)
      lines.push(`🔧 ${settled.name} · ${settled.ok ? '✔' : '✘'} ${formatDuration(settled.durationMs)}${detail === '' ? '' : `\n  ⮡ ${detail}`}`)
    }
  }
  const streaming = streamingTextTail(state)
  if (streaming !== undefined) lines.push(`✍️ _${clipLine(streaming, TAIL_CLIP)}_`)
  if (state.lastError !== undefined) lines.push(`⚠️ 请求失败：${clipLine(state.lastError, TAIL_CLIP)}`)
  return lines
}

/** Latest tool digest (config `toolDetail: brief | full`), clipped to a line. */
function toolDetailDigest(state: RunState, name: string): string {
  for (let i = state.toolHistory.length - 1; i >= 0; i--) {
    const row = state.toolHistory[i]!
    if (row.name !== name || row.detail === undefined) continue
    return clipLine(row.detail, TAIL_CLIP)
  }
  return ''
}

/** First visible line of the operator's prompt, clipped for the card header. */
function promptTitle(state: RunState): string {
  const prompt = state.userPrompt
  if (prompt === undefined || prompt.trim() === '') return '（无用户提问）'
  // A multi-line prompt must show its FIRST line — `clipLine` folds newlines
  // into spaces, so take the line explicitly before clipping. Skip blank
  // leading lines (a stray initial newline is not a meaningful title).
  const first = prompt.split(/\r?\n/).find(line => line.trim() !== '') ?? ''
  return first === '' ? '（无用户提问）' : clipLine(first, PROMPT_CLIP)
}

/** Header subtitle: bound short id plus the launching profile when known. */
function cardSubtitle(sessionLabel: string, profileName: string | undefined, cardIndex?: number): string {
  const base = profileName === undefined || profileName === ''
    ? sessionLabel
    : `${sessionLabel} · ${profileName}`
  return cardIndex !== undefined && cardIndex >= 2 ? `${base} · 卡 ${cardIndex}` : base
}

/** End phrase for the final card's header/body (`✅ 完成`, `❌ 失败`, …). */
function endPhrase(state: RunState): string {
  return `${turnEndIcon(state.turnEndReason)} ${turnEndWord(state.turnEndReason)}`
}

/**
 * Status line for a card archived by a mid-turn rotation: the range of ROUND
 * COUNTER values observed while this card was live (`**Round 31–46**`), or a
 * single round when it held one reply. A card archived before any reply
 * settled has no range to state. Deliberately omits phase/elapsed/in-flight
 * text — an archived card is a read-only record, never a running/ended turn.
 */
function archivedStatusRange(state: RunState): string | undefined {
  const first = state.roundReplies[0]?.round
  if (first === undefined) return undefined
  return first === state.rounds ? `**Round ${state.rounds}**` : `**Round ${first}–${state.rounds}**`
}

/**
 * One panel per LLM REPLY (not per round), in settlement order (old first).
 * Pure-tool rounds advance the `rounds` counter but do not create a panel, so
 * twenty tool rounds between two replies leave no empty panel behind. The
 * LATEST reply ships expanded so the conclusion is readable without a tap;
 * older ones fold. Each title starts with the reply's local clock (`14:23`)
 * at the LEFT edge, then its Round counter, duration and a clipped preview.
 * Verbatim bodies keep the per-panel cap and total budget — over budget the
 * OLDEST panels drop. While the turn runs, a collapsed `（生成中）` placeholder
 * for the in-flight round is appended last (it is NOT a reply and never
 * counts toward the 10-reply rotation cap); it vanishes at turn/end.
 */
function roundPanels(state: RunState, includeInFlight = true): Array<Record<string, unknown>> {
  const replies = state.roundReplies
  const capped = replies.map(rep => ({
    ...rep,
    text: closeOpenFence(repairMojibake(truncateBody(rep.text, PANEL_BODY_CHARS))),
  }))
  let kept = capped
  let dropped = 0
  let chars = capped.reduce((sum, rep) => sum + rep.text.length, 0)
  while (chars > PANEL_BUDGET_CHARS && kept.length > 0) {
    chars -= kept[0]!.text.length
    kept = kept.slice(1)
    dropped += 1
  }
  const panels: Array<Record<string, unknown>> = kept.map((rep, index) => {
    // Defensive: a reply folded before this field existed (or a hand-built
    // test state) has no time — render no clock rather than a bogus 00:00.
    const clock = typeof rep.time === 'number' && Number.isFinite(rep.time)
      ? `**${formatClock(rep.time)}** · `
      : ''
    const title = `${clock}**Round ${rep.round}** · ${formatDuration(rep.durationMs)} · ${clipLine(rep.text, PANEL_TITLE_CLIP)}`
    return {
      tag: 'collapsible_panel',
      expanded: index === kept.length - 1,
      header: { title: { tag: 'markdown', content: title } },
      elements: [{ tag: 'markdown', content: rep.text }],
    }
  })
  if (includeInFlight && state.running) {
    const tail = streamingTextTail(state)
    panels.push({
      tag: 'collapsible_panel',
      expanded: false,
      header: { title: { tag: 'markdown', content: `**Round ${roundNumber(state)}** · （生成中）· ⏳` } },
      elements: [{ tag: 'markdown', content: tail === undefined ? '_生成中…_' : `✍️ _${clipLine(tail, TAIL_CLIP)}_` }],
    })
  }
  if (dropped > 0) {
    panels.unshift({ tag: 'markdown', content: `_… 更早 ${dropped} 条回复（已省略）_` })
  }
  return panels
}

/** Folded subagent / Todo panels — kept from the old card, now collapsed. */
function foldedPanels(state: RunState): Array<Record<string, unknown>> {
  const panels: Array<Record<string, unknown>> = []
  const subs = subagentItems(state)
  if (subs.length > 0) {
    const live = subagentRows(state).filter(row => row.outcome === undefined).length
    panels.push({
      tag: 'collapsible_panel',
      expanded: false,
      header: { title: { tag: 'markdown', content: `**🧵 子代理**${live > 0 ? ` · ⏳ ×${live}` : ''}` } },
      elements: [{ tag: 'markdown', content: subs.join('\n') }],
    })
  }
  const todo = todoSectionLines(state)
  if (todo !== undefined) {
    panels.push({
      tag: 'collapsible_panel',
      expanded: false,
      header: { title: { tag: 'markdown', content: todo[0]! } },
      elements: [{ tag: 'markdown', content: todo.slice(1).join('\n') }],
    })
  }
  return panels
}

/** Outcome words for a settled subagent row. */
const SUBAGENT_OUTCOME: Record<string, string> = {
  completed: '✔ 完成',
  failed: '✘ 失败',
  cancelled: '⛔ 已取消',
}

/**
 * Subagent list items: status info first (running marker + rounds + last
 * tool, or the settled outcome), then the child's last output line.
 */
function subagentItems(state: RunState): string[] {
  return subagentRows(state).slice(0, SUBAGENT_ITEMS).map(row => {
    if (row.outcome !== undefined) {
      return `- ${subagentDisplayLabel(row)} · ${SUBAGENT_OUTCOME[row.outcome] ?? row.outcome}`
    }
    const parts = [`- ${subagentDisplayLabel(row)} · ⏳ round ${row.rounds}`]
    if (row.lastTool !== undefined) parts.push(`🔧 ${row.lastTool}`)
    if (row.tail !== undefined) parts.push(`_${clipLine(row.tail, SUB_TAIL_CLIP)}_`)
    return parts.join(' · ')
  })
}

/**
 * Todo section lines: the `☑ x/z` status on the FIRST line, then one GFM
 * task-list item per entry — `- [x]` done, `- [ ]` pending, in-progress
 * carries a ◐ marker (a task list has no native in-progress state). Items
 * with an empty title are counted in the progress but not rendered. Unlike
 * the old one-line todo, the section stays visible when everything is done —
 * an all-checked list is the turn's closing state, not noise. The
 * orchestrator's executor plan todos take priority ({@link cardTodos}); a
 * plain todo/write snapshot renders when the loop is not driving the work.
 */
function todoSectionLines(state: RunState): string[] | undefined {
  const todo = cardTodos(state)
  if (todo === undefined || todo.length === 0) return undefined
  const done = todo.filter(item => item.status === 'completed').length
  const header = `##### 📋 Todo · ☑ ${done}/${todo.length}${done === todo.length ? ' · 全部完成' : ''}`
  const items = todo
    .filter(item => item.content.trim() !== '')
    .map(item => {
      if (item.status === 'completed') return `- [x] ${clipLine(item.content, TODO_CLIP)}`
      if (item.status === 'in_progress') return `- [ ] ◐ ${clipLine(item.content, TODO_CLIP)}`
      return `- [ ] ${clipLine(item.content, TODO_CLIP)}`
    })
  return [header, ...items]
}

// ------------------------------------------------------------------ footer --

/**
 * Optional fields of the shared stats footer. Every field is independent —
 * unavailable data simply stays out of the line and its separator never
 * renders. `ctx` (context occupancy) and `CH` (prompt-cache hit rate) are
 * TWO separate indicators: occupancy = billed context tokens vs the model's
 * window; hit rate = cacheRead / (input + cacheRead + cacheWrite), output
 * excluded, route-segment cumulative (TUI footer semantics).
 */
export interface FooterFields {
  /** Elapsed time of the turn (ms). */
  elapsedMs?: number
  /** Model id (`deepseek-v4`, provider prefix stripped here). */
  model?: string
  /** Context occupancy in percent (needs a known window; 0–100). */
  contextPercent?: number
  /** Fallback context size in tokens when no window is known. */
  contextTokens?: number
  /** Prompt-cache hit rate in percent — only when the gateway reports caching. */
  cacheHitPercent?: number
  /** Settled tool-call count of the current turn. */
  toolCalls?: number
  /**
   * Reasoning-effort level as rendered (`high`, `medium`, `low`, or `off`;
   * undefined = unknown — field omitted entirely).
   */
  thinking?: string
  /**
   * Agent-preset id of the bound session (`standard`, ...). Session-level
   * fact — the caller supplies it (run state never observes presets);
   * undefined = unknown and the field stays out.
   */
  preset?: string
  /** First-token latency of the round that just settled (ms) — settled cards only. */
  firstTokenMs?: number
  /** Output tokens of the round that just settled — settled cards only. */
  outputTokens?: number
}

/** Compact token count for narrow screens (`950`, `12.3k`, `1.2M`). */
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return `${Math.round(n)}`
}

/** First-token latency rendering: sub-second values are meaningful (a whole-second round would hide a 200ms TTFT). */
function formatTtft(ms: number): string {
  const rounded = Math.max(0, Math.round(ms))
  return rounded < 1000 ? `${rounded}ms` : formatDuration(rounded)
}

/** Short display name of a model id: last path segment (`org/deepseek-v4` → `deepseek-v4`). */
export function shortModelName(model: string): string {
  const last = model.split('/').pop() ?? model
  return last === '' ? model : last
}

/**
 * Assemble the stats-footer line, e.g.
 * `⏱ 12m34s · 🤖 deepseek-v4 · 🧠 high · 🧩 standard · 📊 ctx 43% · ⚡ CH 85.0% · 🔧 23 calls`.
 * The round lives in the card header, never here.
 * Fields with no value (or zero counters) are skipped; separators only join
 * fields that actually rendered. Returns '' when nothing is available.
 */
export function buildFooter(fields: FooterFields): string {
  const parts: string[] = []
  if (fields.elapsedMs !== undefined) parts.push(`⏱ ${formatDuration(fields.elapsedMs)}`)
  if (fields.model !== undefined && fields.model !== '') parts.push(`🤖 ${shortModelName(fields.model)}`)
  if (fields.thinking !== undefined) parts.push(`🧠 ${fields.thinking}`)
  if (fields.preset !== undefined && fields.preset !== '') parts.push(`🧩 ${fields.preset}`)
  if (fields.contextPercent !== undefined) {
    parts.push(`📊 ctx ${Math.min(100, Math.max(0, Math.round(fields.contextPercent)))}%`)
  } else if (fields.contextTokens !== undefined && fields.contextTokens > 0) {
    parts.push(`📊 ctx ${fmtTokens(fields.contextTokens)}`)
  }
  if (fields.cacheHitPercent !== undefined) parts.push(`⚡ CH ${fields.cacheHitPercent.toFixed(1)}%`)
  if (fields.toolCalls !== undefined && fields.toolCalls > 0) parts.push(`🔧 ${fields.toolCalls} calls`)
  if (fields.firstTokenMs !== undefined) parts.push(`⚡ ttft ${formatTtft(fields.firstTokenMs)}`)
  if (fields.outputTokens !== undefined && fields.outputTokens > 0) parts.push(`📤 ${fmtTokens(fields.outputTokens)} tok`)
  return parts.join(' · ')
}

/**
 * Derive the footer fields from the run state + rendering clock. Percent
 * needs a known context window; without it the raw estimate stands in.
 * The thinking field only appears once a request/header was observed
 * (before that we cannot distinguish "off" from "unknown").
 */
export function footerFieldsOf(state: RunState, now: number): FooterFields {
  const elapsedMs = !state.running && state.turnStartedAt !== undefined && state.turnEndedAt !== undefined
    ? state.turnEndedAt - state.turnStartedAt
    : state.turnStartedAt !== undefined
      ? now - state.turnStartedAt
      : undefined
  const tokens = contextTokensEstimate(state)
  const toolCalls = state.toolsDone + state.toolsFailed
  return {
    elapsedMs,
    model: state.model,
    contextPercent: tokens !== undefined && state.contextWindow !== undefined && state.contextWindow > 0
      ? (tokens / state.contextWindow) * 100
      : undefined,
    contextTokens: state.contextWindow !== undefined ? undefined : tokens,
    // CH renders only when the gateway actually reports cache usage — a
    // no-cache gateway (zhipu GLM reports neither component) leaves the
    // field absent rather than showing a meaningless 0.0%.
    cacheHitPercent: state.cacheReadTokens > 0 || state.cacheWriteTokens > 0
      ? state.cacheHitRate
      : undefined,
    toolCalls,
    // A seen header proves the route is known; effort absent from it means
    // reasoning is off for that route. We KEEP `🧠 off` in that case rather
    // than omitting the field: the footer's all-fields-optional design already
    // uses omission to mean "unknown", so rendering off preserves the three-way
    // distinction (unknown / off / level) the status card promises.
    thinking: state.model === undefined
      ? undefined
      : state.reasoningEffort !== undefined && state.reasoningEffort !== 'off'
        ? state.reasoningEffort
        : 'off',
  }
}

// --------------------------------------------------------------- turn card --

/**
 * The stats footer as a standalone markdown element that CLOSES the card
 * body: `---` + the compact stats line. Schema V2 has no note component
 * (server rejects `tag: note` with 200861), so the footer rides a markdown
 * element. It is the LAST element (after every folded panel) so the divider
 * visually seals the whole accumulating card. An empty footer emits nothing.
 */
function statsFooterElement(footer: string): Record<string, unknown> | undefined {
  return footer === '' ? undefined : { tag: 'markdown', content: `---\n\n${footer}` }
}

/**
 * Build the accumulating process card for the current card of a turn. The
 * returned hash covers every rendered string (header, status line, activity,
 * panels, footer) so the 5s beat skips a patch when nothing visible changed —
 * while any round settlement, phase move or tail growth triggers one.
 * `frozen` renders the turn/end card (`✅ 完成`); `archivedTo` renders an OLD
 * card retired by a mid-turn rotation as a read-only `📎 已归档` record — the
 * turn is still running on the new card, so no end phrase and no "生成中".
 */
export function buildStatusCard(state: RunState, context: CardContext): { card: Schema2Card; hash: string } {
  const { sessionLabel, displayThink, now, actions, preset, profileName, cardIndex, frozen, archivedTo } = context
  // `frozen` is only a hint for the title/buttons; the color follows the
  // turn's end reason so a successful turn's card is GREEN, not grey.
  const title = frozen
    ? endPhrase(state)
    : archivedTo !== undefined
      ? `📎 已归档 · 续见卡 ${archivedTo}`
      : promptTitle(state)
  const subtitle = cardSubtitle(sessionLabel, profileName, cardIndex)
  // Archived cards stay grey (read-only record). A frozen end-of-turn card
  // now carries the END color — green on success, red on error, pale yellow
  // on max-tokens, grey on stop/unknown — instead of always grey.
  const template = archivedTo !== undefined ? 'grey' : turnTemplate(state)

  const phase = turnPhase(state)
  const phaseWord = phase.kind === 'ended'
    ? endPhrase(state)
    : phase.kind === 'stopping'
      ? '⛔ 停止中'
      : phase.kind === 'tool'
        ? `🔧 ${phase.name}`
        : phase.kind === 'thinking'
          ? '🤔 thinking'
          : phase.kind === 'subagent'
            ? `⏳ subagent ×${phase.live}`
            : '⚙️ processing'
  const elapsed = state.roundStartedAt === undefined
    ? 0
    : Math.max(0, (phase.kind === 'ended' ? state.turnEndedAt ?? now : now) - state.roundStartedAt)
  // The header now carries the user's prompt, so the orchestrator role badge
  // moves to the status line — it stays visible without stealing the title.
  const status = `**Round ${roundNumber(state)}** · ${phaseWord} · ${formatDuration(elapsed)}${orchestratorRoleBadge(state)}`

  const activity = activityLines(state, now, displayThink).join('\n')
  const markdown = status

  const footer = buildFooter({
    ...footerFieldsOf(state, now),
    ...(preset === undefined ? {} : { preset }),
  })

  // Layout: status line first, then the round/subagent/todo panels, then the
  // live think/tool activity pinned to the bottom (just above the footer) —
  // the activity moves every beat, so keeping it after the panels keeps the
  // settled history visually stable above it.
  // An archived card states only the range of rounds it carried — never the
  // live phase line (the turn runs on, but on the NEW card).
  const archived = archivedTo !== undefined
  const statusContent = archived ? archivedStatusRange(state) : markdown
  const elements: Array<Record<string, unknown>> = [
    ...(statusContent === undefined ? [] : [{ tag: 'markdown', content: statusContent }]),
    ...roundPanels(state, !archived),
    ...foldedPanels(state),
    ...(archived || activity === '' ? [] : [{ tag: 'markdown', content: activity }]),
  ]
  // `---` + stats is the card's closing markdown element — after all panels,
  // before the optional action button (buttons are their own element type).
  const footerElement = statsFooterElement(footer)
  if (footerElement !== undefined) elements.push(footerElement)
  // Frozen end-of-turn and archived mid-turn cards are read-only — never offer
  // a stale stop/continue gesture; buttons are added only for live cards.
  const live = !frozen && !archived
  if (live && actions?.stop === true) elements.push(roundActionButton('stop'))
  if (live && actions?.continue === true) elements.push(roundActionButton('continue'))

  const card: Schema2Card = {
    schema: '2.0',
    config: { width_mode: 'fill' },
    header: {
      title: { tag: 'plain_text', content: title },
      subtitle: { tag: 'plain_text', content: subtitle },
      template,
    },
    body: { elements },
  }
  return { card, hash: JSON.stringify([template, title, subtitle, markdown, footer, elements]) }
}

/**
 * The independent final-answer card sent at turn/end: header carries the end
 * state, body carries a one-line meta line plus the LAST round's reply
 * verbatim (mojibake repaired, dangling fence closed). An empty last reply
 * (e.g. a pure-tool or aborted round) says so explicitly instead of shipping
 * a blank card.
 */
export function buildFinalCard(state: RunState, context: CardContext): Schema2Card {
  const subtitle = cardSubtitle(context.sessionLabel, context.profileName)
  const meta = [
    `Round ${state.rounds}`,
    endPhrase(state),
    `⏱ ${formatDuration(state.turnStartedAt !== undefined && state.turnEndedAt !== undefined
      ? Math.max(0, state.turnEndedAt - state.turnStartedAt)
      : 0)}`,
    ...(state.model === undefined || state.model === '' ? [] : [`🤖 ${shortModelName(state.model)}`]),
  ].join(' · ')
  const finalText = finalReplyText(state)
  const body = finalText.trim() === ''
    ? `_本轮没有文字回复（终止原因：${state.turnEndReason ?? 'unknown'}）_`
    : closeOpenFence(repairMojibake(finalText))
  // Same color vocabulary as the process card: green=success, red=error,
  // pale yellow=length ceiling, grey=stopped/unknown.
  return {
    schema: '2.0',
    config: { width_mode: 'fill' },
    header: {
      title: { tag: 'plain_text', content: endPhrase(state) },
      subtitle: { tag: 'plain_text', content: subtitle },
      template: endTemplate(state.turnEndReason),
    },
    body: { elements: [{ tag: 'markdown', content: `${meta}\n\n${body}` }] },
  }
}

// ------------------------------------------------------------ quick actions --

/** Marker written into every round-card action button's `value.action`. */
export const ROUND_ACTION = 'dsh_feishu_round'

/** Button name prefix; the operation rides after it (SDK value-strip fallback). */
const ROUND_NAME_PREFIX = 'dsh_feishu_round_'

/** Which quick action a round-card button performs. */
export type RoundActionOp = 'stop' | 'continue'

/** One round-card action button (value carries the op; the name is the fallback). */
function roundActionButton(op: RoundActionOp): Record<string, unknown> {
  return {
    tag: 'button',
    name: `${ROUND_NAME_PREFIX}${op}`,
    // value MUST exist: value-less interactive components are rejected
    // client-side with 200340 and the callback is never delivered.
    value: { action: ROUND_ACTION, op },
    text: { tag: 'plain_text', content: op === 'stop' ? '⛔ 停止' : '▶️ 继续' },
    type: op === 'stop' ? 'danger' : 'primary',
  }
}

/**
 * Recognize OUR round-card action in a `card.action.trigger` payload;
 * undefined for anything else. Value first, then the name-prefix fallback
 * (SDK versions may strip values from submits) — the same ladder every
 * interactive card here uses.
 */
export function parseRoundCardAction(data: unknown): RoundActionOp | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const action = (data as { action?: unknown }).action
  if (action === null || typeof action !== 'object') return undefined
  const buttonValue = (action as { value?: unknown }).value
  if (buttonValue !== null && typeof buttonValue === 'object') {
    const marker = (buttonValue as { action?: unknown }).action
    const op = (buttonValue as { op?: unknown }).op
    if (marker === ROUND_ACTION && (op === 'stop' || op === 'continue')) return op
    // A value carrying a DIFFERENT action means this is not our button —
    // the name fallback below must not fire on foreign submits.
    if (typeof marker === 'string') return undefined
  }
  const name = (action as { name?: unknown }).name
  if (typeof name === 'string' && name.startsWith(ROUND_NAME_PREFIX)) {
    const op = name.slice(ROUND_NAME_PREFIX.length)
    if (op === 'stop' || op === 'continue') return op
  }
  return undefined
}

/**
 * Build a minimal schema 2.0 card carrying one assistant body segment
 * verbatim as a native markdown element — fenced code blocks (with language
 * highlighting) and GFM tables render as-is, so no legacy downgrade
 * conversion runs here. No header — a reply should not repeat the big
 * status-card banner.
 */
export function buildBodyCard(body: string): Schema2Card {
  return {
    schema: '2.0',
    config: { width_mode: 'fill' },
    body: {
      elements: [{ tag: 'markdown', content: repairMojibake(body) }],
    },
  }
}

// ---------------------------------------------------------- background push --

/**
 * The completion push card for a session the phone is not bound to (background
 * mode): header = cause + end state, body = the turn's last visible output
 * line. Deliberately compact — the full round-card pipeline only covers the
 * bound session; this card's job is "something finished over there, here is
 * the one-line gist".
 */
export function buildPushCard(input: {
  readonly cause: string
  readonly reason: string | undefined
  readonly sessionLabel: string
  readonly lastAssistant: string | undefined
  readonly durationMs: number | undefined
}): Schema2Card {
  const icon = turnEndIcon(input.reason)
  const word = input.reason === undefined ? '已结束' : turnEndWord(input.reason)
  const duration = input.durationMs !== undefined ? ` · ${formatDuration(input.durationMs)}` : ''
  const lines = [`**会话 ${input.sessionLabel}** · ${icon} ${word}${duration}`]
  if (input.lastAssistant !== undefined && input.lastAssistant !== '') {
    lines.push(`> ${clipLine(input.lastAssistant, 160)}`)
  }
  lines.push('_(后台会话的完成推送；/resume 进入该会话查看全貌)_')
  return {
    schema: '2.0',
    config: { width_mode: 'fill' },
    header: {
      title: { tag: 'plain_text', content: `${input.cause} · ${icon} ${word}` },
      subtitle: { tag: 'plain_text', content: `dsh · ${input.sessionLabel}` },
      template: input.reason === 'error' ? 'red' : 'blue',
    },
    body: { elements: [{ tag: 'markdown', content: repairMojibake(lines.join('\n\n')) }] },
  }
}

/**
 * Shared `/resume` index contract: rows must arrive contiguous from 1 **in
 * input order** — `pickResumeRow` resolves `/resume N` positionally against
 * the caller's array (`rows[n - 1]`), so a merely-sortable input would render
 * numbers that pick the wrong session without any error. Assert before any
 * normalization; a violation is a caller bug, so fail loudly. Sorting (kept
 * in the builders as defensive normalization) no longer carries this duty.
 */
function assertIndexContract(rows: readonly ResumeRow[]): void {
  rows.forEach((row, i) => {
    if (row.index !== i + 1) {
      throw new Error(`session list index contract broken: rows[${i}].index = ${row.index}, expected ${i + 1}`)
    }
  })
}

/**
 * Build the `/resume` picker as a plain GFM ordered list shipped through the
 * same {@link buildBodyCard} channel as assistant bodies. This is the
 * send-time degradation path: it fires only when the table-card send fails on
 * our side — server rejection, rate-limit retries exhausted, or a transport
 * error. An old client that receives the table but renders it silently blank
 * fails AFTER delivery and is undetectable at send time; that scenario needs
 * `resumeListStyle: 'list'` to force this renderer outright. Numbering MUST
 * agree with `pickResumeRow`'s positional lookup (`rows[n - 1]`), so the same
 * 1-based contiguity contract as {@link buildSessionListCard} is enforced.
 */
export function buildSessionListAsMarkdown(rowsInput: readonly ResumeRow[], now = Date.now()): Schema2Card {
  assertIndexContract(rowsInput)
  const rows = [...rowsInput].sort((a, b) => a.index - b.index)
  if (rows.length === 0) return buildBodyCard('没有可恢复的会话。')
  const lines = rows.map(row => {
    // Same information as the table's `session` cell (preview · dir), with
    // the preview clipped so a phone line survives. The dir sits in the bold
    // head; when the preview is the inspect-failed fallback (`dir · short-id`,
    // same exact-prefix rule as {@link sessionCell}) it would only duplicate
    // what the head already shows, so it stays out.
    const parts = [`${row.index}. ${formatSessionStatus(row.status)} · **${row.dir} · ${formatWhen(row.lastTime ?? row.createdAt, now)}** · ${row.sessionId.slice(0, 8)}`]
    if (row.preview !== '' && !row.preview.startsWith(`${row.dir} ·`)) parts.push(clipLine(row.preview, 32))
    return parts.join(' · ')
  })
  lines.push('回复 /resume N 进入对应会话')
  return buildBodyCard(lines.join('\n'))
}

// ---------------------------------------------------------- /resume picker --

/** Display label for the `/resume` picker's status column (2nd column). */
function formatSessionStatus(status: ResumeRow['status']): string {
  return status === 'running' ? '🟢 运行中' : '⚪ 空闲'
}

/**
 * Session-cell text of a picker row: `preview · dir`, skipping the dir when
 * the inspect-failed fallback preview already embeds it. The fallback is
 * always exactly `${dir} · ${short-id}` (see {@link buildResumeRows}), so an
 * exact prefix match avoids the false positives a substring test would hit
 * (e.g. preview "fix repo bugs" with dir "repo").
 */
function sessionCell(row: ResumeRow): string {
  return row.preview.startsWith(`${row.dir} ·`) ? row.preview : `${row.preview} · ${row.dir}`
}

/** Marker written into the resume picker submit button's `value.action`. */
export const RESUME_SUBMIT_ACTION = 'dsh_feishu_resume'

/** Submit button name prefix; the picker id rides after it. */
const RESUME_SUBMIT_NAME_PREFIX = 'dsh_feishu_resume_submit_'

/** One recognized card.action.trigger payload for our resume picker. */
export interface ParsedResumeAction {
  readonly pickerId: string
  readonly index: number
}

/**
 * Recognize OUR resume submit in a `card.action.trigger` payload; undefined
 * for anything else. Same fallback ladder as the ask card: button `value`
 * first, button `name` when an SDK strips values from form submits.
 */
export function parseResumeAction(data: unknown): ParsedResumeAction | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const action = (data as { action?: unknown }).action
  if (action === null || typeof action !== 'object') return undefined
  const formValue = (action as { form_value?: unknown }).form_value
  const value = formValue !== null && typeof formValue === 'object' && !Array.isArray(formValue)
    ? (formValue ?? {}) as Record<string, unknown>
    : {}
  const rawIndex = (value as { session?: unknown }).session
  const index = typeof rawIndex === 'number'
    ? rawIndex
    : typeof rawIndex === 'string' && /^\d+$/.test(rawIndex) ? Number.parseInt(rawIndex, 10) : Number.NaN
  const buttonValue = (action as { value?: unknown }).value
  if (buttonValue !== null && typeof buttonValue === 'object') {
    const marker = (buttonValue as { action?: unknown }).action
    const pickerId = (buttonValue as { picker_id?: unknown }).picker_id
    if (marker === RESUME_SUBMIT_ACTION && typeof pickerId === 'string' && pickerId !== '' && Number.isInteger(index)) {
      return { pickerId, index }
    }
    // A value carrying a DIFFERENT action means this is not our button —
    // the name fallback below must not fire on foreign submits.
    if (typeof marker === 'string') return undefined
  }
  const name = (action as { name?: unknown }).name
  if (typeof name === 'string' && name.startsWith(RESUME_SUBMIT_NAME_PREFIX)) {
    const pickerId = name.slice(RESUME_SUBMIT_NAME_PREFIX.length)
    if (pickerId !== '' && Number.isInteger(index)) return { pickerId, index }
  }
  return undefined
}

/**
 * Build the `/resume` session-picker card (schema 2.0): a native table element
 * (`tag: 'table'`, card JSON 2.0; Feishu client ≥7.20) with four narrow columns
 * — `#` for the `/resume N` index, `状态` (`🟢 运行中` / `⚪ 空闲`),
 * `会话` (`preview · dir`), `时间` — so active sessions stand out and stay
 * readable on a phone. The `时间` column shows each row's last-update time:
 * in mtime mode it IS the sort key (jsonl log mtime); in fallback mode (no
 * mtime map / map miss) it is an event-tail approximation and may diverge from
 * the row's actual sort key (`createdAt`). Rows arrive already truncated by
 * {@link buildResumeRows}; an empty list degrades to a plain markdown notice
 * instead of rendering an empty table.
 */
export function buildSessionListCard(rowsInput: readonly ResumeRow[], now = Date.now()): Schema2Card {
  return buildResumePickerCard(rowsInput, 'legacy', now)
}

/** Terminal card for the interactive resume picker: the chosen session (green). */
export function buildResumePickedCard(row: ResumeRow): Schema2Card {
  return {
    schema: '2.0',
    config: { width_mode: 'fill' },
    header: {
      title: { tag: 'plain_text', content: '🚪 已进入会话' },
      subtitle: { tag: 'plain_text', content: `dsh · ${row.dir}` },
      template: 'green',
    },
    body: {
      elements: [{
        tag: 'markdown',
        content: `**#${row.index}** ${row.preview === '' ? row.sessionId.slice(0, 8) : row.preview}`,
      }],
    },
  }
}

/**
 * The `/resume` picker card (schema 2.0): the session table for browsing,
 * then a form — select one session and 🚪 submit (interactive path, needs
 * the console's card.action.trigger subscription), with the `/resume N`
 * text path spelled out right above it as the always-works fallback. Both
 * paths read the same pending picker.
 */
export function buildResumePickerCard(
  rowsInput: readonly ResumeRow[],
  pickerId: string,
  now = Date.now(),
): Schema2Card {
  // The rendered `#` column must agree with `pickResumeRow`'s positional
  // `/resume N` lookup (`rows[n - 1]`). Assert the 1-based contiguity contract
  // on the INPUT order (see {@link assertIndexContract}) — a violation is a
  // caller bug that would render a misleading picker, so fail loudly rather
  // than display numbers that pick another row. The defensive sort below only
  // normalizes; it no longer carries the contract.
  assertIndexContract(rowsInput)
  const rows = [...rowsInput].sort((a, b) => a.index - b.index)
  const elements: Array<Record<string, unknown>> = []
  if (rows.length === 0) {
    elements.push({ tag: 'markdown', content: '没有可恢复的会话。' })
    return { schema: '2.0', config: { width_mode: 'fill' }, body: { elements } }
  }
  // `page_size` is clamped to the official [1, 10] range; buildResumeRows
  // already caps the list at RESUME_ROW_LIMIT (=10), so this never hides a
  // row the operator could still pick.
  elements.push({
    tag: 'table',
    page_size: Math.min(rows.length, 10),
    row_height: 'low',
    columns: [
      { name: 'index', display_name: '#', data_type: 'number' },
      { name: 'status', display_name: '状态', data_type: 'text' },
      { name: 'session', display_name: '会话', data_type: 'text' },
      { name: 'time', display_name: '时间', data_type: 'text' },
    ],
    rows: rows.map(row => ({
      index: row.index,
      status: formatSessionStatus(row.status),
      session: sessionCell(row),
      time: formatWhen(row.lastTime ?? row.createdAt, now),
    })),
  })
  elements.push({
    tag: 'markdown',
    content: '回复 **/resume N** 进入对应会话；或在下方选择后点 **🚪 进入**。',
  })
  elements.push({
    tag: 'form',
    name: 'dsh_feishu_resume_form',
    elements: [
      {
        tag: 'select_static',
        name: 'session',
        placeholder: { tag: 'plain_text', content: '选择要进入的会话…' },
        options: rows.map(row => ({
          text: {
            tag: 'plain_text',
            content: clipLine(`#${row.index} · ${row.status === 'running' ? '🟢 ' : ''}${sessionCell(row)} · ${formatWhen(row.lastTime ?? row.createdAt, now)}`, 48),
          },
          value: String(row.index),
        })),
      },
      {
        tag: 'button',
        name: `${RESUME_SUBMIT_NAME_PREFIX}${pickerId}`,
        // value MUST exist: value-less interactive components are rejected
        // client-side with 200340 and the callback is never delivered.
        value: { action: RESUME_SUBMIT_ACTION, picker_id: pickerId },
        text: { tag: 'plain_text', content: '🚪 进入' },
        type: 'primary',
        form_action_type: 'submit',
      },
    ],
  })
  return { schema: '2.0', config: { width_mode: 'fill' }, body: { elements } }
}
