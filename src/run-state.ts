/**
 * Run-state fold: the pure event→state machine behind the Feishu status
 * card. Mirrors dsh-tui-pi's activity phase machine in spirit (fixed live
 * panels, O(1) per event) but renders nothing — the card builder projects
 * this state, the publisher pushes it on a 30s beat.
 *
 * Four entry points:
 * - {@link foldBoundEvent}: firehose events of the BOUND session (turns,
 *   tools, todo, retries, workflow agent-start/end markers).
 * - {@link foldChildEvent}: firehose events of a discovered subagent child
 *   session (header-discovered by the bot; keeps per-child rounds + tail).
 * - {@link foldBoundStreamChunk} / {@link foldChildStreamChunk}: live
 *   streaming chunks of the bound session / its children, delivered as
 *   `agent/assistant-stream` frames (dsh 0.1.5-rc.1 moved the deltas off the
 *   firehose; settlements still arrive on `session/event`).
 *
 * All payload reads go through `unknown` shapes and never throw — a malformed
 * event degrades to a no-op, never a crashed bridge.
 */

import type { OrchestratorRoleRecordData, SessionEvent } from './dsh-events.ts'
import { ORCHESTRATOR_ROLE_RECORD } from './dsh-events.ts'
import { clipLine, foldLine, lastNonBlankLine, textOfContent, truncateBody } from './text.ts'

/** Cap on remembered settled-tool rows (the card shows the last few). */
export const TOOL_HISTORY_CAP = 8

/**
 * Display denominator for the Review badge — dsh-orchestrator's configured
 * maxReviewRounds is not carried in the role record (the phone does not read
 * the orchestrator's config), so the review badge renders N against the
 * default cap of 10 (the plugin's documented default, hard cap 20).
 */
export const ORCHESTRATOR_MAX_REVIEW_ROUNDS = 10

/** One observed dsh-orchestrator role state (live while the loop runs). */
export interface OrchestratorState {
  /** 'planner' | 'executor' — never null here; a null record CLEARS this field. */
  role: 'planner' | 'executor'
  /** The transition reason (activate / handoff / review / done / ...). */
  reason: string
  /** Full plan markdown the executor carries; undefined while none. */
  plan: string | undefined
  /** Handoff round of the current plan. */
  reviewRound: number
}

/** Cap on the raw reasoning buffer (tail extraction only). */
const REASONING_CAP = 8192

/** Cap on the in-flight text buffer (streaming tail display only). */
const TEXT_CAP = 8192

/** How much of a tool call's raw arguments the round card surfaces. */
export type ToolDetail = 'off' | 'brief' | 'full'

/** Clips for the tool-detail digests (`tool/call`'s raw `arguments` JSON). */
const ARGS_BRIEF_CLIP = 80
const ARGS_FULL_CLIP = 600

/** One settled tool for the status line (`✔ bash 1.2s`). */
export interface ToolSettledRow {
  readonly name: string
  readonly ok: boolean
  readonly durationMs: number
  /**
   * Arguments digest per the config's `toolDetail` mode — a whitespace-folded
   * clipped line (`brief`) or the multi-line raw JSON, clipped (`full`).
   * Undefined under `off` (the historical byte-for-byte rows).
   */
  readonly detail?: string
}

/** One tracked subagent child (compact row on the status card). */
export interface SubagentRow {
  readonly childId: string
  /** Display label (`workhorse`, `subagent ab12cd34`, …). */
  label: string
  /** Assistant-message count — the child's LLM round-trips. */
  rounds: number
  /** Last visible output line (own content only, never a tool name). */
  tail: string | undefined
  /** Last invoked tool name, when any. */
  lastTool: string | undefined
  /** Settled marker; undefined while the child works. */
  outcome: 'completed' | 'failed' | 'cancelled' | undefined
}

