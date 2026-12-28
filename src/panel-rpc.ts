/**
 * Web panel data plane: `/api/feishu/status|unbind|reconnect` for the Client
 * half's plugin settings page (dsh-feishu 0.20.0).
 *
 * The page owns three surfaces: a read-only runtime card (armed state,
 * pairing mode, operators, credentials presence, bound session), two action
 * buttons (unbind the bound session, force reconnect), and the volatile
 * config form — but the form rides the host's settings projection, never
 * these routes. Everything here is either a pure read or a deliberate
 * lifecycle action; no secret ever crosses the wire (credentials resolve to
 * booleans only).
 *
 * Envelope: the official `client-request` schema from
 * `@deepseek-ai/dsh-client-connection` when resolvable (the same pattern the
 * dsh-llm-stats / dsh-topics-memory panels use), with a structural fallback
 * so bare harnesses and hosts without the schema package keep a working,
 * validated route. A context without `connection.fetch.register` (bare test
 * harness, non-web hosts) silently skips registration.
 *
 * All state access is injected via {@link PanelRpcDeps} — this module never
 * touches StateStore or the bot directly, so the routes are testable with a
 * fake connection and fake closures.
 *
 * @module @aiwayds/dsh-feishu/panel-rpc
 */

import { validateConfigWrite } from './config.ts'
import type { PanelConnection } from './lark-client.ts'
import { UpgradeRpcError } from './upgrade-error.ts'

/** Path prefix of the panel routes. */
export const PANEL_API_PREFIX = '/api/feishu'
/** Endpoints the panel serves, in registration order. */
export const PANEL_ENDPOINTS = ['status', 'unbind', 'reconnect', 'config/write', 'upgrade'] as const

/** Operator accounting handed back by `status`. */
export interface OperatorCounts {
  /** Operators from the static config allowlist. */
  config: string[]
  /** Admins claimed through the pairing flow (persisted state). */
  paired: string[]
  /** Operators supplied through DSH_FEISHU_OPERATORS. */
  env: string[]
  /** The union the bot actually enforces. */
  effective: string[]
}

/** Credential presence (never values) for the credentials refs. */
export interface CredentialStatus {
  appIdConfigured: boolean
  appSecretConfigured: boolean
  appIdRef: string
  appSecretRef: string
  /** Where the running credentials came from: config | env | refs | none. */
  source: 'config' | 'env' | 'refs' | 'none'
}

/** `status` payload — the runtime card's whole dataset. */
export interface PanelStatus {
  /** Installed plugin version, for the settings page's version chip. */
  version: string
  /** WebSocket lifecycle snapshot; presence only, never a secret. */
  connection: PanelConnection
  armed: boolean
  mode: 'on' | 'off'
  domain: 'feishu' | 'lark'
  /** True when the bot armed with an empty admin list (pairing mode). */
  pairingMode: boolean
  /** Fully usable: armed, both credentials present, and ≥1 effective operator. */
  configured: boolean
  operators: OperatorCounts
  credentials: CredentialStatus
  /** Which state-store scope the host is running with. */
  stateScope: 'shared' | 'isolated'
  /** Resolved state-store path for that scope. */
  statePath: string
  boundSessionId: string | undefined
  lastChatId: string | undefined
  ts: number
}

