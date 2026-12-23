/**
 * The `/resume` picker: candidate rows + index reply, per the design doc's
 * settled interaction (rendering lives in `buildSessionListCard`, a native
 * schema 2.0 table card). Candidate filtering mirrors dsh-tui-pi's picker
 * exactly (root sessions only — value test on delegationDepth, never a
 * presence test). Ordering matches the TUI picker's "last update" sort:
 * the jsonl log's mtime when known (best-effort walk of the persistence
 * store, `loadSessionLastUpdates`), else the header's `createdAt` — so a
 * session touched yesterday but created last month surfaces above a
 * newer-created stale one, identically on phone and terminal. Only the
 * shortlist gets a bounded concurrent inspect for the preview/lastTime
 * columns (spike S2b: 10–33ms per session).
 *
 * `list()` is only ever called on an explicit `/resume` (spike S2c: cold
 * listing can take seconds on a long history) — never at startup.
 *
 * Scratch filtering: the TUI's startup /resume flow leaves a one-command
 * session behind on EVERY dsh boot (bootstrap events + a command/run, no
 * conversation), always with the freshest mtime — without filtering these
 * poison the picker's top rows and `/resume 1` lands on garbage. A session
 * whose inspected log carries no user/assistant message is dropped and the
 * next candidate fills the row; an INSPECT FAILURE keeps the row (unknown
 * is not scratch).
 */

import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { SessionId, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { clipLine, textOfContent } from './text.ts'

/** One `persistence.list()` entry: dsh ≥ 0.1.5-rc.1 wraps each header in a `{header, revision, sizeBytes}` snapshot; ≤ 0.1.2 returned the bare header. */
export type SessionListEntry = SessionHeader | { header: SessionHeader }

/**
 * Normalize one {@link SessionPersistenceLike.list} entry to its bare header
 * (port of dsh-tui-pi's `headerOf`): the 0.1.5 host returns snapshots, older
 * hosts return the header directly.
 */
export function headerOf<T extends { id: unknown }>(entry: T | { header: T }): T {
  return (entry as { header?: T }).header ?? (entry as T)
}

/** Read side of the 0.1.5 cold-read handle (`open(id, 'read')`). */
interface SessionReadHandle {
  header: SessionHeader
  read(offset?: number, length?: number, options?: { signal?: AbortSignal }): Promise<{ events: readonly SessionEvent[] }>
  close(): Promise<void>
}

/** The `sessionPersistence` surface this module needs (structural). */
export interface SessionPersistenceLike {
  list(signal?: AbortSignal): Promise<readonly SessionListEntry[]>
  /**
   * Legacy (≤ 0.1.2) one-shot validated read. dsh 0.1.5-rc.1 removed it —
   * {@link readPersistedSession} routes through `open` + a read-handle drain
   * when `open` is present.
   */
  inspect?(id: SessionId, signal?: AbortSignal): Promise<{ meta: SessionHeader; events: readonly SessionEvent[] }>
  /** dsh 0.1.5-rc.1: validated cold read = `open(id, 'read')` + a full read-handle drain. */
  open?(sessionId: SessionId, access: 'read' | 'write', options?: { signal?: AbortSignal }): Promise<SessionReadHandle>
}

/**
 * Validated cold read of one stored session's full log, `{meta, events}`.
 * Routes the two host seam generations: the 0.1.5 `open` + read-handle drain
 * when present, else the legacy one-shot `inspect` (port of dsh-tui-pi's
 * `readPersistedSession`).
 */
export async function readPersistedSession(
  persistence: SessionPersistenceLike,
  id: SessionId,
): Promise<{ meta: SessionHeader; events: readonly SessionEvent[] }> {
  if (typeof persistence.open === 'function') {
    const handle = await persistence.open(id, 'read')
    try {
      const events: SessionEvent[] = []
      let offset = 0
      for (;;) {
        const batch = await handle.read(offset)
        if (batch.events.length === 0) break
        events.push(...batch.events)
        offset += batch.events.length
      }
      return { meta: handle.header, events }
    } finally {
      await handle.close()
    }
  }
  if (typeof persistence.inspect !== 'function') {
    throw new Error('session persistence exposes neither open() nor inspect()')
  }
  return await persistence.inspect(id)
}

/** Runtime status shown in the `/resume` picker's 2nd column. */
export type ResumeSessionStatus = 'running' | 'idle'

/** One table row shown to the operator (preview/lastTime enrich during build). */
export interface ResumeRow {
  /** Assigned last (contiguous from 1) — scratch filtering reorders rows. */
  index: number
  readonly sessionId: string
  /** cwd basename (or `?`). */
  readonly dir: string
  /** Created time, epoch ms. */
  readonly createdAt: number
  /** Last update time, epoch ms (jsonl log mtime; else the inspect event tail; undefined when both unavailable). */
  lastTime: number | undefined
  /** Latest session title (`session/title`), else first-prompt preview (or fallback label). */
  preview: string
  /** Active/running state (optional for backward compatibility with older stored pickers). */
  status?: ResumeSessionStatus
}

/** Optional live-runtime inputs for {@link buildResumeRows}. */
export interface BuildResumeOptions {
  /** Session ids currently running a turn (sorted to top, marked 'running', never dropped as scratch). */
  readonly runningIds?: ReadonlySet<string>
  /** Optional in-process live events lookup (avoids stale unflushed disk reads for live sessions). */
  readonly liveEventsOf?: (sessionId: string) => readonly SessionEvent[] | undefined
}

/** Rows shown per `/resume` (design: take the most recent 10). */
export const RESUME_ROW_LIMIT = 10

/** Concurrent inspects while enriching rows (TUI picker uses 6). */
export const RESUME_CONCURRENCY = 6

/** Hard character cap for a preview. */
export const PREVIEW_MAX_CHARS = 60

/**
 * The jsonl persistence root guess: `$DSH_SESSION_ROOT`, else
 * `$DSH_HOME/sessions`, else `~/.dsh/sessions` — the dsh CLI convention,
 * same as dsh-tui-pi's picker. Only used for the mtime-based last-update
 * enrichment; a mismatched root simply leaves rows sorted by `createdAt`.
 */
export function sessionLogRoot(): string {
  if (process.env.DSH_SESSION_ROOT !== undefined && process.env.DSH_SESSION_ROOT !== '') {
    return process.env.DSH_SESSION_ROOT
  }
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'sessions')
}