/** Whole mutable run state of the bound session. */
export interface RunState {
  /** A turn is in flight on the bound session. */
  running: boolean
  turnStartedAt: number | undefined
  turnEndedAt: number | undefined
  turnEndReason: string | undefined
  /**
   * A stop is in flight: `agent/turn-stopping` fired (the loop is at its
   * stop boundary / aborting), but the turn/end settlement has not landed
   * yet. The card shows "⛔ 停止中" immediately instead of leaving the phone
   * waiting on the old phase. Cleared on the next turn/start.
   */
  stopping: boolean
  /** Last request failure summary (agent/request-error), shown in the card. */
  lastError: string | undefined
  /**
   * assistant/message count for the bound SESSION — a pure counter like think
   * and tool counts, continuous across turns and card rotations. Only a run
   * view reset (`/new`, `/resume` to another session) brings it back to 1.
   */
  rounds: number
  /** LLM replies carried by the CURRENT card (rotation cap; see CARD_MAX_REPLIES). */
  cardRounds: number
  /** Epoch ms when the CURRENT round started (turn start or the previous round's message). */
  roundStartedAt: number | undefined
  /** Duration of the round that just settled — the settled card's header reads it. */
  lastRoundDurationMs: number | undefined
  /**
   * First-token latency of the round that just settled (ms, from the round's
   * start to the stream's first non-empty text/reasoning token), rebuilt from
   * the embedded AssistantStreamRecord. undefined when the stream carried no
   * token or the round start is unknown.
   */
  lastRoundFirstTokenMs: number | undefined
  /** Output tokens of the round that just settled (usage.outputTokens). */
  lastRoundOutputTokens: number | undefined
  /** Text blocks of the round that just settled — its verbatim body card. */
  lastRoundText: string
  /**
   * Latest user prompt of the current turn (from `user/message` with a
   * `user`/`steering` source) — the accumulating card's header line. A new
   * message overwrites the previous one (mid-turn steer included); non-human
   * sources (`goal`, `tool`, `plugin`, …) never reach it.
   */
  userPrompt: string | undefined
  /**
   * Every LLM reply of the CURRENT card, in settlement order. Only rounds
   * that landed non-empty assistant text occupy a panel — a pure-tool round
   * only advances the `rounds` counter. `round` is the SESSION-level counter
   * at settlement (continuous across turns and cards); `time` is the local
   * epoch ms the reply landed, rendered as `HH:MM` at the panel's left edge.
   */
  roundReplies: readonly {
    readonly round: number
    readonly time: number
    readonly text: string
    readonly durationMs: number
    readonly tools: readonly { readonly name: string; readonly ok: boolean; readonly durationMs: number }[]
  }[]
  /** Epoch ms of the latest reasoning delta (the thinking phase marker). */
  thinkingSince: number | undefined
  /** Raw reasoning buffer (capped) — tail source when think display is on. */
  reasoningBuffer: string
  /** In-flight text deltas of the round's growing message (capped) — streaming tail. */
  textBuffer: string
  /** Pending tool (between tool/call and tool/result). */
  currentTool: { name: string; startedAt: number; args?: string } | undefined
  toolsDone: number
  toolsFailed: number
  toolHistory: ToolSettledRow[]
  /**
   * How much of each tool call's raw arguments the card surfaces (the
   * config's `toolDetail`, fixed at bot construction — static config, never
   * mutated at runtime). `off` keeps the digest unset everywhere.
   */
  toolDetail: ToolDetail
  /** Latest todo/write snapshot; cleared on turn/start (TUI semantics). */
  todo: readonly { content: string; status: string }[] | undefined
  /**
   * Latest dsh-orchestrator role state, folded from the loop's
   * `plugin:dsh-orchestrator/role` records (whole-value replace — the last
   * record wins; role:null or an off/done record clears it). undefined when
   * the session never ran the loop. The card renders the role badge and the
   * executor's plan todos from it.
   */
  orchestrator: OrchestratorState | undefined
  /** Tracked subagent children keyed by child session id. */
  subagents: Map<string, SubagentRow>
  /** `${runId}:${seq}` → childId pairing for tool-workflow/agent-end. */
  runSeqToChild: Map<string, string>
  /** Latest llm/retry counters of the current turn. */
  retries: number
  maxRetries: number | undefined
  /** Last visible line of the latest assistant message (status snapshot). */
  lastAssistantLine: string | undefined
  /** Provider route of the latest `request/header` (undefined until seen). */
  provider: string | undefined
  /** Model id of the latest `request/header` (undefined until seen). */
  model: string | undefined
  /** Reasoning effort of the latest `request/header` (undefined = unknown/off). */
  reasoningEffort: string | undefined
  /** Context window in tokens from the latest `request/context`, when advertised. */
  contextWindow: number | undefined
  /** Billed context tokens (input+cache+output) of the latest usage snapshot. */
  lastUsageTokens: number | undefined
  /**
   * Characters streamed (text/reasoning deltas) since the latest usage
   * snapshot — a rough growth estimate, not a billed number.
   */
  pendingChars: number
  /**
   * Cache-hit accounting, SESSION-cumulative (operator's chosen scope):
   * hit rate = ΣcacheRead / (Σinput + ΣcacheRead + ΣcacheWrite) — output
   * tokens never enter the denominator (cache hit is an input-side metric);
   * cacheWrite counts as this request's miss (the premise of future hits).
   * Route changes do NOT reset the totals — the rate describes the whole
   * session's input traffic.
   */
  cacheInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Session hit rate in percent (Σread / ΣbilledInput), undefined before any usage. */
  cacheHitRate: number | undefined
}

/** Fresh state (no turn observed). */
export function initialRunState(toolDetail: ToolDetail = 'off'): RunState {
  return {
    running: false,
    turnStartedAt: undefined,
    turnEndedAt: undefined,
    turnEndReason: undefined,
    stopping: false,
    lastError: undefined,
    rounds: 0,
    cardRounds: 0,
    roundStartedAt: undefined,
    lastRoundDurationMs: undefined,
    lastRoundFirstTokenMs: undefined,
    lastRoundOutputTokens: undefined,
    lastRoundText: '',
    userPrompt: undefined,
    roundReplies: [],
    thinkingSince: undefined,
    reasoningBuffer: '',
    textBuffer: '',
    currentTool: undefined,
    toolsDone: 0,
    toolsFailed: 0,
    toolHistory: [],
    toolDetail,
    todo: undefined,
    orchestrator: undefined,
    subagents: new Map(),
    runSeqToChild: new Map(),
    retries: 0,
    maxRetries: undefined,
    lastAssistantLine: undefined,
    provider: undefined,
    model: undefined,
    reasoningEffort: undefined,
    contextWindow: undefined,
    lastUsageTokens: undefined,
    pendingChars: 0,
    cacheInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheHitRate: undefined,
  }
}

/**
 * Per-turn reset. The route/window fields (provider, model, reasoningEffort,
 * contextWindow) AND the `rounds` counter are turn-INDEPENDENT — `rounds` is a
 * session-level count (like tool calls), so a follow-up input starts the next
 * turn at the SAME round number, never back at 1. Only a run view reset
 * (`/new`, `/resume` to another session) zeroes it. Everything else here is
 * genuinely per-turn and clears on turn/start.
 */
function beginTurn(state: RunState, time: number): void {
  state.running = true
  state.turnStartedAt = time
  state.turnEndedAt = undefined
  state.turnEndReason = undefined
  state.stopping = false
  state.lastError = undefined
  state.cardRounds = 0
  state.roundStartedAt = time
  state.lastRoundDurationMs = undefined
  state.lastRoundText = ''
  state.userPrompt = undefined
  state.roundReplies = []
  // The accumulating card keeps every settled reply and the turn's latest
  // prompt across round boundaries — only the per-round live fields reset.
  state.thinkingSince = undefined
  state.reasoningBuffer = ''
  state.textBuffer = ''
  state.currentTool = undefined
  state.toolsDone = 0
  state.toolsFailed = 0
  state.toolHistory = []
  state.todo = undefined
  state.subagents.clear()
  state.runSeqToChild.clear()
  state.retries = 0
  state.maxRetries = undefined
  state.lastAssistantLine = undefined
  // The billed-context baseline SURVIVES turn boundaries — context only
  // grows between turns, and the backfilled baseline of a mid-run bind must
  // not be wiped by the next turn/start (TUI semantics: occupancy is
  // session-level, never turn-level).
  state.pendingChars = 0
}