/** Everything the routes need, injected from apply()'s closures. */
export interface PanelRpcDeps {
  /** Live resolved config. */
  getConfig(): {
    mode: 'on' | 'off'
    domain: 'feishu' | 'lark'
    operators: readonly string[]
    appIdRef: string
    appSecretRef: string
  }
  /** Operator accounting: config / paired / env lists (the union is derived). */
  getOperators(): { config: readonly string[]; paired: readonly string[]; env: readonly string[] }
  /** Credential presence + provenance for the two refs (may await the
   *  credentials service's describe — configured booleans only, no values). */
  getCredentials(): CredentialPresence | Promise<CredentialPresence>
  /** The currently bound session id (state store). */
  getBoundSessionId(): string | undefined
  /** The last chat the bot messaged (state store). */
  getLastChatId(): string | undefined
  /** Whether the bot is armed right now. */
  isArmed(): boolean
  /** State-store scope and resolved path (the host half owns resolution). */
  getStateInfo(): { scope: 'shared' | 'isolated'; path: string }
  /** Installed plugin version (may be '' when the manifest is unreadable). */
  getVersion(): string
  /** WebSocket lifecycle snapshot for the version/connection chip. */
  getConnection(): PanelConnection
  /** The plugin's host entry (`ctx.fiber.entry`), target of a config edit. */
  getConfigEntry(): unknown
  /**
   * Wrap `ctx.configEditor.edit`. Absence is a structured refusal, not a
   * failure of the other four endpoints.
   */
  editConfig?(entry: unknown, change: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
  /** Delegate the upgrade chip's check/run action to the upgrade service. */
  upgrade(action: 'check' | 'run', target?: string, locale?: 'zh' | 'en'): Promise<unknown>
  /** Unbind: clear the persisted bound session and release the binder. */
  unbind(): Promise<void>
  /** Force reconnect: dispose the running bot and try to arm again. */
  reconnect(): Promise<{ armed: boolean; detail: string }>
  /** Clock — injectable for tests. */
  now?(): number
}

/** Credential presence shape the deps hand back. */
export interface CredentialPresence {
  appIdConfigured: boolean
  appSecretConfigured: boolean
  source: CredentialStatus['source']
}

class PanelRpcError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'PanelRpcError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

let clientRequestSchemaPromise: Promise<{ clientRequestSchema: { safeParse(raw: unknown): { success: boolean; data?: unknown } } } | undefined> | undefined
function loadClientRequestSchema(): Promise<{ clientRequestSchema: { safeParse(raw: unknown): { success: boolean; data?: unknown } } } | undefined> {
  clientRequestSchemaPromise ??= import('@deepseek-ai/dsh-client-connection')
    .then(module => module as unknown as { clientRequestSchema: { safeParse(raw: unknown): { success: boolean; data?: unknown } } })
    .catch(() => undefined as undefined)
  return clientRequestSchemaPromise
}

/**
 * Structural equivalent used when the optional host schema package is not
 * resolvable — the same fallback contract dsh-llm-stats established.
 */
export function parseClientRequestFallback(raw: unknown, expectedMethod: string): { success: boolean; data?: { type: 'client-request'; rpcId: string; method: string; payload: unknown } } {
  if (!isRecord(raw) || raw.type !== 'client-request' || typeof raw.rpcId !== 'string' || raw.rpcId.trim() === '') {
    return { success: false }
  }
  if (typeof raw.method !== 'string' || raw.method !== expectedMethod) return { success: false }
  return {
    success: true,
    data: { type: 'client-request', rpcId: raw.rpcId, method: raw.method, payload: raw.payload },
  }
}

export async function parseClientRequest(raw: unknown, expectedMethod: string, onFallback?: (message: string) => void): Promise<{ success: boolean; data?: { type: 'client-request'; rpcId: string; method: string; payload: unknown } }> {
  const schema = await loadClientRequestSchema()
  if (schema === undefined) {
    if (onFallback) onFallback('clientRequestSchema 不可用，feishu 面板路由启用结构化兜底校验')
    return parseClientRequestFallback(raw, expectedMethod)
  }
  return schema.clientRequestSchema.safeParse(raw) as { success: boolean; data?: { type: 'client-request'; rpcId: string; method: string; payload: unknown } }
}

function failureOf(error: unknown): { code: string; message: string; details: Record<string, unknown> } {
  if (error instanceof PanelRpcError) return { code: error.code, message: error.message, details: {} }
  if (error instanceof UpgradeRpcError) {
    const details = isRecord(error.details) ? error.details : {}
    return { code: error.code, message: error.message, details }
  }
  return { code: 'io_error', message: error instanceof Error ? error.message : String(error), details: {} }
}

/** Union the three operator sources, de-duplicated, order-stable. */
export function effectiveOperatorsOf(parts: { config: readonly string[]; paired: readonly string[]; env: readonly string[] }): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of [parts.config, parts.paired, parts.env]) {
    for (const id of list) {
      const value = typeof id === 'string' ? id.trim() : ''
      if (value === '' || seen.has(value)) continue
      seen.add(value)
      out.push(value)
    }
  }
  return out
}

