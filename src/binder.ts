/**
 * Session binder — the "attach, never create" core (design §2 定稿).
 *
 * Binding an existing session has two arms:
 *  1. ATTACH: the session already has a live agent in this process (the TUI
 *     is driving it, or a previous bot resume is alive) — `ctx.agents.get()`
 *     hands back the SAME Agent reference; followups land in that agent's
 *     inbox. The bot does NOT own this agent and never disposes it.
 *  2. RESUME: not live — `ctx.agents.resume({ resumeSessionId })` loads the
 *     persisted session; the bot OWNS that handle.
 *
 * Owned handles are never DISPOSED on rebind/detach: in the multi-surface
 * world another surface may have adopted the live agent (the TUI attaching
 * to a bot-created session), and disposing would kill it mid-flight.
 * Created/resumed agents stay live in the registry until the process ends.
 *
 * `agents.create` is called from exactly one place — the operator's explicit
 * /new (never implicitly mid-flow), so the bot cannot mint surprise sessions.
 * Resuming an already-live session is equally forbidden (the registry would
 * race the live agent) — the attach arm covers that case.
 */

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { clearTimeout as clearTimerTimeout, setTimeout as timerTimeout } from 'node:timers'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type AgentHandle, type Model, type ModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { headerOf as headerOfEntry, sessionLogRoot } from './resume-table.ts'
import { RemoteSessionTail } from './remote-tail.ts'
import { projectKeyFor } from './session-dir.ts'

/** How the current binding came to be. */
export type BindMode = 'attached' | 'resumed' | 'created'

/**
 * The header-shaped metadata needed to locate a session's storage directory
 * (the jsonl backend only reads `id` and `cwd` out of it).
 */
interface HeaderLike {
  id: unknown
  cwd?: string | undefined
}

/** The persistence surface this module needs (structural). */
interface PersistenceSeam {
  /** dsh ≥ 0.1.5-rc.1 returns `{header, ...}` snapshots; ≤ 0.1.2 bare headers. */
  list(signal?: AbortSignal): Promise<Array<HeaderLike | { header: HeaderLike }>>
}

/**
 * The agent-owned model-selection surface (`Model`: `current()` / `select()`).
 * Every agent created through the registry's factory is the loop's concrete
 * agent and always carries it as `.model`, but the public `Agent` face is
 * just `{ id }` — so read the property structurally instead of importing the
 * loop's concrete class. Returns undefined when the surface is absent (e.g. a
 * future host that moves it again) — callers degrade to the phone-default
 * branch instead of crashing.
 */
function modelSurfaceOf(agent: Agent): Model | undefined {
  const candidate = (agent as { model?: unknown }).model
  if (typeof candidate !== 'object' || candidate === null) return undefined
  const surface = candidate as { current?: unknown; select?: unknown }
  return typeof surface.current === 'function' && typeof surface.select === 'function' ? (candidate as Model) : undefined
}

/** Result of a successful bind. */
export interface BindResult {
  readonly sessionId: string
  readonly mode: BindMode
  readonly agent: Agent
  /** Created sessions only: the agent-owned selection surface (/model live-switch
   * reads `current()` and writes `select()`). dsh ≥ 0.2.2-rc.1 moved the mutable
   * ref inside the host — the loop's concrete agent always exposes `.model`. */
  readonly model?: Model
  /** The bound session was the one under an active read-only remote watch —
   * an explicit takeover; the caller drains the queued follow-ups into the
   * freshly bound agent. */
  readonly tookOverWatch?: boolean
  /** Queued follow-ups dropped because they addressed a DIFFERENT watched
   * session (the user switched away). */
  readonly droppedQueued?: number
}

/**
 * The projected session observation this module needs (structural). The
 * presets service appends an `agent-preset/selected` event on mount, and the
 * host projects it back as `values.agentPreset` — the durable record of what
 * a session composes under.
 */
interface SessionObservationLike {
  projections?: { values?: { agentPreset?: unknown } } | undefined
}

/** The host's session query (structural) — observe a persisted session. */
interface SessionQuerySeam {
  observeSession(sessionId: SessionId): Promise<SessionObservationLike | undefined>
}

/** Structural surface of the host's agent-presets service (optional — ctx.get yields undefined in compositions without one). */
interface AgentPresetsSeam {
  /** The named preset, or the configured default when the operator names none. */
  resolve(presetId?: string): Promise<{ id: string }>
  /** Join an agent (its factory-setup context) to the preset's composition. */
  mount(agentCtx: Context, presetId: string): Promise<unknown>
}