function endTurn(state: RunState, time: number, reason: string): void {
  state.running = false
  state.turnEndedAt = time
  state.turnEndReason = reason
  state.stopping = false
  state.thinkingSince = undefined
  state.currentTool = undefined
}

/**
 * Per-round reset (the bot calls it right after a round's card settled):
 * the next round's card starts with a fresh activity story — this round's
 * tools, reasoning tail and message line belong to the settled card only.
 * Turn-level state (todo, subagents, cache accounting, rounds) survives.
 */
/**
 * The turn's final reply text for the turn/end final card: the live
 * `lastRoundText` when the last message has not settled yet, otherwise the
 * last non-empty settled reply. `settleRound`'s `beginRound` clears
 * `lastRoundText` after every assistant/message, so reading it alone at
 * turn/end ships an empty final card — `roundReplies` survives the clear.
 */
export function finalReplyText(state: RunState): string {
  if (state.lastRoundText.trim() !== '') return state.lastRoundText
  // Only text-bearing rounds occupy roundReplies now — the last entry IS the
  // last LLM reply. findLast stays defensive for hand-built test states.
  return state.roundReplies.findLast(rep => rep.text.trim() !== '')?.text ?? ''
}

/** Cap on LLM replies one card carries before it rotates. Pure-tool rounds
 * advance `rounds` but do NOT count here — a turn with a hundred tool rounds
 * and two replies still leaves room for eight more replies on this card. */
export const CARD_MAX_REPLIES = 10

/** Start a fresh accumulating card: the new card shows only the replies
 * settled from here on. Round numbers stay SESSION-level (continuous across
 * turns and cards); only the per-card history and reply count reset. */
export function beginCard(state: RunState): void {
  state.cardRounds = 0
  state.roundReplies = []
}

export function beginRound(state: RunState): void {
  state.currentTool = undefined
  state.thinkingSince = undefined
  state.reasoningBuffer = ''
  state.textBuffer = ''
  state.toolHistory = []
  state.lastAssistantLine = undefined
  state.lastRoundText = ''
  state.lastRoundDurationMs = undefined
  state.lastRoundFirstTokenMs = undefined
  state.lastRoundOutputTokens = undefined
}

/**
 * Fold an `agent/turn-stopping` notification: the loop reached its stop
 * boundary (a cancel/stop is being honored) but the turn/end settlement has
 * not landed. Marking the card "stopping" now keeps the phone from waiting
 * on the pre-stop phase. The field survives into the end-state card (the
 * turn/end reason takes over the header there); the next turn/start resets it.
 */
export function foldTurnStopping(state: RunState): RunState {
  if (!state.running) return state
  state.stopping = true
  return state
}

/**
 * Fold an `agent/request-error` notification: a model request failed and a
 * retry is (probably) scheduled. Record a one-line summary for the card's
 * activity section so the failure is visible immediately rather than only at
 * settlement. Cleared by the next turn/start or a landing assistant/message.
 */
export function foldRequestError(state: RunState, message: string | undefined): RunState {
  state.lastError = message === undefined || message === '' ? undefined : message
  return state
}

/** Null-safe record read: any non-object (null included) reads as empty. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rec<T = any>(data: unknown): T {
  return (data !== null && typeof data === 'object' ? data : {}) as T
}

/** Read `{chunk:{type,text}}` off a chunk event's data; undefined for other shapes. */
function chunkOf(data: unknown): { type?: string; text?: string } | undefined {
  return rec<{ chunk?: { type?: string; text?: string } }>(data).chunk
}

/** Whether one tool/result reports failure (event-error or isError block). */
export function toolResultFailed(data: unknown): boolean {
  if (rec<{ error?: unknown }>(data).error !== undefined) return true
  const block = rec<{ message?: { content?: unknown[] } }>(data).message?.content?.[0]
  return rec<{ isError?: boolean }>(block).isError === true
}

/** Extract the text blocks of an assistant/message event into one string. */
function assistantTextOf(data: unknown): string {
  const content = rec(data).message?.content
  return textOfContent(content)
}

/** Normalized usage components of an assistant/message snapshot. */
interface UsageComponents {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/**
 * Billed usage of an assistant/message usage snapshot, or undefined when the
 * event carries no usage (adapter reported none). Cache components default to
 * zero — gateways that do not report caching (e.g. zhipu GLM) simply never
 * grow them, and the CH footer field stays absent.
 */
function usageComponentsOf(data: unknown): UsageComponents | undefined {
  const usage = rec<{ usage?: { inputTokens?: unknown; outputTokens?: unknown; cacheReadTokens?: unknown; cacheWriteTokens?: unknown } }>(data).usage
  if (usage === undefined) return undefined
  const input = typeof usage.inputTokens === 'number' ? usage.inputTokens : undefined
  const output = typeof usage.outputTokens === 'number' ? usage.outputTokens : undefined
  if (input === undefined || output === undefined) return undefined
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: typeof usage.cacheReadTokens === 'number' ? usage.cacheReadTokens : 0,
    cacheWriteTokens: typeof usage.cacheWriteTokens === 'number' ? usage.cacheWriteTokens : 0,
  }
}

/** Route scalars off a `request/header` event (`data.header.config`). */
function headerConfigOf(data: unknown): { provider?: string; model?: string; reasoningEffort?: string } | undefined {  const config = rec<{ header?: { config?: Record<string, unknown> } }>(data).header?.config
  if (config === undefined) return undefined
  const out: { provider?: string; model?: string; reasoningEffort?: string } = {}
  if (typeof config.provider === 'string') out.provider = config.provider
  if (typeof config.model === 'string') out.model = config.model
  if (typeof config.reasoningEffort === 'string') out.reasoningEffort = config.reasoningEffort
  return out
}