/** Build the `status` payload from injected deps. Exported for tests. */
export async function buildStatus(deps: PanelRpcDeps): Promise<PanelStatus> {
  const cfg = deps.getConfig()
  const ops = deps.getOperators()
  const credentials = await deps.getCredentials()
  const boundSessionId = deps.getBoundSessionId()
  const armed = deps.isArmed()
  const state = deps.getStateInfo()
  const effective = effectiveOperatorsOf(ops)
  return {
    version: deps.getVersion(),
    connection: deps.getConnection(),
    armed,
    mode: cfg.mode,
    domain: cfg.domain,
    pairingMode: armed && ops.paired.length === 0 && ops.config.length === 0 && ops.env.length === 0,
    configured: armed && credentials.appIdConfigured === true && credentials.appSecretConfigured === true && effective.length > 0,
    operators: {
      config: [...ops.config],
      paired: [...ops.paired],
      env: [...ops.env],
      effective,
    },
    credentials: {
      appIdConfigured: credentials.appIdConfigured,
      appSecretConfigured: credentials.appSecretConfigured,
      appIdRef: cfg.appIdRef,
      appSecretRef: cfg.appSecretRef,
      source: credentials.source,
    },
    stateScope: state.scope,
    statePath: state.path,
    boundSessionId,
    lastChatId: deps.getLastChatId(),
    ts: (deps.now ?? Date.now)(),
  }
}

/**
 * Register the panel routes. Called through `ctx.inject(['connection'], …)`
 * in index.ts; a seam-less context or a host without `connection.fetch`
 * returns without registering (the panel shows its connection error state).
 * @param ctx - the connection-scoped context (`ctx.connection` required).
 * @param deps - the live closures already owned by the host half.
 */