/**
 * Physical log file names the jsonl backend writes, current generation
 * first: the artifact name carries the format version since the V3 format
 * (`session.v3.jsonl[.zstd]`), legacy sessions keep `session.jsonl[.zstd]`.
 * {@link loadSessionLastUpdates} stats every existing name and keeps the
 * newest `mtimeMs` so a sibling compressed/raw copy never hides recent writes.
 */
const LOG_FILE_NAMES = ['session.v3.jsonl.zstd', 'session.v3.jsonl', 'session.jsonl.zstd', 'session.jsonl'] as const

/**
 * Best-effort session-id → last-write time map from the jsonl store's file
 * mtimes — ported from dsh-tui-pi (`loadSessionLastUpdates`) so the phone
 * list and the TUI list order identically. One walk of
 * `<root>/<project>/<session>/session.jsonl[.zstd]`, stat per log; session
 * directory names are the path-encoded session ids (UUID ids encode to
 * themselves). Any failure resolves an empty map (rows degrade to
 * `createdAt` ordering) — never throws.
 */
export async function loadSessionLastUpdates(root: string = sessionLogRoot()): Promise<Map<string, number>> {
  const updates = new Map<string, number>()
  let projects: string[]
  try {
    projects = (await readdir(root, { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
  } catch {
    return updates
  }
  for (const project of projects) {
    let sessionDirs: string[]
    try {
      sessionDirs = (await readdir(join(root, project), { withFileTypes: true }))
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
    } catch {
      continue
    }
    for (const dir of sessionDirs) {
      let newestMtime = updates.get(dir) ?? 0
      for (const name of LOG_FILE_NAMES) {
        try {
          const info = await stat(join(root, project, dir, name))
          if (info.mtimeMs > newestMtime) newestMtime = info.mtimeMs
        } catch {
          // Not this suffix — try the next one.
        }
      }
      if (newestMtime > 0) updates.set(dir, newestMtime)
    }
  }
  return updates
}

/**
 * Whether a persisted header is a resumable ROOT session — the exact filter
 * dsh-tui-pi applies (value test on delegationDepth; presence test would drop
 * every jsonl-restored header which materialises `delegationDepth: 0`).
 * Semantics note for dsh 0.1.7: the host dropped the subagent depth default
 * from 8 to 1, which changes nothing here — the test reads the header's OWN
 * effective `delegationDepth` (roots are 0 / absent at ANY max depth), never
 * a hardcoded default.
 */
export function isResumableSessionHeader(header: SessionHeader): boolean {
  return header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0
}

/**
 * Latest session title from `session/title` events (mirrors
 * `@deepseek-ai/dsh-session-title`'s `foldSessionTitle()` so `/resume` and the
 * Web UI sidebar display the same session name).
 */
export function titleOfEvents(events: readonly SessionEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!
    if ((event.type as string) !== 'session/title') continue
    const title = (event.data as { title?: unknown } | undefined)?.title
    if (typeof title === 'string') {
      const trimmed = title.trim()
      if (trimmed !== '') return trimmed
    }
  }
  return undefined
}

/**
 * The session's display label: the latest `session/title` event when present
 * (matching the Web UI sidebar), else the first direct human prompt, falling
 * back to the first non-injected user-role text, then the first assistant
 * message (same ladder as the TUI picker, minus the TUI imports).
 */
export function previewOfEvents(events: readonly SessionEvent[]): string | undefined {
  const title = titleOfEvents(events)
  if (title !== undefined) return title
  let fallbackUser: string | undefined
  let fallbackAssistant: string | undefined
  for (const event of events) {
    if (event.type === 'user/message') {
      const message = event.data as { source?: { kind?: string }; content?: unknown }
      const text = textOfContent(message?.content)
      if (!text) continue
      const kind = message?.source?.kind
      if (kind === 'user') return text
      if (kind === 'tool' || kind === 'plugin' || kind === 'agent-instructions') continue
      if (fallbackUser === undefined) fallbackUser = text
    } else if (event.type === 'assistant/message') {
      const message = (event.data as { message?: { content?: unknown } }).message
      const text = textOfContent(message?.content)
      if (text && fallbackAssistant === undefined) fallbackAssistant = text
    }
  }
  return fallbackUser ?? fallbackAssistant
}

/**
 * Build the recent-rows table. Never throws: listing errors propagate (the
 * caller phrases the error), per-row inspect failures degrade to a fallback
 * preview and an absent lastTime.
 *
 * Ordering puts active/running sessions (`options.runningIds`) first, then
 * follows the TUI picker: `lastUpdates[id] ?? createdAt`, newest first, ties
 * broken by `createdAt` then id (deterministic). The map comes from
 * {@link loadSessionLastUpdates} (jsonl mtimes — a cheap stat walk, no log
 * reads); passing an empty/undefined map keeps the createdAt ordering. Sorting
 * and truncation happen BEFORE the inspect enrichment, so running sessions
 * older than the top `limit` still surface and the index contract below is
 * assigned on the final order.
 */
export async function buildResumeRows(
  persistence: SessionPersistenceLike,
  lastUpdates?: ReadonlyMap<string, number>,
  limit = RESUME_ROW_LIMIT,
  concurrency = RESUME_CONCURRENCY,
  options?: BuildResumeOptions,
): Promise<ResumeRow[]> {
  const runningIds = options?.runningIds
  const headers = (await persistence.list()).map(headerOf)
  const candidates = headers.filter(isResumableSessionHeader)
  candidates.sort((a, b) => {
    const aRunning = runningIds?.has(String(a.id)) ? 1 : 0
    const bRunning = runningIds?.has(String(b.id)) ? 1 : 0
    if (bRunning !== aRunning) return bRunning - aRunning
    const at = lastUpdates?.get(String(a.id)) ?? a.createdAt
    const bt = lastUpdates?.get(String(b.id)) ?? b.createdAt
    if (bt !== at) return bt - at
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt
    return String(b.id).localeCompare(String(a.id))
  })

  /** Enrich one row in place; marks scratch sessions in `scratch`. */
  const scratch = new Set<string>()
  const enrich = async (row: ResumeRow): Promise<void> => {
    try {
      const liveEvents = options?.liveEventsOf?.(row.sessionId)
      const events = liveEvents !== undefined && liveEvents.length > 0
        ? liveEvents
        : (await readPersistedSession(persistence, SessionId(row.sessionId))).events
      const preview = previewOfEvents(events)
      if (preview === undefined) {
        // Running sessions may not have a flushed conversational message yet —
        // never hide an active session behind the scratch filter.
        if (row.status !== 'running') {
          scratch.add(row.sessionId)
          return
        }
      } else {
        row.preview = clipLine(preview, PREVIEW_MAX_CHARS)
      }
      if (row.lastTime === undefined) {
        const last = events.at(-1)
        if (last !== undefined) row.lastTime = last.time
      }
    } catch {
      // Inspect failed — the fallback label below keeps the row usable.
      // (Unknown is not scratch: the row stays.)
    }
  }

  // Pull candidate batches until `limit` conversational rows are filled —
  // each dropped scratch row promotes the next candidate into the batch.
  const rows: ResumeRow[] = []
  let position = 0
  while (rows.length < limit && position < candidates.length) {
    const batch: ResumeRow[] = candidates.slice(position, position + limit - rows.length).map(header => {
      const sessionId = String(header.id)
      return {
        index: 0,
        sessionId,
        dir: basename(header.cwd ?? '?') || '?',
        createdAt: header.createdAt,
        // The mtime IS the last-update time; the inspect tail only fills this
        // in when the store root was unknown (no mtime available).
        lastTime: lastUpdates?.get(sessionId),
        preview: '',
        status: runningIds?.has(sessionId) ? 'running' : 'idle',
      }
    })
    position += batch.length
    let cursor = 0
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, batch.length)) }, async () => {
      while (cursor < batch.length) {
        const row = batch[cursor++]!
        await enrich(row)
      }
    })
    await Promise.all(workers)
    for (const row of batch) {
      if (rows.length >= limit) break
      if (!scratch.has(row.sessionId)) rows.push(row)
    }
  }

  // The index contract: contiguous from 1 in the delivered order.
  rows.forEach((row, i) => { row.index = i + 1 })
  for (const row of rows) {
    if (row.preview === '') {
      row.preview = `${row.dir} · ${row.sessionId.slice(0, 8)}`
    }
  }
  return rows
}

/** Resolve `/resume N` against a pending table. */
export function pickResumeRow(rows: readonly ResumeRow[], n: number): ResumeRow | undefined {
  if (!Number.isInteger(n) || n < 1 || n > rows.length) return undefined
  return rows[n - 1]
}
