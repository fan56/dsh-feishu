/**
 * Optional Tier-A `ctx.uiSurface` integration for `dsh-opentui` (`@aiwayds/dsh-ui-protocol` v1).
 *
 * Zero new dependencies, zero secret values ever exposed (only configured
 * booleans and connection/session status metadata), Cordis 4-safe lookup via
 * `ctx.get('uiSurface')` with `try/catch`, and `forPlugin('@aiwayds/dsh-feishu')`.
 *
 * @module ui-surface
 */

export type UiTone = 'base' | 'muted' | 'accent' | 'success' | 'warning' | 'danger' | 'code'

export interface UiDisposable {
  dispose(): void
}

export interface UiActionSpec {
  readonly id: string
  readonly label: string
  readonly tone?: 'primary' | 'ghost' | 'danger'
}

export interface UiStatusSpec {
  readonly id: string
  readonly text: string
  readonly tone?: UiTone
  readonly priority?: number
  readonly align?: 'left' | 'right'
}

export type UiBlockSpec =
  | { readonly type: 'text'; readonly text: string; readonly tone?: UiTone; readonly bold?: boolean }
  | { readonly type: 'kv'; readonly rows: readonly { readonly key: string; readonly value: string; readonly tone?: UiTone }[] }
  | { readonly type: 'tabs'; readonly activeId?: string; readonly tabs: readonly { readonly id: string; readonly title: string; readonly body: readonly UiBlockSpec[] }[] }

export interface UiPanelRegistration {
  readonly id: string
  readonly title: string
  readonly size?: 'medium' | 'large' | 'xlarge' | 'full'
  readonly blocks?: readonly UiBlockSpec[]
  readonly actions?: readonly UiActionSpec[]
  onAction?(actionId: string, payload?: unknown, sessionId?: string): unknown | Promise<unknown>
}

export interface UiSurfaceLike {
  forPlugin?(pluginId: string): UiSurfaceLike
  registerStatus(def: UiStatusSpec): UiDisposable
  registerPanel(def: UiPanelRegistration): UiDisposable
  openPanel(panelId: string, params?: Record<string, unknown>): void
  updatePanel(panelId: string, patch: { title?: string; blocks?: readonly UiBlockSpec[]; actions?: readonly UiActionSpec[] }): void
}

export interface MountedUiSurface {
  readonly active: boolean
  refresh(): void
  openPanel(): void
  dispose(): void
}

/** Secret-free runtime snapshot rendered by the Feishu TUI surface. */
export interface FeishuUiSnapshot {
  version: string
  mode: 'on' | 'off'
  domain: 'feishu' | 'lark'
  armed: boolean
  connectionState: string
  connectionDetail?: string
  boundSessionId?: string
  lastChatId?: string
  operatorCount: number
  credentialsConfigured: boolean
  stateScope: 'shared' | 'isolated'
}

const PLUGIN_NAME = '@aiwayds/dsh-feishu'
const STATUS_ID = 'status'
const PANEL_ID = 'overview'

/** Safely resolve and scope the optional `uiSurface` service (Cordis 4-safe). */
export function resolveUiSurface(ctx: unknown, pluginName: string = PLUGIN_NAME): UiSurfaceLike | undefined {
  if (!ctx || typeof ctx !== 'object') return undefined
  const host = ctx as { get?: (key: string) => unknown; uiSurface?: unknown }
  let candidate: unknown
  if (typeof host.get === 'function') {
    try {
      candidate = host.get('uiSurface')
    } catch {
      candidate = undefined
    }
  }
  if (!candidate) {
    try {
      candidate = host.uiSurface
    } catch {
      candidate = undefined
    }
  }
  if (!candidate || typeof candidate !== 'object') return undefined
  const svc = candidate as Partial<UiSurfaceLike>
  if (
    typeof svc.registerStatus !== 'function' ||
    typeof svc.registerPanel !== 'function' ||
    typeof svc.openPanel !== 'function' ||
    typeof svc.updatePanel !== 'function'
  ) {
    return undefined
  }
  if (typeof svc.forPlugin === 'function') {
    try {
      const scoped = svc.forPlugin(pluginName)
      if (scoped && typeof scoped === 'object') return scoped
    } catch {
      return svc as UiSurfaceLike
    }
  }
  return svc as UiSurfaceLike
}

/** Build the footer status pill spec from the current secret-free Feishu snapshot. */
export function buildFeishuStatusSpec(snap: FeishuUiSnapshot): UiStatusSpec {
  const boundCount = snap.boundSessionId ? 1 : 0
  if (snap.mode === 'off') {
    return { id: STATUS_ID, text: 'Feishu off', tone: 'muted' }
  }
  const online = snap.armed && (snap.connectionState === 'connected' || snap.connectionState === 'online' || snap.connectionState === 'ready')
  const stateLabel = online ? 'online' : snap.armed ? snap.connectionState || 'armed' : 'standby'
  return {
    id: STATUS_ID,
    text: boundCount > 0 ? `Feishu ${stateLabel} · ${boundCount}` : `Feishu ${stateLabel}`,
    tone: online ? 'success' : snap.armed ? 'warning' : 'muted',
  }
}