/** Minimal registry surface (structural — matches ctx.agents). */
interface AgentsRegistry {
  get(id: SessionId): Agent | undefined
  resume(options: {
    resumeSessionId: SessionId
    agentOptions?: { provider?: string; model?: string }
    setup?: (agentCtx: Context) => unknown
  }): Promise<AgentHandle>
  create(options: {
    sessionId: SessionId
    meta?: { cwd?: string; agentPreset?: string }
    agentOptions?: { provider?: string; model?: string }
    setup?: (agentCtx: Context) => unknown
  }): Promise<AgentHandle>
}

/**
 * Workspace surfaces /new needs (structural), shared with bot.ts's /new card
 * (bot.ts imports these from here — the dependency direction is bot → binder,
 * never the reverse).
 *
 * The REAL host always provides all three methods:
 *   - entity `attachSession` — dsh-workspace `src/types.ts:120`
 *   - registry `list`        — dsh-workspace `src/index.ts:308`
 *   - registry `resolveByPath` — dsh-workspace `src/index.ts:524`
 * Every member is `optional` ONLY to tolerate the opentui-inproc session-shim
 * (empty list, entities without `attachSession`) and degraded compositions
 * where the service or a method is missing. Such drift is warned once per
 * process by SessionBinder; it never fails /new.
 */
export interface WorkspaceEntityLike {
  /** Real host uses it for dropdown labels; the shim may omit it. */
  id?: unknown
  /** Canonicalized in pre-0.4 hosts; optional for shim/0.4+ paths. */
  path?: string
  /** dsh 0.4+: environment id whose main directory replaces Workspace.path. */
  defaultEnvironmentId?: string
  title?: unknown
  attachSession?: (sessionId: SessionId) => Promise<void>
}

/** The host's workspace registry service (structural, optional). */
export interface WorkspaceRegistryLike {
  /** dsh 0.4+: environments store providing `mainDirectory(defaultEnvironmentId)`. */
  environments?: {
    mainDirectory?: (id: string) => string | undefined
  }
  /** Async in the real host. Rejects when the path does not resolve; resolves
   * undefined when the directory is not owned by any workspace (legal no-op). */
  resolveByPath?: (path: string) => Promise<WorkspaceEntityLike | undefined>
  /** Synchronous in the real host. Kept for bot.ts's /new dropdown; NOT used
   * for attach — real `list()` yields canonical paths, so comparing a raw cwd
   * would silently miss every time. */
  list?: () => Array<WorkspaceEntityLike>
}

/** Drift kinds reported at most once per process — repeated /new must not flood the log. */
type WorkspaceDrift = 'registry-api' | 'entity-attach'
const warnedWorkspaceDrifts = new Set<WorkspaceDrift>()

/** Ceiling for the best-effort attach: it is awaited on the /new critical path
 * and holds the global binding lock, so a wedged host service must not wedge /new. */
const WORKSPACE_ATTACH_TIMEOUT_MS = 2500

/** Ceiling for awaiting an in-flight watch body in stopWatchRemote. */
const STOP_WATCH_TIMEOUT_MS = 5000

/**
 * One-bound-session-at-a-time binder. Concurrent binds serialize on the
 * in-flight task so `/resume 3` racing `/resume 5` cannot leak handles.
 */
export class SessionBinder {
  private readonly agents: AgentsRegistry
  /** Handle we own (from our own resume); disposed on rebind/detach. */
  private owned: AgentHandle | undefined
  /** Session id of the current binding (live or ours). */
  private sessionId: string | undefined
  private binding: Promise<BindResult> | undefined
  /** Kept for the persistence seam that resolves header metadata. */
  private readonly ctx: Context
  /** Decoder/interval seam for the read-only remote view (tests inject). */
  private readonly viewerOptions: { intervalMs?: number; decode?(file: string): Promise<string>; promoteIntervalMs?: number }
  private hook: ((id: string) => Promise<void>) | undefined
  /** Registered by the host bot AFTER construction (needs its private UI). */
  setOnPromotable(hook: (id: string) => Promise<void>): void {
    this.hook = hook
  }
  /** Active read-only view (another process drives the session). */
  private remoteTail: RemoteSessionTail | undefined
  /** Id of the session watched right now. */
  private remoteWatchId: string | undefined
  /** onEvents of the active watch — a failed promote re-watches with it
   * (a no-op callback would leave the phone painting nothing). */
  private remoteOnEvents: ((events: Array<Record<string, unknown>>) => void) | undefined
  /** Follow-ups typed while watching — sent once promotion wins the lock. */
  private readonly outbox: string[] = []
  private promotingRemote = false
  private promoteTimer: ReturnType<typeof setInterval> | undefined
  /** Watch generation — bumped on every invalidation; in-flight bodies and
   * retries compare against the value they captured and bail when it moved. */
  private watchGen = 0
  /** Watch body currently being installed, awaited by stopWatchRemote. */
  private watchInFlight: Promise<void> | undefined
  /** Injectable in tests; production uses WORKSPACE_ATTACH_TIMEOUT_MS. */
  private readonly attachTimeoutMs: number
  /** Injectable in tests; production uses STOP_WATCH_TIMEOUT_MS. */
  private readonly stopWatchTimeoutMs: number