export function registerPanelRpc(ctx: {
  connection?: { fetch?: { register?(route: { path: string; methods: string[]; requestBody: string; fetch(request: Request): Promise<Response> }): void } }
  logger?: { warn?(message: string): void }
}, deps: PanelRpcDeps): void {
  const connection = ctx.connection
  if (connection?.fetch?.register === undefined) return
  const warn = (message: string): void => {
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // contained — a missing/broken logger must not break the routes
    }
  }
  const handlers: Record<(typeof PANEL_ENDPOINTS)[number], (payload: unknown) => Promise<unknown>> = {
    status: async (payload) => {
      if (payload !== undefined && !(isRecord(payload) && Object.keys(payload).length === 0)) {
        throw new PanelRpcError('invalid_input', 'status 端点不接受参数')
      }
      return buildStatus(deps)
    },

    unbind: async (payload) => {
      if (payload !== undefined && !(isRecord(payload) && Object.keys(payload).length === 0)) {
        throw new PanelRpcError('invalid_input', 'unbind 端点不接受参数')
      }
      await deps.unbind()
      return { ok: true, status: await buildStatus(deps) }
    },
    reconnect: async (payload) => {
      if (payload !== undefined && !(isRecord(payload) && Object.keys(payload).length === 0)) {
        throw new PanelRpcError('invalid_input', 'reconnect 端点不接受参数')
      }
      const outcome = await deps.reconnect()
      return { ok: true, armed: outcome.armed, detail: outcome.detail, status: await buildStatus(deps) }
    },

    'config/write': async (payload) => {
      if (!isRecord(payload)) {
        throw new PanelRpcError('invalid_input', 'config/write 需要 { key, value }')
      }
      const keys = Object.keys(payload)
      if (keys.length !== 2 || !keys.includes('key') || !keys.includes('value')) {
        throw new PanelRpcError('invalid_input', 'config/write 只接受 { key, value }')
      }
      const { key, value } = payload
      if (typeof key !== 'string' || key.trim() === '') {
        throw new PanelRpcError('invalid_input', 'config/write 需要非空字符串 key')
      }
      // Volatile keys ride the host's live config projection and plaintext
      // secrets ride the credentials service — neither is editable here.
      const rejection = validateConfigWrite(key, value)
      if (rejection !== undefined) throw new PanelRpcError('invalid_input', rejection)
      if (typeof deps.editConfig !== 'function') {
        throw new PanelRpcError('config_editor_unavailable', 'config editor unavailable')
      }
      const entry = deps.getConfigEntry()
      if (entry === undefined || entry === null) {
        throw new PanelRpcError('config_editor_unavailable', 'config entry unavailable')
      }
      await deps.editConfig(entry, current => ({ ...current, [key]: value }))
      return { ok: true, key, value, reload: true }
    },

    upgrade: async (payload) => {
      if (!isRecord(payload)) throw new PanelRpcError('invalid_input', 'upgrade 需要 { action }')
      const keys = Object.keys(payload)
      const { action, target } = payload
      const locale = payload.locale === 'zh' || payload.locale === 'en' ? payload.locale : undefined
      let parsed: { action: 'check'; target?: undefined } | { action: 'run'; target: string }
      if (action === 'check' && keys.every(key => key === 'action' || key === 'locale')) {
        parsed = { action: 'check' }
      } else if (
        action === 'run'
        && keys.every(key => key === 'action' || key === 'target' || key === 'locale')
        && typeof target === 'string' && target.trim() !== ''
      ) {
        parsed = { action: 'run', target: target.trim() }
      } else {
        throw new PanelRpcError('invalid_input', 'upgrade action 必须是 check 或 run + target')
      }
      if (typeof deps.upgrade !== 'function') {
        throw new PanelRpcError('upgrade_unavailable', 'upgrade service unavailable')
      }
      return locale === undefined
        ? deps.upgrade(parsed.action, parsed.target)
        : deps.upgrade(parsed.action, parsed.target, locale)
    },
  }
  for (const endpoint of PANEL_ENDPOINTS) {
    const path = `${PANEL_API_PREFIX}/${endpoint}`
    const method = path.slice('/api/'.length)
    connection.fetch.register({
      path,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request: Request): Promise<Response> {
        if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
          return Response.json({ error: 'unsupported_media_type' }, { status: 415 })
        }
        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return Response.json({ error: 'invalid_json' }, { status: 400 })
        }
        let rpcId: string | undefined = isRecord(raw) && typeof raw.rpcId === 'string' ? raw.rpcId : undefined
        try {
          const envelope = await parseClientRequest(raw, method, warn)
          if (!envelope.success || envelope.data === undefined || envelope.data.method !== method) {
            return Response.json({ error: 'invalid_rpc_envelope' }, { status: 400 })
          }
          // The official schema tolerates a whitespace/empty rpcId; our own
          // fallback does not. Both paths must keep one contract, so the
          // blank gate runs after either parse.
          if (typeof envelope.data.rpcId !== 'string' || envelope.data.rpcId.trim() === '') {
            return Response.json({ error: 'invalid_rpc_envelope' }, { status: 400 })
          }
          rpcId = envelope.data.rpcId
          request.signal.throwIfAborted()
          const value = await handlers[endpoint](envelope.data.payload)
          return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
        } catch (error) {
          return Response.json({
            type: 'server-response',
            rpcId,
            result: { ok: false, error: failureOf(error) },
          })
        }
      },
    })
  }
}