/** One compact delta run or raw chunk embedded in an assistant/message stream. */
interface StreamRecordLike {
  readonly type?: string
  readonly time0?: unknown
  readonly dt?: unknown
  readonly texts?: unknown
  readonly args?: unknown
  readonly name?: unknown
  readonly time?: unknown
  readonly chunk?: unknown
}

/** Whether one fragment counts as a token-bearing delta (non-empty). */
function isTokenFragment(fragment: unknown): boolean {
  return typeof fragment === 'string' && fragment !== ''
}

/**
 * Rebuild the stream's FIRST token time from compact AssistantStreamRecord
 * members — the same semantics as @deepseek-ai/dsh-llm's
 * `assistantStreamFirstTokenTime` (a name-bearing tool-call run starts at its
 * first member, otherwise the first non-empty fragment; member i of a packed
 * run sits at `time0 + Σ(dt[0..i-1])`; a raw chunk qualifies when it is a
 * token delta). Kept as a local structural read so this fold module stays
 * host-runtime-free and independently testable. Returns undefined when the
 * stream carries no token.
 */
function firstTokenTimeOf(stream: unknown): number | undefined {
  if (!Array.isArray(stream)) return undefined
  for (const record of stream as StreamRecordLike[]) {
    if (record === null || typeof record !== 'object') continue
    if (record.type === 'chunk') {
      const chunk = rec<{ type?: unknown; text?: unknown }>(record.chunk)
      if (
        typeof record.time === 'number'
        && (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')
        && isTokenFragment(chunk.text)
      ) {
        return record.time
      }
      continue
    }
    if (record.type !== 'text-chunks' && record.type !== 'reasoning-chunks' && record.type !== 'tool-call-chunks') continue
    const members = record.type === 'tool-call-chunks'
      ? (Array.isArray(record.args) ? record.args : undefined)
      : (Array.isArray(record.texts) ? record.texts : undefined)
    if (members === undefined || typeof record.time0 !== 'number' || !Array.isArray(record.dt)) continue
    // A name-bearing tool-call run starts at its first member.
    if (record.type === 'tool-call-chunks' && typeof record.name === 'string' && record.name !== '') {
      return record.time0
    }
    let time = record.time0
    for (let index = 0; index < members.length; index += 1) {
      if (index > 0) time += (record.dt[index - 1] as number) ?? 0
      if (isTokenFragment(members[index])) return time
    }
  }
  return undefined
}

/** Output tokens of an assistant/message usage snapshot, when reported. */
function outputTokensOf(data: unknown): number | undefined {
  return usageComponentsOf(data)?.outputTokens
}

/**
 * Structural read of one `plugin:dsh-orchestrator/role` payload. The record
 * is the ORCHESTRATOR's own state write (whole-value replace, last wins) —
 * a malformed payload (never expected; the writer schema-validates) degrades
 * to undefined and the fold is a no-op, never a throw. `role` must be
 * 'planner' | 'executor' | null to count as a real record; anything else is
 * treated as junk so a format drift cannot wedge the card in a half state.
 */
function orchestratorRecordOf(data: unknown): OrchestratorRoleRecordData | undefined {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return undefined
  const record = data as OrchestratorRoleRecordData
  if (record.role !== 'planner' && record.role !== 'executor' && record.role !== null) return undefined
  return record
}

/**
 * Fold one `plugin:dsh-orchestrator/role` record into the orchestrator view:
 * role:null (or off/done/model-changed on null) clears the state; a real
 * role replaces the whole value — plan, reason and round all come from THIS
 * record, so a stale plan can never leak into a new activation. A malformed
 * payload (the structural read degrades it to undefined) is a strict NO-OP —
 * format drift must never clear a live orchestrator view.
 */
function foldOrchestratorRecord(state: RunState, data: unknown): void {
  const record = orchestratorRecordOf(data)
  // Malformed payload — keep whatever state is already folded (no-op).
  if (record === undefined) return
  // The decoder only passes a real role (planner/executor/null), but the
  // structural type keeps `role?` optional — guard both absent shapes here.
  if (record.role === null || record.role === undefined) {
    state.orchestrator = undefined
    return
  }
  const role = record.role
  if (record.reason === 'off' || record.reason === 'done' || record.reason === 'model-changed') {
    state.orchestrator = undefined
    return
  }
  state.orchestrator = {
    role,
    reason: typeof record.reason === 'string' ? record.reason : '',
    plan: typeof record.plan === 'string' && record.plan !== '' ? record.plan : undefined,
    reviewRound: typeof record.reviewRound === 'number' && Number.isFinite(record.reviewRound)
      ? Math.max(0, Math.trunc(record.reviewRound))
      : 0,
  }
}

/**
 * Executor plan todos derived from the orchestrator's plan markdown — the
 * same shape `todo/write` folds into `state.todo`, parsed from the `## Steps`
 * (or `## 执行步骤`) numbered list exactly like dsh-orchestrator's own
 * projection (`planTodosOf`): fence-aware, other headings close the section,
 * items renumber in document order (planners write `0.` or gapped lists).
 * Empty when the plan carries no parseable steps.
 */
export function planTodosOf(plan: string | undefined | null): readonly { content: string; status: string }[] {
  if (plan === undefined || plan === null || plan === '') return []
  const out: { content: string; status: string }[] = []
  let inSteps = false
  let fenced = false
  for (const line of plan.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue }
    if (fenced) continue
    if (/^#{2,3}\s+(?:steps\b|.*步骤)/i.test(line)) { inSteps = true; continue }
    // Any real heading closes the section — including a level-1 `# 附录`
    // trailing the plan (planners do append notes at H1); only #### and
    // deeper stay inside as list-adjacent markup noise.
    if (inSteps && /^#{1,3}\s/.test(line)) { inSteps = false; continue }
    if (!inSteps) continue
    const match = /^(\d+)[.)]\s+(.+)$/.exec(line)
    if (match) out.push({ content: match[2]!.trim(), status: 'pending' })
  }
  return out
}

/**
 * The todo list the card renders: the orchestrator's executor plan todos
 * take PRIORITY (the loop's plan IS the work breakdown while it runs); a
 * plain todo/write snapshot renders only when no plan todos exist. Executor
 * progress rides the live todo/write events — once a non-empty snapshot
 * exists it IS the rendered list (the orchestrator projection overlays plan
 * progress by position the same way, and a restructured list simply counts
 * differently); an absent/empty snapshot falls back to the plan list.
 */
export function cardTodos(state: RunState): readonly { content: string; status: string }[] | undefined {
  const orch = state.orchestrator
  if (orch !== undefined && orch.role === 'executor') {
    const planned = planTodosOf(orch.plan)
    if (planned.length > 0) {
      // The live todo/write snapshot wins whenever it is non-empty: a
      // same-count snapshot IS the executor ticking the plan list (the
      // orchestrator projection overlays by position the same way), and a
      // different count means the executor restructured the list — either
      // way the executor's live view is authoritative. Only an absent or
      // empty snapshot (nothing written yet, or cleared on turn/start)
      // falls back to the full-pending plan list.
      if (state.todo !== undefined && state.todo.length > 0) return state.todo
      return planned
    }
  }
  return state.todo
}

/**
 * Fold one event of the BOUND session into the state. Mutates `state` in
 * place for O(1) cost; returns it for chaining.
 */
export function foldBoundEvent(state: RunState, event: SessionEvent): RunState {
  // Plugin records ride the firehose outside the SessionEventMap switch —
  // the orchestrator role record (and its phase-seal sibling, which needs no
  // fold here) is matched by TYPE string before the core cases, exactly the
  // same structural-read discipline the other foreign events follow. The
  // type system cannot see `plugin:*` members (deliberately: they are not
  // SessionEventMap keys), hence the string cast.
  if (String(event.type) === ORCHESTRATOR_ROLE_RECORD) {
    foldOrchestratorRecord(state, (event as { data?: unknown }).data)
    return state
  }
  switch (event.type) {
    case 'turn/start':
      beginTurn(state, event.time)
      break
    case 'turn/end': {
      const reason = rec(event.data).reason?.kind
      endTurn(state, event.time, reason ?? 'unknown')
      break
    }
    case 'user/message': {
      // Only genuine human input drives the card header. Non-human sources
      // (`goal`, `tool`, `plugin`, `user-question-reply`, …) are background
      // traffic and must never replace the operator's latest prompt.
      const data = rec(event.data)
      const kind = rec<{ kind?: unknown }>(data.source).kind
      if (kind === 'user' || kind === 'steering') {
        const text = textOfContent(data.content)
        if (text !== '') state.userPrompt = text
      }
      break
    }
    case 'assistant/message': {
      const text = assistantTextOf(event.data)
      if (text !== '') state.lastAssistantLine = lastNonBlankLine(text)
      // A landed message proves the request round-tripped — clear any
      // intermediate request-error marker (dsh emits no retry-cleared event).
      state.lastError = undefined
      // One message = one settled round: capture its duration and verbatim
      // text for the settled card + body, then the next round starts now.
      state.lastRoundText = text
      state.textBuffer = '' // the streamed text just landed in full
      state.lastRoundDurationMs = state.roundStartedAt === undefined
        ? 0
        : Math.max(0, event.time - state.roundStartedAt)
      // First-token latency + output tokens come from the embedded stream:
      // the TTFT is the stream's first token time minus the round's start
      // (the round start being the previous message's time or turn start).
      state.lastRoundFirstTokenMs = state.roundStartedAt === undefined
        ? undefined
        : (() => {
            const firstToken = firstTokenTimeOf(event.data.stream)
            return firstToken === undefined ? undefined : Math.max(0, firstToken - state.roundStartedAt!)
          })()
      state.lastRoundOutputTokens = outputTokensOf(event.data)
      state.roundStartedAt = event.time
      state.rounds += 1
      // Only a round that actually produced an LLM REPLY earns a panel.
      // Tool-only rounds still advanced `rounds` above (so the counter keeps
      // climbing) but leave no gap in the panels. `time` is the settlement
      // wall clock, rendered as `HH:MM` at the panel title's left edge.
      if (text !== '') {
        state.roundReplies = [...state.roundReplies, {
          round: state.rounds,
          time: event.time,
          text,
          durationMs: state.lastRoundDurationMs,
          tools: state.toolHistory.map(tool => ({
            name: tool.name, ok: tool.ok, durationMs: tool.durationMs,
          })),
        }]
      }
      // A landed message proves the request round-tripped — clear retry and
      // thinking markers (dsh emits no retry-cleared event).
      state.retries = 0
      state.maxRetries = undefined
      state.thinkingSince = undefined
      // Usage snapshot finalizes the billed context; the streamed estimate
      // restarts from what follows this message. The same components feed the
      // route-segment cache-hit accounting (output stays out of it).
      const usage = usageComponentsOf(event.data)
      if (usage !== undefined) {
        state.lastUsageTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens
        state.cacheInputTokens += usage.inputTokens
        state.cacheReadTokens += usage.cacheReadTokens
        state.cacheWriteTokens += usage.cacheWriteTokens
        const billedInput = state.cacheInputTokens + state.cacheReadTokens + state.cacheWriteTokens
        state.cacheHitRate = billedInput > 0 ? (state.cacheReadTokens / billedInput) * 100 : undefined
      }
      state.pendingChars = 0
      break
    }
    case 'request/header': {
      const config = headerConfigOf(event.data)
      if (config === undefined) break
      if (config.provider !== undefined) state.provider = config.provider
      if (config.model !== undefined) state.model = config.model
      // undefined means the field is ABSENT from the header — keep the last
      // known value; an explicit off is not representable here.
      if (config.reasoningEffort !== undefined) state.reasoningEffort = config.reasoningEffort
      // No cache-accumulator reset on a route change: the CH rate is
      // session-cumulative by design (Σread / Σbilled-input over the whole
      // session's input traffic, whatever routes carried it).
      break
    }
    case 'request/context': {
      const window = rec<{ contextWindow?: unknown }>(event.data).contextWindow
      if (typeof window === 'number' && Number.isFinite(window) && window > 0) {
        state.contextWindow = window
      }
      break
    }
    case 'tool/call': {
      const data = rec(event.data)
      const name = data.name
      if (name !== undefined && name !== '') {
        // Digest the raw arguments JSON per the toolDetail mode. `off` keeps
        // the digest unset — the historical byte-for-byte rows. `brief` folds
        // the JSON to one clipped line; `full` keeps the multi-line shape at
        // a larger clip. The `arguments` field is the model's verbatim JSON
        // string (dsh-session's tool/call contract).
        const raw = typeof data.arguments === 'string' ? data.arguments : ''
        const digest = state.toolDetail === 'brief'
          ? clipLine(foldLine(raw), ARGS_BRIEF_CLIP)
          : state.toolDetail === 'full'
            ? truncateBody(raw, ARGS_FULL_CLIP)
            : undefined
        state.currentTool = { name, startedAt: event.time, args: digest === '' ? undefined : digest }
        state.thinkingSince = undefined
      }
      break
    }
    case 'tool/result': {
      const pending = state.currentTool
      if (pending !== undefined) {
        const ok = !toolResultFailed(event.data)
        const row: ToolSettledRow = pending.args !== undefined
          ? { name: pending.name, ok, durationMs: Math.max(0, event.time - pending.startedAt), detail: pending.args }
          : { name: pending.name, ok, durationMs: Math.max(0, event.time - pending.startedAt) }
        if (ok) state.toolsDone += 1
        else state.toolsFailed += 1
        state.toolHistory.push(row)
        if (state.toolHistory.length > TOOL_HISTORY_CAP) state.toolHistory.shift()
        state.currentTool = undefined
      }
      break
    }
    case 'todo/write': {
      const todos = rec(event.data).todos
      if (Array.isArray(todos)) {
        state.todo = todos.map(item => ({
          content: String((item as { content?: unknown }).content ?? ''),
          status: String((item as { status?: unknown }).status ?? 'pending'),
        }))
      }
      break
    }
    case 'llm/retry': {
      const retry = rec(event.data).retry
      if (typeof retry === 'number') state.retries = retry
      const maxRetries = rec(event.data).maxRetries
      state.maxRetries = typeof maxRetries === 'number' ? maxRetries : undefined
      break
    }
    case 'tool-workflow/agent-start': {
      const data = rec(event.data)
      const childId = data.childId
      // Only a real string label is kept; anything else falls back to the
      // hash-derived placeholder (a numeric label must not leak in).
      const label = typeof data.label === 'string' && data.label !== '' ? data.label : undefined
      if (childId !== undefined && !state.subagents.has(childId)) {
        state.subagents.set(childId, {
          childId,
          label: label ?? `subagent ${childId.slice(0, 8)}`,
          rounds: 0,
          tail: undefined,
          lastTool: undefined,
          outcome: undefined,
        })
      }
      if (childId !== undefined) {
        const runId = rec(event.data).runId
        const seq = rec(event.data).seq
        if (typeof runId === 'string' && typeof seq === 'number') {
          state.runSeqToChild.set(`${runId}:${seq}`, childId)
        }
        // The spawn label is authoritative — it must also reach a row that a
        // child event already created lazily (cross-session delivery order is
        // not guaranteed, so the child's first events can beat the parent's
        // agent-start append).
        if (label !== undefined) {
          const row = state.subagents.get(childId)
          if (row !== undefined) row.label = label
        }
      }
      break
    }
    case 'tool-workflow/agent-end': {
      const outcome = rec(event.data).outcome
      if (outcome === undefined) break
      // Pair by runId:seq — never settle other running children (the TUI's
      // runSeqToChild pairing, one map instead of a global sweep).
      const runId = rec(event.data).runId
      const seq = rec(event.data).seq
      const childId = typeof runId === 'string' && typeof seq === 'number'
        ? state.runSeqToChild.get(`${runId}:${seq}`)
        : undefined
      const row = childId === undefined ? undefined : state.subagents.get(childId)
      if (row !== undefined && row.outcome === undefined) row.outcome = outcome
      break
    }
    default:
      break
  }
  return state
}

/**
 * Fold one event of a CHILD (subagent) session into its compact row. The row
 * is created lazily when absent — child discovery may race its first event.
 */
export function foldChildEvent(
  state: RunState,
  childId: string,
  event: SessionEvent,
  label?: string,
): RunState {
  let row = state.subagents.get(childId)
  if (row === undefined) {
    row = {
      childId,
      label: label ?? `subagent ${childId.slice(0, 8)}`,
      rounds: 0,
      tail: undefined,
      lastTool: undefined,
      outcome: undefined,
    }
    state.subagents.set(childId, row)
  }
  if (label !== undefined && row.label !== label) row.label = label
  switch (event.type) {
    case 'subagent/descriptor': {
      // The child's own log refines the durable identity (the workflow
      // agent-start label is a fallback): last non-empty label wins.
      const descriptor = rec<{ label?: unknown }>(event.data)
      if (typeof descriptor.label === 'string' && descriptor.label !== '') row.label = descriptor.label
      break
    }
    case 'assistant/message': {
      row.rounds += 1
      const text = assistantTextOf(event.data)
      if (text !== '') row.tail = lastNonBlankLine(text)
      break
    }
    case 'tool/call': {
      const name = rec(event.data).name
      if (name !== undefined && name !== '') row.lastTool = name
      break
    }
    case 'turn/end': {
      if (row.outcome === undefined) row.outcome = 'completed'
      break
    }
    default:
      break
  }
  return state
}

/** Subagent rows in stable order (insertion order), running ones first. */
export function subagentRows(state: RunState): SubagentRow[] {
  return [...state.subagents.values()].sort((a, b) => {
    const aLive = a.outcome === undefined ? 0 : 1
    const bLive = b.outcome === undefined ? 0 : 1
    return aLive - bLive
  })
}

/** Reasoning tail — last visible line of the capped reasoning buffer. */
export function reasoningTail(state: RunState): string | undefined {
  return state.reasoningBuffer === '' ? undefined : lastNonBlankLine(state.reasoningBuffer)
}

/** Streaming text tail — last visible line of the round's in-flight message. */
export function streamingTextTail(state: RunState): string | undefined {
  return state.textBuffer === '' ? undefined : lastNonBlankLine(state.textBuffer)
}

// ------------------------------------------------- live stream frames -----
//
// dsh 0.1.5-rc.1 removed `assistant/chunk` from the `session/event` firehose:
// streaming settles as `assistant/message` / `assistant/attempt`, and the
// incremental deltas moved to the `agent/assistant-stream` agent event
// (start/chunk/end frames; the chunk frame carries the raw StreamChunk and
// its original timestamp). These two folds are the chunk cases' successors,
// called by the bot's stream-frame listener.

/** One live stream chunk as delivered by an `agent/assistant-stream` frame. */
export interface StreamChunkLike {
  readonly type?: string
  readonly text?: string
}

/**
 * Fold one streaming chunk of the BOUND session into the live card state:
 * the thinking marker, the in-flight text tail, and the pending-chars
 * context estimate.
 */
export function foldBoundStreamChunk(state: RunState, chunk: StreamChunkLike | undefined, time: number): void {
  if (chunk?.type === 'reasoning-delta' && (chunk.text ?? '') !== '') {
    state.thinkingSince ??= time
    let buffer = state.reasoningBuffer + (chunk.text ?? '')
    if (buffer.length > REASONING_CAP) buffer = buffer.slice(-Math.floor(REASONING_CAP / 2))
    state.reasoningBuffer = buffer
  }
  if (chunk?.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text !== '') {
    let buffer = state.textBuffer + chunk.text
    if (buffer.length > TEXT_CAP) buffer = buffer.slice(-Math.floor(TEXT_CAP / 2))
    state.textBuffer = buffer
  }
  if (
    (chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta')
    && typeof chunk.text === 'string' && chunk.text !== ''
  ) {
    state.pendingChars += chunk.text.length
  }
}

/**
 * Fold one streaming chunk of a CHILD session into its compact row (the
 * live tail line between settlements). The row is created lazily when
 * absent — frame discovery may race the child's first firehose event.
 */
export function foldChildStreamChunk(state: RunState, childId: string, chunk: StreamChunkLike | undefined): void {
  let row = state.subagents.get(childId)
  if (row === undefined) {
    row = {
      childId,
      label: `subagent ${childId.slice(0, 8)}`,
      rounds: 0,
      tail: undefined,
      lastTool: undefined,
      outcome: undefined,
    }
    state.subagents.set(childId, row)
  }
  if ((chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta') && (chunk.text ?? '') !== '') {
    const line = lastNonBlankLine(chunk.text ?? '')
    if (line !== undefined) row.tail = line
  }
}

/**
 * Live context-occupancy estimate in tokens: the latest billed usage
 * (input+cache+output) plus a rough ~3-chars-per-token estimate of what
 * streamed after it. Undefined before the first usage snapshot with no
 * streamed estimate either — footer omits the field then.
 */
export function contextTokensEstimate(state: RunState): number | undefined {
  const pending = Math.ceil(state.pendingChars / 3)
  if (state.lastUsageTokens === undefined) return pending > 0 ? pending : undefined
  return state.lastUsageTokens + pending
}

/** Default fallback label pattern (`subagent <id8>`) — not a real name. */
const FALLBACK_LABEL_RE = /^subagent [0-9a-f]{8}$/

// ---------------------------------------------------- route-log backfill --

/**
 * Route facts derivable from the BOUND session's own append-only log. The
 * route events (`request/header`, `request/context`) are appended only on
 * session start or on a route CHANGE — a bot that binds mid-run never sees
 * them on the live firehose, so model / think level / context window (and
 * the cache-hit baseline) must be recovered from the log. Same pattern as
 * the child-name backfill and dsh-tui-pi's round reconcile.
 */
export interface RouteBackfill {
  readonly provider: string | undefined
  readonly model: string | undefined
  readonly reasoningEffort: string | undefined
  readonly contextWindow: number | undefined
  /** Billed context tokens of the LAST usage snapshot in the log (occupancy baseline). */
  readonly lastUsageTokens: number | undefined
  /** Session-cumulative cache totals at the end of the log (authoritative so far). */
  readonly cacheInputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly cacheHitRate: number | undefined
  /**
   * Raw payload of the LAST VALID `plugin:dsh-orchestrator/role` record in
   * the log (undefined when the log carries none). A mid-run bind reset the
   * run view, so this is what restores the orchestrator badge / plan todos /
   * /status row without waiting for the next role switch.
   */
  readonly orchestratorRecord: unknown
}

/**
 * Scan a bound session's log for the route facts. Pure and defensive —
 * malformed payloads degrade to no-ops, never throw.
 */
export function backfillRouteFromLog(events: readonly SessionEvent[]): RouteBackfill {
  let provider: string | undefined
  let model: string | undefined
  let reasoningEffort: string | undefined
  let contextWindow: number | undefined
  let lastUsageTokens: number | undefined
  let cacheInput = 0
  let cacheRead = 0
  let cacheWrite = 0
  let cacheHitRate: number | undefined
  let orchestratorRecord: unknown
  for (const event of events) {
    // Plugin records ride outside the SessionEventMap switch — the role
    // record is matched by TYPE string before the core cases, exactly like
    // the live fold. Only VALID records are kept: replaying the log with the
    // live fold semantics means the last valid record wins and a malformed
    // trailing record stays a no-op (it must never clear an earlier state).
    if (String(event.type) === ORCHESTRATOR_ROLE_RECORD) {
      if (orchestratorRecordOf(event.data) !== undefined) orchestratorRecord = event.data
      continue
    }
    switch (event.type) {
      case 'request/header': {
        const config = headerConfigOf(event.data)
        if (config === undefined) break
        if (config.provider !== undefined) provider = config.provider
        if (config.model !== undefined) model = config.model
        if (config.reasoningEffort !== undefined) reasoningEffort = config.reasoningEffort
        break
      }
      case 'request/context': {
        const window = rec<{ contextWindow?: unknown }>(event.data).contextWindow
        if (typeof window === 'number' && Number.isFinite(window) && window > 0) contextWindow = window
        break
      }
      case 'assistant/message': {
        const usage = usageComponentsOf(event.data)
        if (usage === undefined) break
        lastUsageTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens
        cacheInput += usage.inputTokens
        cacheRead += usage.cacheReadTokens
        cacheWrite += usage.cacheWriteTokens
        const billedInput = cacheInput + cacheRead + cacheWrite
        cacheHitRate = billedInput > 0 ? (cacheRead / billedInput) * 100 : undefined
        break
      }
      default:
        break
    }
  }
  return { provider, model, reasoningEffort, contextWindow, lastUsageTokens, cacheInputTokens: cacheInput, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, cacheHitRate, orchestratorRecord }
}

/**
 * Apply route backfill onto the run state. Route display fields only fill
 * holes (a live event is never overwritten); the cache totals are
 * ASSIGNED — the scan is authoritative for everything appended so far, and
 * live folds continue from its boundary without double counting. The
 * orchestrator record folds through the SAME foldOrchestratorRecord the live
 * firehose uses (whole-value replace, off/done clear, malformed no-op): the
 * scan is the authority for everything appended so far, and every current
 * call path runs it right after a resetRunView cleared the view.
 */
export function applyRouteBackfill(state: RunState, backfill: RouteBackfill): void {
  if (state.provider === undefined && backfill.provider !== undefined) state.provider = backfill.provider
  if (state.model === undefined && backfill.model !== undefined) state.model = backfill.model
  if (state.reasoningEffort === undefined && backfill.reasoningEffort !== undefined) state.reasoningEffort = backfill.reasoningEffort
  if (state.contextWindow === undefined && backfill.contextWindow !== undefined) state.contextWindow = backfill.contextWindow
  if (state.lastUsageTokens === undefined && backfill.lastUsageTokens !== undefined) state.lastUsageTokens = backfill.lastUsageTokens
  state.cacheInputTokens = backfill.cacheInputTokens
  state.cacheReadTokens = backfill.cacheReadTokens
  state.cacheWriteTokens = backfill.cacheWriteTokens
  state.cacheHitRate = backfill.cacheHitRate
  if (backfill.orchestratorRecord !== undefined) foldOrchestratorRecord(state, backfill.orchestratorRecord)
}

// --------------------------------------------------- child-log backfill --

/**
 * Facts derivable from a child session's own append-only log. A child
 * discovered mid-run (mid-turn attach) or after its events raced the parent's
 * `tool-workflow/agent-start` missed the naming events — the log is the
 * authoritative backfill source, the same pattern dsh-tui-pi uses for its
 * round-count reconcile.
 */
export interface ChildBackfill {
  /** Durable creation label from `subagent/descriptor` (the spawn agent name). */
  readonly label: string | undefined
  /** assistant/message count in the log (the child's true round count). */
  readonly rounds: number
  /** Last invoked tool name, when any. */
  readonly lastTool: string | undefined
  /** Last visible output line of the last assistant message. */
  readonly tail: string | undefined
}

/**
 * Scan a child session's log for the backfill facts. Pure and defensive —
 * malformed payloads degrade exactly like the live fold (no-op, no throw).
 */
export function backfillFromChildLog(events: readonly SessionEvent[]): ChildBackfill {
  let label: string | undefined
  let rounds = 0
  let lastTool: string | undefined
  let tail: string | undefined
  for (const event of events) {
    switch (event.type) {
      case 'subagent/descriptor': {
        const found = rec<{ label?: unknown }>(event.data).label
        if (typeof found === 'string' && found !== '') label = found
        break
      }
      case 'assistant/message': {
        rounds += 1
        const text = assistantTextOf(event.data)
        if (text !== '') tail = lastNonBlankLine(text)
        break
      }
      case 'tool/call': {
        const name = rec(event.data).name
        if (typeof name === 'string' && name !== '') lastTool = name
        break
      }
      default:
        break
    }
  }
  return { label, rounds, lastTool, tail }
}

/**
 * Apply backfill facts onto an existing child row. Rounds only correct UP
 * (never un-count live-folded events); lastTool/tail only fill holes so a
 * fresher live value always wins; a real label always replaces the fallback
 * placeholder.
 */
export function applyChildBackfill(state: RunState, childId: string, backfill: ChildBackfill): void {
  const row = state.subagents.get(childId)
  if (row === undefined) return
  if (backfill.label !== undefined && !FALLBACK_LABEL_RE.test(backfill.label)) row.label = backfill.label
  if (backfill.rounds > row.rounds) row.rounds = backfill.rounds
  if (row.lastTool === undefined) row.lastTool = backfill.lastTool
  if (row.tail === undefined) row.tail = backfill.tail
}

/**
 * Display label for a subagent row: real name + short-hash suffix when the
 * workflow/descriptor events carried one (`workhorse·49a6`, disambiguates
 * same-name instances), otherwise the raw hash prefix.
 */
export function subagentDisplayLabel(row: SubagentRow): string {
  const shortHash = row.childId.slice(0, 4)
  if (row.label !== '' && !FALLBACK_LABEL_RE.test(row.label)) {
    return `${row.label}·${shortHash}`
  }
  // TODO(subagent-name): use_agent children whose deployment emits neither
  // tool-workflow/agent-start labels nor subagent/descriptor payloads have no
  // name in the event stream — fall back to the hash prefix until a naming
  // source exists.
  return row.childId.slice(0, 8)
}