  constructor(ctx: Context, options: {
    viewerOptions?: { intervalMs?: number; decode?(file: string): Promise<string> }
    attachTimeoutMs?: number
    stopWatchTimeoutMs?: number
  } = {}) {
    this.ctx = ctx
    this.viewerOptions = { promoteIntervalMs: 1000, ...(options.viewerOptions ?? {}) }
    this.attachTimeoutMs = options.attachTimeoutMs ?? WORKSPACE_ATTACH_TIMEOUT_MS
    this.stopWatchTimeoutMs = options.stopWatchTimeoutMs ?? STOP_WATCH_TIMEOUT_MS
    this.hook = (options as { onPromotable?: (id: string) => Promise<void> }).onPromotable
    // ctx.agents is injected (plugin `inject`); the structural cast keeps
    // this module free of the full registry type.
    this.agents = (ctx as Context & { agents: AgentsRegistry }).agents
  }

  /** While a remote watch is active the phone queues instead of driving. */
  isReadOnlyView(): boolean {
    return this.remoteTail !== undefined
  }

  queueRemoteFollowup(text: string): void {
    this.outbox.push(text)
    // The watch may predate the first queued message (the poll only starts
    // at watch time when the outbox is already non-empty) — arm it now so
    // the takeover actually gets probed.
    if (this.remoteWatchId !== undefined) this.startPromotePoll(this.remoteWatchId)
  }

  takeOutbox(): string[] {
    return this.outbox.splice(0)
  }

  hasOutbox(): boolean {
    return this.outbox.length > 0
  }

  outboxSize(): number {
    return this.outbox.length
  }

  private opChain: Promise<void> = Promise.resolve()
  private runExclusive<T>(op: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(op, op)
    this.opChain = next.then(() => undefined, () => undefined)
    return next
  }

  private startPromotePoll(watchId: string): void {
    if (this.promoteTimer !== undefined) return
    const gen = this.watchGen
    this.promoteTimer = setInterval(() => {
      if (this.watchGen !== gen) {
        this.stopPromotePoll()
        return
      }
      void this.runExclusive(async () => {
        await this.maybePromoteRemoteInner(watchId, gen)
      })
    }, this.viewerOptions.promoteIntervalMs ?? 1000)
  }

  private stopPromotePoll(): void {
    if (this.promoteTimer === undefined) return
    clearInterval(this.promoteTimer)
    this.promoteTimer = undefined
  }

  /** Queue non-empty + bind winnable ⇒ take over via registered hook. */
  private async maybePromoteRemoteInner(watchId: string, gen: number): Promise<void> {
    if (this.watchGen !== gen) return
    if (this.promotingRemote || !this.hasOutbox()) return
    const hook = this.hook
    if (hook === undefined) return
    // Saved BEFORE stopWatchRemote: the failure path re-watches with the
    // SAME view callback — a no-op would leave the phone painting nothing.
    const onEvents0 = this.remoteOnEvents
    this.promotingRemote = true
    let gen0: number | undefined
    try {
      // Stop spectating FIRST so bot-side folds during binding stay sane.
      // The bind itself is the takeover probe: a host-side owner still
      // driving the session makes it throw SessionAlreadyOwnedError and we
      // fall back to the watch below, retrying on a later poll.
      await this.stopWatchRemote()
      gen0 = this.watchGen
      await this.bind(watchId)
    } catch {
      this.promotingRemote = false
      if (gen0 === undefined || this.watchGen !== gen0) return
      try { await this.watchRemoteInner(watchId, onEvents0 ?? (() => {})) } catch { /* log gone */ }
      return
    }
    this.promotingRemote = false
    if (this.watchGen !== gen0) return
    // Takeover WON: the bind holds the host lease. Finalize through the
    // registered bot hook (store binding, reset run view, drain the outbox
    // into the fresh agent, settle the cards + takeover announce).
    // Best-effort — a failed Lark reply must NOT re-enter the watch (the
    // lease is already ours; re-watching would fight our own binding).
    try {
      await hook(watchId)
    } catch (error) {
      const logger = (this.ctx as { logger?: { warn(format: string, ...values: readonly unknown[]): void } }).logger
      logger?.warn('dsh-feishu: promote finalize hook failed: %o', error)
    }
  }

