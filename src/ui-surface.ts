/**
 * Optional Tier-A `ctx.uiSurface` integration for `dsh-opentui`.
 *
 * Zero new dependencies, zero secret values ever exposed (only configured
 * booleans and connection/session status metadata), Cordis 4-safe lookup via
 * `ctx.get('uiSurface')` with `try/catch`, and `forPlugin('@aiwayds/dsh-feishu')`.
 *
 * @module ui-surface
 */

export type UiTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'error' | 'muted'

export interface UiStatusSpec {
  id: string
  text: string
  tone?: UiTone
}

export interface UiActionSpec {
  id: string
  label: string
}

export type UiBlockSpec =
  | { kind: 'text'; text: string; tone?: UiTone }
  | { kind: 'kv'; rows: Array<{ key: string; value: string }> }
  | { kind: 'table'; columns: string[]; rows: string[][] }

export interface UiPanelRegistration {
  id: string
  title: string
  tabs?: Array<{ id: string; label: string }>
  activeTab?: string
  blocks: UiBlockSpec[]
  actions?: UiActionSpec[]
  onTab?: (tabId: string) => void
  onAction?: (actionId: string) => void
}

export interface UiDisposable {
  dispose(): void
}

export interface UiPanelHandle extends UiDisposable {
  update?(next: Partial<UiPanelRegistration>): void
  open?(): void
}

export interface UiSurfaceLike {
  forPlugin?(name: string): UiSurfaceLike
  setStatus?(spec: UiStatusSpec): UiDisposable | undefined
  clearStatus?(id: string): void
  registerPanel?(spec: UiPanelRegistration): UiPanelHandle | undefined
  removePanel?(id: string): void
  openPanel?(id: string): void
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
const TAB_BRIDGE = 'bridge'
const TAB_CONFIG = 'config'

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
  const surface = candidate as UiSurfaceLike
  if (typeof surface.forPlugin === 'function') {
    try {
      return surface.forPlugin(pluginName)
    } catch {
      return surface
    }
  }
  return surface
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
    tone: online ? 'ok' : snap.armed ? 'warn' : 'muted',
  }
}

/** Build declarative blocks for one tab of the Feishu panel (never includes secrets). */
export function buildFeishuPanelBlocks(snap: FeishuUiSnapshot, tabId: string = TAB_BRIDGE): UiBlockSpec[] {
  if (tabId === TAB_CONFIG) {
    return [
      {
        kind: 'kv',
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
        kind: 'text',
        text: 'Use /feishu-onboard to configure credentials or operators.',
        tone: 'muted',
      },
    ]
  }

  const rows = [
    { key: 'Armed', value: snap.armed ? 'yes' : 'no' },
    { key: 'Connection', value: snap.connectionState || 'unknown' },
    { key: 'Bound session', value: snap.boundSessionId ?? '(none)' },
    { key: 'Last chat', value: snap.lastChatId ?? '(none)' },
  ]
  if (snap.connectionDetail) {
    rows.push({ key: 'Detail', value: snap.connectionDetail })
  }
  return [
    { kind: 'kv', rows },
    {
      kind: 'text',
      text: snap.mode === 'off'
        ? 'Feishu bridge is disabled (mode=off).'
        : 'Secret values are never displayed in this surface.',
      tone: 'muted',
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
  if (!surface || (typeof surface.setStatus !== 'function' && typeof surface.registerPanel !== 'function')) {
    return {
      active: false,
      refresh() {},
      openPanel() {},
      dispose() {},
    }
  }

  let activeTab = TAB_BRIDGE
  let statusHandle: UiDisposable | undefined
  let panelHandle: UiPanelHandle | undefined

  const pushStatus = (): void => {
    try {
      if (typeof surface.setStatus === 'function') {
        statusHandle = surface.setStatus(buildFeishuStatusSpec(options.getSnapshot()))
      }
    } catch {
      // Never break bot runtime over UI rendering.
    }
  }

  const pushPanel = (open: boolean = false): void => {
    try {
      const payload: Partial<UiPanelRegistration> = {
        id: PANEL_ID,
        title: 'Feishu Bridge',
        tabs: [
          { id: TAB_BRIDGE, label: 'Bridge & Sessions' },
          { id: TAB_CONFIG, label: 'Config & Status' },
        ],
        activeTab,
        blocks: buildFeishuPanelBlocks(options.getSnapshot(), activeTab),
        actions: [{ id: 'refresh', label: 'Refresh' }],
      }
      if (panelHandle?.update) panelHandle.update(payload)
      if (open) {
        if (panelHandle?.open) panelHandle.open()
        else surface.openPanel?.(PANEL_ID)
      }
    } catch {
      // Never break bot runtime over UI rendering.
    }
  }

  pushStatus()
  if (typeof surface.registerPanel === 'function') {
    try {
      panelHandle = surface.registerPanel({
        id: PANEL_ID,
        title: 'Feishu Bridge',
        tabs: [
          { id: TAB_BRIDGE, label: 'Bridge & Sessions' },
          { id: TAB_CONFIG, label: 'Config & Status' },
        ],
        activeTab,
        blocks: buildFeishuPanelBlocks(options.getSnapshot(), activeTab),
        actions: [{ id: 'refresh', label: 'Refresh' }],
        onTab: tabId => {
          activeTab = tabId === TAB_CONFIG ? TAB_CONFIG : TAB_BRIDGE
          pushPanel(false)
        },
        onAction: actionId => {
          if (actionId === 'refresh') {
            pushStatus()
            pushPanel(false)
          }
        },
      })
    } catch {
      panelHandle = undefined
    }
  }

  return {
    active: true,
    refresh() {
      pushStatus()
      pushPanel(false)
    },
    openPanel() {
      pushStatus()
      pushPanel(true)
    },
    dispose() {
      try {
        panelHandle?.dispose()
      } catch {}
      try {
        statusHandle?.dispose()
      } catch {}
      try {
        if (!panelHandle) surface.removePanel?.(PANEL_ID)
      } catch {}
      try {
        if (!statusHandle) surface.clearStatus?.(STATUS_ID)
      } catch {}
    },
  }
}