/** Build declarative `UiBlock[]` for one tab or the tabbed panel body (never includes secrets). */
export function buildFeishuPanelBlocks(snap: FeishuUiSnapshot, tabId?: string): UiBlockSpec[] {
  const bridgeRows = [
    { key: 'Armed', value: snap.armed ? 'yes' : 'no' },
    { key: 'Connection', value: snap.connectionState || 'unknown' },
    { key: 'Bound session', value: snap.boundSessionId ?? '(none)' },
    { key: 'Last chat', value: snap.lastChatId ?? '(none)' },
  ]
  if (snap.connectionDetail) {
    bridgeRows.push({ key: 'Detail', value: snap.connectionDetail })
  }
  const bridgeBody: UiBlockSpec[] = [
    { type: 'kv', rows: bridgeRows },
    {
      type: 'text',
      text: snap.mode === 'off'
        ? 'Feishu bridge is disabled (mode=off).'
        : 'Secret values are never displayed in this surface.',
      tone: 'muted',
    },
  ]

  const configBody: UiBlockSpec[] = [
    {
      type: 'kv',
      rows: [
        { key: 'Version', value: snap.version },
        { key: 'Mode', value: snap.mode },
        { key: 'Domain', value: snap.domain },
        { key: 'Credentials', value: snap.credentialsConfigured ? 'configured' : 'missing' },
        { key: 'Operators', value: String(snap.operatorCount) },
        { key: 'State scope', value: snap.stateScope },
      ],
    },
    {
      type: 'text',
      text: 'Use /feishu-onboard to configure credentials or operators.',
      tone: 'muted',
    },
  ]

  if (tabId === 'bridge') return bridgeBody
  if (tabId === 'config') return configBody
  return [
    {
      type: 'tabs',
      activeId: 'bridge',
      tabs: [
        { id: 'bridge', title: 'Bridge & Sessions', body: bridgeBody },
        { id: 'config', title: 'Config & Status', body: configBody },
      ],
    },
  ]
}

/** Format the secret-free text fallback used by `/feishu status` and `/feishu ui` when inactive. */
export function formatFeishuStatusText(snap: FeishuUiSnapshot): string {
  const lines = [
    `dsh-feishu ${snap.version} (${snap.domain}, mode=${snap.mode})`,
    `armed: ${snap.armed ? 'yes' : 'no'} | connection: ${snap.connectionState || 'unknown'}`,
    `credentials: ${snap.credentialsConfigured ? 'configured' : 'missing'} | operators: ${snap.operatorCount}`,
    `bound session: ${snap.boundSessionId ?? '(none)'} | scope: ${snap.stateScope}`,
  ]
  return lines.join('\n')
}

/**
 * Mount the optional status pill and 2-tab panel onto `ctx.uiSurface`.
 * Returns a no-op handle when no UI surface is present.
 */
export function mountUiSurface(options: { ctx: unknown; getSnapshot: () => FeishuUiSnapshot }): MountedUiSurface {
  const surface = resolveUiSurface(options.ctx, PLUGIN_NAME)
  if (!surface) {
    return {
      active: false,
      refresh() {},
      openPanel() {},
      dispose() {},
    }
  }

  let statusHandle: UiDisposable | undefined
  let panelHandle: UiDisposable | undefined
  let disposed = false

  const pushStatus = (): void => {
    if (disposed) return
    try {
      statusHandle = surface.registerStatus(buildFeishuStatusSpec(options.getSnapshot()))
    } catch {
      // Never break bot runtime over UI rendering.
    }
  }

  const pushPanel = (): void => {
    if (disposed) return
    try {
      surface.updatePanel(PANEL_ID, {
        title: 'Feishu Bridge',
        blocks: buildFeishuPanelBlocks(options.getSnapshot()),
      })
    } catch {
      // Never break bot runtime over UI rendering.
    }
  }

  pushStatus()
  try {
    panelHandle = surface.registerPanel({
      id: PANEL_ID,
      title: 'Feishu Bridge',
      size: 'large',
      blocks: buildFeishuPanelBlocks(options.getSnapshot()),
      actions: [{ id: 'refresh', label: 'Refresh', tone: 'ghost' }],
      onAction: actionId => {
        if (actionId === 'refresh') {
          pushStatus()
          pushPanel()
        }
        return { ok: true }
      },
    })
  } catch {
    panelHandle = undefined
  }

  return {
    active: true,
    refresh() {
      pushStatus()
      pushPanel()
    },
    openPanel() {
      pushStatus()
      pushPanel()
      try {
        surface.openPanel(PANEL_ID)
      } catch {}
    },
    dispose() {
      disposed = true
      try {
        panelHandle?.dispose()
      } catch {}
      try {
        statusHandle?.dispose()
      } catch {}
    },
  }
}