  /** Send the drained follow-ups into the freshly bound local agent. */
  drainOutboxIntoAgent(): void {
    const agent = this.getAgent()
    if (agent === undefined) return
    for (const text of this.takeOutbox()) {
      agent.followup(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }))
    }
  }

  /**
   * READ-ONLY cross-process view: another dsh process drives this session
   * (the writer guard refused our cold resume), so sync the phone's cards
   * from its persisted log instead. Durable rows only — every turn's final
   * assistant message arrives (poll-delayed, streaming detail omitted).
   */
  watchRemote(
    sessionId: string,
    onEvents: (events: Array<Record<string, unknown>>) => void,
  ): Promise<void> {
    return this.runExclusive(() => this.watchRemoteInner(sessionId, onEvents))
  }

  private watchRemoteInner(
    sessionId: string,
    onEvents: (events: Array<Record<string, unknown>>) => void,
  ): Promise<void> {
    const body = this.watchRemoteBody(sessionId, onEvents)
    this.watchInFlight = body
    const clear = (): void => {
      if (this.watchInFlight === body) this.watchInFlight = undefined
    }
    body.then(clear, clear)
    return body
  }

  /**
   * The watch body proper. Every await below is a window where detach() or
   * dispose() may invalidate the watch; after each one the generation check
   * makes the body return (resolve, not throw) instead of installing timers
   * for a watch nobody will stop. No await sits between tail.start() and
   * startPromotePoll, so an invalidation cannot slip between the two.
   */
  private async watchRemoteBody(
    sessionId: string,
    onEvents: (events: Array<Record<string, unknown>>) => void,
  ): Promise<void> {
    this.invalidateWatch()
    const gen = this.watchGen
    // Kept for the promote-failure re-watch (same view, not a blank one).
    this.remoteOnEvents = onEvents
    // The watched id — the queue arm (queueRemoteFollowup) and the explicit
    // takeover detection (bindInner) both key off this. It was NEVER assigned
    // before (stopWatchRemote cleared a field nothing set) — one more wire
    // the dead channel was missing.
    this.remoteWatchId = sessionId
    const cwd = await this.headerCwdOf(sessionId)
    if (gen !== this.watchGen) return
    if (cwd === undefined) throw new Error(`cannot locate the log of ${sessionId} for read-only viewing`)
    this.sessionId = sessionId
    const dir = join(sessionLogRoot(), projectKeyFor(cwd), sessionId)
    // The artifact name carries the format generation since the V3 format
    // (session.v3.jsonl[.zstd]); legacy sessions keep session.jsonl[.zstd].
    // Prefer the current generation, compressed over raw; when nothing is
    // on disk yet (cold view before the writer flushes) fall back to the
    // legacy canonical name — the tail tolerates a not-yet-existing file.
    let file = join(dir, 'session.jsonl.zstd')
    for (const name of ['session.v3.jsonl.zstd', 'session.v3.jsonl', 'session.jsonl.zstd', 'session.jsonl']) {
      const candidate = join(dir, name)
      try {
        await stat(candidate)
        if (gen !== this.watchGen) return
        file = candidate
        break
      } catch {
        // Not this name — try the next one.
      }
    }
    if (gen !== this.watchGen) return
    const tail = new RemoteSessionTail(file, {
      onEvents: list => {
        if (this.remoteTail !== tail) return
        onEvents(list as unknown as Array<Record<string, unknown>>)
      },
    }, this.viewerOptions)
    this.remoteTail = tail
    await tail.tickOnce() // deterministic backfill of stored history
    if (gen !== this.watchGen) return
    tail.start()
    if (this.hasOutbox()) this.startPromotePoll(sessionId)
  }

  /**
   * Synchronous, idempotent invalidation of the current watch: bump the
   * generation so an in-flight body or retry notices at its next checkpoint,
   * then tear down the tail and timers. Callable from any context.
   */
  private invalidateWatch(): void {
    this.watchGen += 1
    this.stopPromotePoll()
    this.remoteWatchId = undefined
    this.remoteOnEvents = undefined
    if (this.remoteTail === undefined) return
    this.remoteTail.stop()
    this.remoteTail = undefined
  }

  /**
   * Invalidate the watch and wait for an in-flight body to settle — it exits
   * at its next checkpoint, but without waiting it would re-install timers
   * after we return. The second invalidation covers anything the body left
   * behind, and only runs when the generation is unchanged so a watch started
   * during the wait is not torn down. Never call this from inside the watch
   * body: it would await itself.
   *
   * The wait is bounded by stopWatchTimeoutMs: a timeout returns without
   * guaranteeing the body finished, relying on the generation checks inside
   * the body to keep it from installing timers or touching the next watch.
   * On timeout the reference is dropped so later teardowns do not wait for it
   * again; the body's generation checks keep it from installing timers.
   */
  private async stopWatchRemote(): Promise<void> {
    this.invalidateWatch()
    const gen = this.watchGen
    const inflight = this.watchInFlight
    if (inflight !== undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      try {
        await Promise.race([
          inflight.catch(() => undefined),
          new Promise<void>(resolve => {
            timer = timerTimeout(() => {
              timedOut = true
              resolve()
            }, this.stopWatchTimeoutMs)
            timer.unref()
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimerTimeout(timer)
      }
      if (timedOut && this.watchInFlight === inflight) this.watchInFlight = undefined
    }
    if (this.watchGen === gen) this.invalidateWatch()
  }

  /** The persisted header for a session id — best-effort (absent = undefined). */
  private async headerOf(sessionId: string): Promise<HeaderLike | undefined> {
    try {
      const persistence = this.ctx.get('sessionPersistence') as PersistenceSeam | undefined
      const stored = ((await persistence?.list().catch(() => [])) ?? []).map(headerOfEntry)
      return stored.find(candidate => String(candidate.id) === sessionId)
    } catch {
      return undefined
    }
  }

  /** Historical cwd for a session from persisted headers — best-effort. */
  private async headerCwdOf(sessionId: string): Promise<string | undefined> {
    const header = await this.headerOf(sessionId)
    return typeof header?.cwd === 'string' && header.cwd !== '' ? header.cwd : undefined
  }

  /**
   * The preset a session composes under — the host's projection of the
   * `agent-preset/selected` events the presets service appends on mount
   * (the controller reads the same value off its observation before ITS
   * resumes). NOT the meta header: agentPreset never persists there.
   * undefined = query absent or session predates preset tracking.
   */
  private async presetOfSession(sessionId: string): Promise<string | undefined> {
    try {
      const query = this.ctx.get('sessionQuery') as SessionQuerySeam | undefined
      if (query === undefined) return undefined
      const observation = await query.observeSession(SessionId(sessionId))
      const preset = observation?.projections?.values?.agentPreset
      return typeof preset === 'string' && preset !== '' ? preset : undefined
    } catch {
      return undefined
    }
  }

  /** The host's agent-presets service — undefined in compositions without one. */
  private presetsService(): AgentPresetsSeam | undefined {
    try {
      return this.ctx.get('agentPresets') as AgentPresetsSeam | undefined
    } catch {
      return undefined
    }
  }

  /**
   * The preset a fresh session must join — the id the /new card picked, or
   * the configured default when it named none. undefined = compose bare:
   * every failure path degrades there rather than failing /new (tui profiles
   * resolve no presets and load their tools globally, where bare is the
   * correct composition).
   */
  private async resolveSessionPreset(presetId?: string): Promise<{ id: string } | undefined> {
    const presets = this.presetsService()
    if (presets === undefined) return undefined
    try {
      return await presets.resolve(presetId)
    } catch (error) {
      this.warn(`preset "${presetId ?? 'default'}" resolve failed — composing bare: ${String(error)}`)
      return undefined
    }
  }

  /**
   * Join the agent to the preset inside the factory setup. Failure degrades
   * to a bare composition rather than failing the create/resume — the host's
   * own "published without joining an agent preset" warning is the visible
   * backstop, and the phone-side flow must not die on a misconfigured preset.
   */
  private async mountPreset(agentCtx: Context, presetId: string): Promise<void> {
    const presets = this.presetsService()
    if (presets === undefined) return
    try {
      await presets.mount(agentCtx, presetId)
    } catch (error) {
      this.warn(`preset "${presetId}" mount failed — agent composes bare: ${String(error)}`)
    }
  }

  /** Best-effort warn — compositions without a logger silently skip. */
  private warn(message: string): void {
    try {
      (this.ctx as Context & { logger?: { warn(message: string): void } }).logger?.warn(`dsh-feishu: ${message}`)
    } catch {
      // No logger here — nothing to fall back to.
    }
  }

  /**
   * Register a freshly created session on its workspace so the desktop
   * sidebar groups it (the sidebar keys off `workspace.sessionIds`, not the
   * session's cwd). Strictly best-effort: the session is already created and
   * bound here, so a missing registry, an unmatched cwd, a failed/slow attach
   * — or ANY anomaly of a drifting host surface — must never fail /new. The
   * caller's error path (which detaches and reports "creation failed") must
   * not see it. Waits at most `attachTimeoutMs`; a timed-out attach keeps
   * running in the background (idempotent) with its own catch.
   */
  private async attachNewSessionToWorkspace(cwd: string, sessionId: string): Promise<void> {
    // Structural isolation: the ENTIRE body lives inside this try — including
    // the `typeof` probes and every error-string interpolation (String(error)
    // can itself throw on a hostile object). Nothing escapes to the caller.
    try {
      const work = (async () => {
        let registry: WorkspaceRegistryLike | undefined
        try {
          registry = this.ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
        } catch {
          return // No registry service in this composition — nothing to attach to.
        }
        if (registry === undefined || registry === null) return

        const resolve = registry.resolveByPath
        const hasResolve = typeof resolve === 'function'
        const hasList = typeof registry.list === 'function'
        // The real host always has resolveByPath/list/attachSession (see the
        // WorkspaceEntityLike docs). Missing ones are drift, warned once per
        // process rather than silently swallowed — but still never thrown.
        if (!hasResolve) {
          this.warnWorkspaceDriftOnce('registry-api',
            `workspace registry API drift — no callable resolveByPath (list callable: ${hasList}); session stays ungrouped`)
          return
        }
        // P2-5: deliberately NO list() fallback. The real `list()` returns
        // CANONICAL paths, so `entity.path === cwd` (raw spelling) always
        // misses in the real host; resolveByPath is the only correct route.

        let workspace: WorkspaceEntityLike | undefined
        try {
          // Keep the RECEIVER: the real host's resolveByPath is a class method
          // that reads `this.entities`; calling a detached ref throws and would
          // silently degrade every /new into an ungrouped session.
          workspace = await resolve.call(registry, cwd)
        } catch (error) {
          this.warn(`workspace lookup for "${cwd}" failed — session stays ungrouped: ${String(error)}`)
          return
        }
        // Path not owned by a workspace is a LEGAL no-op (no warn, no throw).
        if (workspace === undefined || workspace === null) return
        if (typeof workspace.attachSession !== 'function') {
          this.warnWorkspaceDriftOnce('entity-attach',
            `workspace entity for "${cwd}" has no attachSession — session stays ungrouped`)
          return
        }

        try {
          await workspace.attachSession(SessionId(sessionId))
        } catch (error) {
          this.warn(`could not attach session ${sessionId} to its workspace — session stays ungrouped: ${String(error)}`)
        }
      })()

      let timer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      try {
        await Promise.race([
          work,
          new Promise<void>(resolve => {
            timer = setTimeout(() => { timedOut = true; resolve() }, this.attachTimeoutMs)
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      if (timedOut) {
        // The background `work` still finishes (attachSession is idempotent);
        // /new is already bound and returns successfully either way.
        this.warn(`workspace attach for session ${sessionId} timed out after ${this.attachTimeoutMs}ms — session stays ungrouped`)
      }
    } catch {
      // Structural isolation: never fail /new because of a best-effort attach.
    }
  }

  /** Warn once per process per drift kind — repeated /new must not flood the log. */
  private warnWorkspaceDriftOnce(kind: WorkspaceDrift, message: string): void {
    if (warnedWorkspaceDrifts.has(kind)) return
    warnedWorkspaceDrifts.add(kind)
    this.warn(message)
  }

  /**
   * Resolve the directory the jsonl backend owns for a session id — the same
   * derivation the lock guard and the remote view use (`<sessionRoot>/
   * <projectKey(cwd)>/<id>`); undefined when the session's cwd is unknown
   * (a derived path would be a decoy the real writer never touches).
   */
  async sessionDirOf(sessionId: string): Promise<string | undefined> {
    const cwd = await this.headerCwdOf(sessionId)
    if (cwd === undefined) return undefined
    return join(sessionLogRoot(), projectKeyFor(cwd), sessionId)
  }

  /** The bound session id, when bound. */
  getSessionId(): string | undefined {
    return this.sessionId
  }

  /** Live agent for an arbitrary session id, when one exists (no binding change). */
  getAgentFor(id: string): Agent | undefined {
    return this.agents.get(SessionId(id))
  }

  /**
   * The bound live agent. Re-probes the registry when our cached reference
   * went away (the TUI resumed the same id into its own handle) — an attach
   * must always route followups to whoever is live NOW.
   */
  getAgent(): Agent | undefined {
    const id = this.sessionId
    if (id === undefined) return undefined
    const live = this.agents.get(SessionId(id))
    if (live !== undefined) return live
    return this.owned?.agent
  }

  /**
   * Create a FRESH root session and bind to it — the explicit /new flow.
   * The "never create" invariant now means "never create IMPLICITLY": this
   * is the operator's deliberate action, same right the TUI/web surfaces
   * have. We own the resulting handle exactly like the resume arm.
   */
  /**
   * Create a fresh agent bound to the given model selection. The selection
   * rides in twice: agentOptions carries the route INCLUDING the reasoning
   * effort (dsh ≥ 0.2.2-rc.1 AgentOptions gained `reasoningEffort`; before
   * that a setup hook had to couple a mutable ref in because agentOptions
   * alone could not carry an effort, and effort-less requests die on
   * endpoints that mandate reasoning — 400 "Reasoning is mandatory"), and
   * installModelSelection(agentCtx) arms the model-switch notice so a later
   * /model live-switch is announced on the next admitted request.
   */
  async createNew(cwd: string, selection?: ModelSelection, presetId?: string): Promise<BindResult> {
    if (this.binding !== undefined) await this.binding.catch(() => undefined)
    const task = this.createNewInner(cwd, selection, presetId)
    this.binding = task
    try {
      return await task
    } finally {
      this.binding = undefined
    }
  }

  private async createNewInner(cwd: string, selection?: ModelSelection, presetId?: string): Promise<BindResult> {
    // Same exit rule as bindInner: /new must not inherit a stale read-only
    // view from an earlier degrade — the fresh session is locally owned.
    await this.stopWatchRemote()
    // Queued follow-ups addressed the previously watched session; a deliberate
    // fresh start strands them (logged-only drop — no announce surface here).
    const stranded = this.takeOutbox()
    if (stranded.length > 0) {
      const logger = (this.ctx as { logger?: { warn(format: string, ...values: readonly unknown[]): void } }).logger
      logger?.warn('dsh-feishu: /new dropped %d queued follow-up(s) from the watched session', stranded.length)
    }
    await this.releaseOwned()
    // A fresh UUID cannot collide: no other process knows this id, and the
    // host's own write lease covers it from the first materializing write.
    const sessionId = crypto.randomUUID()
    // Join an agent preset — parity with the host's own creators
    // (session-controller `composeAgent`, webhook `createWebhookSession`).
    // A bare create composes against the empty global layer: web/headless
    // profiles load their tool plugins per-agent THROUGH the preset, so an
    // unjoined agent publishes with only the `skill` tool (issue #2). The
    // id comes from the /new config card when the operator picked one;
    // omitted resolves the deployment's default. Failure degrades to the
    // bare create (tui profiles resolve no presets and load tools globally
    // — bare is correct there); the host's own "published without joining
    // an agent preset" warning stays as the visible backstop.
    const preset = await this.resolveSessionPreset(presetId)
    const handle = await this.agents.create({
      sessionId: SessionId(sessionId),
      meta: { cwd, ...(preset === undefined ? {} : { agentPreset: preset.id }) },
      // A bare create has NO route — the first request dies with "agent has
      // no provider/model" (the TUI composes its default selection before
      // creating; the bot inherits the previous session's route instead).
      ...(selection !== undefined
        ? {
            agentOptions: {
              provider: selection.provider,
              model: selection.model,
              ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
            },
          }
        : {}),
      setup: async agentCtx => {
        installModelSelection(agentCtx)
        if (preset !== undefined) await this.mountPreset(agentCtx, preset.id)
      },
    })
    this.owned = handle
    this.sessionId = String(handle.agent.session.id)
    // Issue #8: register the fresh session on its workspace so the desktop
    // sidebar groups it. Own try/catch + timeout inside the helper — neither
    // a failed nor a wedged attach reaches the caller's catch (which would
    // detach an already-bound session and report a false "creation failed").
    await this.attachNewSessionToWorkspace(cwd, this.sessionId)
    // The created session's model selection is host-owned — handing the
    // agent's selection surface back lets the bot live-switch the route
    // later (/model). The loop's concrete agent (dsh-agent-loop
    // ReactLoopAgent, lib/index.js:545 `this.model = new AgentModel(...)`)
    // always carries `.model`; the public `Agent` face (`{ id }`) does not
    // declare it, so read it structurally.
    const model = modelSurfaceOf(handle.agent)
    return { sessionId: this.sessionId, mode: 'created', agent: handle.agent, model }
  }

  /** Bind one session id (attach when live, else resume). */
  async bind(id: string, agentOptions?: { provider?: string; model?: string }): Promise<BindResult> {
    if (this.binding !== undefined) await this.binding.catch(() => undefined)
    const task = this.bindInner(id, agentOptions)
    this.binding = task
    try {
      return await task
    } finally {
      this.binding = undefined
    }
  }

  private async bindInner(id: string, agentOptions?: { provider?: string; model?: string }): Promise<BindResult> {
    // A successful local bind IS the exit from a read-only remote view.
    // Without this, one SessionAlreadyOwnedError degrade poisons every later
    // surface: resuming ANY session (even a fresh /new one) keeps reporting
    // 只读旁观 because isReadOnlyView() only ever cleared on detach. Resuming
    // the watched session is the takeover; anything else is a switch away.
    // No-op when no watch is active.
    const watchTarget = this.remoteWatchId
    // A promote retry stops the watch before its bind probe; with nothing
    // left to stop, skip the redundant invalidation so the retry's saved
    // generation (maybePromoteRemoteInner's gen0) stays comparable.
    if (watchTarget !== undefined
      || this.remoteTail !== undefined
      || this.remoteOnEvents !== undefined
      || this.promoteTimer !== undefined
      || this.watchInFlight !== undefined) {
      await this.stopWatchRemote()
    }
    // Queued follow-ups address the WATCHED session: switching to a different
    // one strands them — drop (the count rides back to the caller's announce)
    // instead of leaking them into an unrelated session later.
    const droppedQueued = watchTarget !== undefined && watchTarget !== id ? this.takeOutbox().length : 0
    const watchNote = {
      ...(watchTarget === id ? { tookOverWatch: true } : {}),
      ...(droppedQueued > 0 ? { droppedQueued } : {}),
    }
    const live = this.agents.get(SessionId(id))
    if (live !== undefined) {
      if (this.owned !== undefined && this.owned.agent === live) {
        // The live agent IS our own resumed handle — keep ownership as is.
        this.sessionId = id
        return { sessionId: id, mode: 'resumed', agent: live, ...watchNote }
      }
      // Someone else owns the live agent — release any handle of OURS (for
      // another session, or a stale duplicate) and attach to theirs.
      await this.releaseOwned()
      this.sessionId = id
      return { sessionId: id, mode: 'attached', agent: live, ...watchNote }
    }
    // Resume arm: load the persisted session; we own the handle.
    const previous = this.owned
    if (previous !== undefined && String(previous.agent.session.id) === id) {
      // Already our own binding.
      this.sessionId = id
      return { sessionId: id, mode: 'resumed', agent: previous.agent }
    }
    // A cold resume with no agentOptions can revive a route-less agent
    // (sessions created before the route fix have no request/header in
    // their log) — the caller resolves the route, we pass it through.
    // Cross-process single-writer arbitration is the HOST's job since 0.1.5:
    // `agents.resume` opens the write handle under the host's kernel lease,
    // and a session owned by another process refuses here with
    // SessionAlreadyOwnedError (the bot degrades to a read-only watch).
    // Adopt/attach flows above never open a write handle.
    // Rejoin the session's OWN recorded preset: `agents.resume` carries no
    // composition of its own (the controller's resume recomposes via
    // composeAgent), so without this a web-created session revived after a
    // host restart lands in the empty global layer again — tools gone.
    // Sessions with no recorded preset (pre-fix bot sessions) resume bare.
    const presetId = await this.presetOfSession(id)
    const handle = await this.agents.resume({
      resumeSessionId: SessionId(id),
      ...(agentOptions !== undefined ? { agentOptions } : {}),
      ...(presetId === undefined ? {} : {
        setup: async agentCtx => {
          await this.mountPreset(agentCtx, presetId)
        },
      }),
    })
    // No dispose of `previous` (same multi-surface rule as releaseOwned):
    // the old agent stays live and adoptable by other surfaces.
    this.owned = handle
    this.sessionId = id
    return { sessionId: id, mode: 'resumed', agent: handle.agent, ...watchNote }
  }

  /** Drop the binding (detach). Only OUR handle is disposed — never an attached one. */
  async detach(): Promise<void> {
    await this.stopWatchRemote()
    this.sessionId = undefined
    await this.releaseOwned()
  }

  private async releaseOwned(): Promise<void> {
    // Deliberately NO dispose: in the multi-surface world an owned handle
    // may already have been ADOPTED by another surface (the TUI attaching
    // to a bot-created session) — disposing here would kill the agent out
    // from under it (live: the attach succeeded, then every message failed
    // because the returned agent had just been disposed). Surfaces attach
    // and detach freely; created/resumed agents simply stay live in the
    // registry until the process ends.
    this.owned = undefined
  }

  /** Dispose everything we own (plugin teardown). */
  async dispose(): Promise<void> {
    await this.stopWatchRemote()
    await this.detach()
  }
}
