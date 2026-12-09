/**
 * Client (browser) half of `@aiwayds/dsh-feishu` — the plugin settings page
 * (0.20.0).
 *
 * The host half runs the Lark bot and serves three routes at
 * `/api/feishu/{status,unbind,reconnect}` (see src/panel-rpc.ts). This
 * artifact claims the keyed `plugins.row.config` slot under
 * `<package>#<row id>` (`@aiwayds/dsh-feishu#dsh-feishu`, the entry id the
 * bundle patch declares) so the Plugins page grows a "Configure" control for
 * the bot, and renders three sections on it:
 *
 *   1. Runtime card (read-only): armed state, domain, pairing mode, operator
 *      accounting (config/paired/env + effective union), credential presence
 *      per ref, the bound session and last chat. Data loads on first open
 *      and on manual refresh only — never a poll.
 *   2. Live config form: the host projects the nine `.volatile()` keys as a
 *      revision-fenced form (`props.form`); identity keys (mode/domain/
 *      operators/refs) are rendered as read-only rows with a restart badge —
 *      dsh-settings refuses non-volatile writes, so no control exists for
 *      them. When the host hands no form (a pre-0.20 host without volatile
 *      fields), the section degrades to one notice line and the rest of the
 *      page keeps working.
 *   3. Credentials + actions: the Lark app id / secret are written through
 *      the official `ctx.remote.credentials` namespace (never a config
 *      file); unbind and force-reconnect are two confirmed actions.
 *
 * Mount mechanism: the host client-module scan admits this package because
 * package.json declares `dsh.client.platform: "web"` + `exports["./client"]`;
 * the browser module table evaluates this artifact as a CLASSIC script
 * registering a lazy factory with `window.__ModuleLoader__.load`. React is a
 * host singleton (`require('react')`). The shared UI primitives are resolved
 * try-style and every miss degrades to native elements — a missing module
 * must never take the page down.
 */
void (function feishuPanel() {
  /** Package name; also the id this Client artifact registers its factory under. */
  const PACKAGE = '@aiwayds/dsh-feishu'
  /** Sidebar entry id and keyed `main` panel key for the standalone settings page. */
  const PANEL_ID = 'dsh-feishu'
  /** `plugins.row.config` key: `<package name>#<row id>` (bundle patch entry id). */
  const ROW_KEY = `${PACKAGE}#dsh-feishu`
  /** Locale dictionary namespace owned by this page. */
  const NS = 'dshFeishuPanel'
  /** RPC namespace the host half serves (src/panel-rpc.ts PANEL_API_PREFIX). */
  const RPC_NAMESPACE = 'feishu'
  /** Credentials refs this page manages when the row config names none. */
  const DEFAULT_APP_ID_REF = 'DSH_FEISHU_APP_ID'
  const DEFAULT_APP_SECRET_REF = 'DSH_FEISHU_APP_SECRET'

  const loader = globalThis.__ModuleLoader__
  if (loader === undefined) return

  /** Simplified Chinese copy. */
  const zh = {
    summary: '飞书机器人未激活或待配置',
    summaryArmed: '飞书机器人已激活（{domain}）',
    summaryDormant: '飞书机器人未激活（{domain}）',
    sectionRuntime: '运行状态',
    refresh: '刷新',
    refreshing: '读取中…',
    loadFailed: '读取运行状态失败：',
    armedYes: '已激活',
    armedNo: '未激活',
    domain: '域名',
    pairingMode: '配对模式',
    pairingModeOn: '开启（首个私聊者点卡成为管理员）',
    pairingModeOff: '关闭',
    operators: '管理员 open_id 名单',
    operatorsConfig: '配置',
    operatorsPaired: '已配对',
    operatorsEnv: '环境变量',
    operatorsEffective: '生效并集',
    operatorsEmpty: '（空）',
    credentials: '应用凭据',
    credentialSet: '已配置',
    credentialUnset: '未配置',
    credentialSource: '来源',
    boundSession: '绑定会话',
    boundNone: '（未绑定）',
    lastChat: '最近会话',
    modeRow: '模式（mode）',
    domainRow: '域名（domain）',
    operatorsRow: '管理员（operators）',
    refRow: '凭据 ref',
    restartBadge: '需重启生效',
    sectionConfig: '运行参数（可热改）',
    configUnavailable: '宿主未提供可写表单（需重启 dsh 后本插件才有可写字段）。',
    configHint: '改动立即生效，无需重启机器人。',
    saving: '保存中…',
    saved: '已保存',
    saveFailed: '保存失败',
    configStatusIdle: '就绪',
    configStatusInvalid: '有未保存修改',
    configStatusConflict: '已被其他端修改，请重试',
    statusIntervalMs: '状态卡刷新间隔（毫秒）',
    bodySegmentChars: '长文分段阈值（字符）',
    resumeListStyle: '/resume 列表样式',
    btwContextMessages: '/btw 上下文消息数',
    backgroundPush: '后台推送',
    roundButtons: '圆卡快捷按钮',
    toolDetail: '工具参数摘要',
    askRace: '抢答竞速（与桌面端）',
    askRouterTakeover: '接管未补丁 ask-router',
    sectionCredentials: '应用凭据（写入凭据服务，不落配置文件）',
    appIdLabel: 'App ID',
    appSecretLabel: 'App Secret',
    credentialHint: '写入凭据文件的 {ref}；留空表示保持当前值。',
    keySet: '已配置',
    keyUnset: '未配置',
    save: '保存',
    savingKey: '写入中…',
    clear: '清除',
    clearConfirm: '确认清除',
    clearCancel: '取消',
    saveFailed: '写入失败',
    cleared: '已清除',
    sectionActions: '动作',
    unbind: '解绑当前会话',
    unbindConfirm: '确认解绑',
    unbindDone: '已解绑',
    reconnect: '强制重连',
    reconnectConfirm: '确认重连',
    reconnectDone: '重连完成',
    actionFailed: '操作失败：',
    confirmHint: '再次点击以确认',
    on: '开',
    off: '关',
    panel: '飞书机器人',
    navbarEntryRow: '导航栏配置入口',
    stateScopeRow: '运行态作用域',
    configuredYes: '已配置',
    configuredNo: '未配置',
  }

  /** English copy (sentence case). */
  const en = {
    summary: 'Feishu bot is not armed or not configured',
    summaryArmed: 'Feishu bot armed ({domain})',
    summaryDormant: 'Feishu bot not armed ({domain})',
    sectionRuntime: 'Runtime status',
    refresh: 'Refresh',
    refreshing: 'Reading…',
    loadFailed: 'Failed to read runtime status: ',
    armedYes: 'Armed',
    armedNo: 'Not armed',
    domain: 'Domain',
    pairingMode: 'Pairing mode',
    pairingModeOn: 'On (the first DM can claim admin)',
    pairingModeOff: 'Off',
    operators: 'Operator open_ids',
    operatorsConfig: 'Config',
    operatorsPaired: 'Paired',
    operatorsEnv: 'Env',
    operatorsEffective: 'Effective union',
    operatorsEmpty: '(empty)',
    credentials: 'App credentials',
    credentialSet: 'Configured',
    credentialUnset: 'Not configured',
    credentialSource: 'Source',
    boundSession: 'Bound session',
    boundNone: '(none)',
    lastChat: 'Last chat',
    modeRow: 'Mode (mode)',
    domainRow: 'Domain (domain)',
    operatorsRow: 'Operators (operators)',
    refRow: 'Credential refs',
    restartBadge: 'restart required',
    sectionConfig: 'Tunables (hot-applied)',
    configUnavailable: 'The host serves no writable form (restart dsh once so this plugin gains live fields).',
    configHint: 'Changes apply immediately — no restart.',
    saving: 'Saving…',
    saved: 'Saved',
    saveFailed: 'Save failed',
    configStatusIdle: 'Ready',
    configStatusInvalid: 'Unsaved changes',
    configStatusConflict: 'Changed elsewhere, retry',
    statusIntervalMs: 'Status card beat (ms)',
    bodySegmentChars: 'Long-body segment threshold (chars)',
    resumeListStyle: '/resume list style',
    btwContextMessages: '/btw context messages',
    backgroundPush: 'Background push',
    roundButtons: 'Round-card quick actions',
    toolDetail: 'Tool-argument digest',
    askRace: 'Ask race (against the desktop)',
    askRouterTakeover: 'Take over unpatched ask-router',
    sectionCredentials: 'App credentials (written to the credential service, never a config file)',
    appIdLabel: 'App ID',
    appSecretLabel: 'App Secret',
    credentialHint: 'Written to the credential file as {ref}; leave empty to keep the current value.',
    keySet: 'Configured',
    keyUnset: 'Not configured',
    save: 'Save',
    savingKey: 'Writing…',
    clear: 'Clear',
    clearConfirm: 'Confirm clear',
    clearCancel: 'Cancel',
    saveFailed: 'Write failed',
    cleared: 'Cleared',
    sectionActions: 'Actions',
    unbind: 'Unbind the current session',
    unbindConfirm: 'Confirm unbind',
    unbindDone: 'Unbound',
    reconnect: 'Force reconnect',
    reconnectConfirm: 'Confirm reconnect',
    reconnectDone: 'Reconnected',
    actionFailed: 'Action failed: ',
    confirmHint: 'Click again to confirm',
    on: 'On',
    off: 'Off',
    panel: 'Feishu Bot',
    navbarEntryRow: 'Navbar config entry',
    stateScopeRow: 'State scope',
    configuredYes: 'Configured',
    configuredNo: 'Not configured',
  }

  /** Scoped stylesheet; text/borders read host theme tokens. */
  const CSS = `
.fsr-page{display:flex;flex-direction:column;gap:16px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.fsr-card{border:1px solid var(--dsw-alias-border-secondary,rgba(0,0,0,.1));border-radius:8px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;background:transparent}
.fsr-title{margin:0;font-size:13px;font-weight:600}
.fsr-grid{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;align-items:baseline}
.fsr-dt{color:var(--dsw-alias-label-tertiary)}
.fsr-dd{margin:0;word-break:break-all}
.fsr-list{margin:2px 0 0;padding-left:16px}
.fsr-badge{display:inline-block;margin-left:8px;padding:0 6px;border-radius:4px;font-size:11px;line-height:18px;border:1px solid var(--dsw-alias-border-secondary,rgba(0,0,0,.15));color:var(--dsw-alias-label-tertiary)}
.fsr-ok{color:#0a7d33}
.fsr-no{color:var(--dsw-alias-label-tertiary)}
.fsr-err{color:#c5303c;white-space:pre-wrap}
.fsr-status{margin:0;color:var(--dsw-alias-label-tertiary)}
.fsr-row{display:flex;flex-direction:column;gap:4px;padding:6px 0;border-top:1px solid var(--dsw-alias-border-secondary,rgba(0,0,0,.08))}
.fsr-row:first-of-type{border-top:none}
.fsr-label{font-weight:600}
.fsr-hint{color:var(--dsw-alias-label-tertiary);font-size:12px}
.fsr-field{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.fsr-input{flex:1;min-width:180px;padding:4px 8px;border:1px solid var(--dsw-alias-border-secondary,rgba(0,0,0,.15));border-radius:6px;font:inherit;color:inherit;background:transparent}
.fsr-select{padding:4px 8px;border:1px solid var(--dsw-alias-border-secondary,rgba(0,0,0,.15));border-radius:6px;font:inherit;color:inherit;background:transparent}
.fsr-btn{padding:4px 12px;border:1px solid var(--dsw-alias-border-secondary,rgba(0,0,0,.15));border-radius:6px;font:inherit;cursor:pointer;color:inherit;background:transparent}
.fsr-btn[disabled]{opacity:.5;cursor:default}
.fsr-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff}
.fsr-actions{display:flex;gap:10px;flex-wrap:wrap}
.fsr-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
`;

  /** Format one {placeholders} template with positional args. */
  function formatOf(template, args) {
    let out = String(template)
    for (const [key, value] of Object.entries(args ?? {})) {
      out = out.replaceAll(`{${key}}`, String(value))
    }
    return out
  }

  /**
   * Resolve the shared primitives module, or `undefined` when the host's web
   * client no longer serves the id. A throwing require must never escape the
   * factory, so the page degrades to native controls instead.
   */
  function tryRequirePrimitives(require) {
    try {
      const mod = require('@deepseek-ai/dsh-client-ui-primitives')
      return mod ?? undefined
    } catch {
      return undefined
    }
  }

  /** One error message out of anything thrown. */
  function messageOf(error) {
    if (error === undefined || error === null) return ''
    if (typeof error === 'object' && typeof error.message === 'string') return error.message
    return String(error)
  }

  /** The credentials namespace, or a refusal a reader can act on. */
  function credentialsSeam(ctx) {
    const seam = ctx.remote === undefined ? undefined : ctx.remote.credentials
    if (seam === undefined ||
        typeof seam.describe !== 'function' ||
        typeof seam.set !== 'function' ||
        typeof seam.unset !== 'function') {
      throw new Error('ctx.remote.credentials is unavailable in this deployment')
    }
    return seam
  }

  /** A Remote refusal arrives as `{ok:false}` or as a throw; both raise. */
  function unwrap(result, method) {
    if (result === undefined || result === null || result.ok === undefined || result.ok === true) return result
    const message = messageOf(result.error) || `${method} was refused`
    throw new Error(message)
  }

  /** Read whether one reference currently holds a value (booleans only). */
  async function readCredential(ctx, ref) {
    const response = unwrap(await credentialsSeam(ctx).describe([ref]), 'credentials.describe')
    const view = response === undefined || response.value === undefined ? undefined : response.value[ref]
    return {
      configured: view !== undefined && view.configured === true,
      writable: !(view !== undefined && view.writable === false),
    }
  }

  const loader_ = loader
  loader_.load({
    id: PACKAGE,
    factory(require) {
      const React = require('react')
      const h = React.createElement
      const { useState, useEffect, useRef, useCallback } = React
      const primitives = tryRequirePrimitives(require)
      const Button = primitives !== undefined && typeof primitives.Button === 'function' ? primitives.Button : undefined
      const SettingsSecretField = primitives !== undefined && typeof primitives.SettingsSecretField === 'function' ? primitives.SettingsSecretField : undefined

      /** Native fallbacks with the same call contract the primitives expose. */
      const FallbackButton = ({ children, onClick, disabled, variant, ...rest }) =>
        h('button', {
          className: `fsr-btn${variant === 'primary' ? ' fsr-btn-primary' : ''}`,
          onClick,
          disabled: disabled === true,
          type: 'button',
          ...rest,
        }, children)
      const NativeSecret = ({ id, label, hint, disabled, text, onEdit, stateLabel }) =>
        h('div', { className: 'fsr-row' },
          h('label', { className: 'fsr-label', htmlFor: id }, label,
            stateLabel === undefined ? null : h('span', { className: 'fsr-hint' }, ` — ${stateLabel}`)),
          hint === undefined ? null : h('span', { className: 'fsr-hint' }, hint),
          h('input', {
            id,
            className: 'fsr-input',
            type: 'password',
            value: text,
            disabled: disabled === true,
            autoComplete: 'off',
            onChange: (event) => onEdit(event.currentTarget.value),
          }))

      /**
       * The runtime card: one status fetch on mount + manual refresh, never
       * a poll. A failed fetch keeps the rest of the page alive.
       */
      function RuntimeCard({ t, rpc }) {
        const [status, setStatus] = useState(null)
        const [phase, setPhase] = useState('loading')
        const [failure, setFailure] = useState('')
        const seqRef = useRef(0)
        const load = useCallback(async () => {
          const seq = ++seqRef.current
          setPhase((prev) => (prev === 'ready' ? 'ready' : 'loading'))
          try {
            const next = await rpc('status')
            if (seqRef.current !== seq) return
            setStatus(next)
            setFailure('')
            setPhase('ready')
          } catch (error) {
            if (seqRef.current !== seq) return
            setFailure(messageOf(error))
            setPhase('failed')
          }
        }, [rpc])
        useEffect(() => { void load() }, [load])
        if (phase === 'loading') {
          return h('section', { className: 'fsr-card' },
            h('h4', { className: 'fsr-title' }, t('sectionRuntime')),
            h('p', { className: 'fsr-status' }, t('refreshing')))
        }
        if (phase === 'failed' && status === null) {
          return h('section', { className: 'fsr-card' },
            h('h4', { className: 'fsr-title' }, t('sectionRuntime')),
            h('p', { className: 'fsr-err' }, `${t('loadFailed')}${failure}`),
            h('div', null, h(Button ?? FallbackButton, { onClick: () => void load() }, t('refresh'))))
        }
        const ops = status === null || typeof status !== 'object' ? null : status.operators
        const creds = status === null || typeof status !== 'object' ? null : status.credentials
        return h('section', { className: 'fsr-card' },
          h('h4', { className: 'fsr-title' }, t('sectionRuntime'),
            h(Button ?? FallbackButton, { onClick: () => void load(), style: { marginLeft: '8px' } }, t('refresh'))),
          phase === 'failed' ? h('p', { className: 'fsr-err' }, `${t('loadFailed')}${failure}`) : null,
          status === null ? null : h('div', { className: 'fsr-grid' },
            h('span', { className: 'fsr-dt' }, t('armedYes') === '已激活' ? 'armed' : 'armed'),
            h('span', { className: 'fsr-dd' }, status.armed === true
              ? h('span', { className: 'fsr-ok' }, t('armedYes'))
              : h('span', { className: 'fsr-no' }, t('armedNo'))),
            h('span', { className: 'fsr-dt' }, t('domain')),
            h('span', { className: 'fsr-dd' }, String(status.domain)),
            h('span', { className: 'fsr-dt' }, t('pairingMode')),
            h('span', { className: 'fsr-dd' }, status.pairingMode === true ? t('pairingModeOn') : t('pairingModeOff')),
            h('span', { className: 'fsr-dt' }, 'configured'),
            h('span', { className: 'fsr-dd' }, status.configured === true
              ? h('span', { className: 'fsr-ok' }, t('configuredYes'))
              : h('span', { className: 'fsr-no' }, t('configuredNo'))),
            h('span', { className: 'fsr-dt' }, t('stateScopeRow')),
            h('span', { className: 'fsr-dd' }, String(status.stateScope)),
            h('span', { className: 'fsr-dt' }, 'statePath'),
            h('span', { className: 'fsr-dd fsr-code' }, String(status.statePath)),
            ops === null ? null : [
              h('span', { className: 'fsr-dt', key: 'ops-dt' }, t('operators')),
              h('dd', { className: 'fsr-dd', key: 'ops-dd' },
                h('div', null, `${t('operatorsConfig')}: ${ops.config.length}`),
                h('div', null, `${t('operatorsPaired')}: ${ops.paired.length}`),
                h('div', null, `${t('operatorsEnv')}: ${ops.env.length}`),
                h('div', null, `${t('operatorsEffective')}: ${ops.effective.length}`),
                ops.effective.length === 0
                  ? h('div', { className: 'fsr-hint' }, t('operatorsEmpty'))
                  : h('ul', { className: 'fsr-list' }, ops.effective.map((id) => h('li', { key: id, className: 'fsr-code' }, id)))),
            ],
            creds === null ? null : [
              h('span', { className: 'fsr-dt', key: 'cred-dt' }, t('credentials')),
              h('dd', { className: 'fsr-dd', key: 'cred-dd' },
                h('div', null,
                  `${t('appIdLabel')} (${creds.appIdRef}): `,
                  creds.appIdConfigured === true
                    ? h('span', { className: 'fsr-ok' }, t('credentialSet'))
                    : h('span', { className: 'fsr-no' }, t('credentialUnset'))),
                h('div', null,
                  `${t('appSecretLabel')} (${creds.appSecretRef}): `,
                  creds.appSecretConfigured === true
                    ? h('span', { className: 'fsr-ok' }, t('credentialSet'))
                    : h('span', { className: 'fsr-no' }, t('credentialUnset'))),
                h('div', { className: 'fsr-hint' }, `${t('credentialSource')}: ${String(creds.source)}`)),
            ],
            h('span', { className: 'fsr-dt' }, t('boundSession')),
            h('span', { className: 'fsr-dd fsr-code' }, status.boundSessionId === undefined || status.boundSessionId === null ? t('boundNone') : String(status.boundSessionId)),
            h('span', { className: 'fsr-dt' }, t('lastChat')),
            h('span', { className: 'fsr-dd fsr-code' }, status.lastChatId === undefined || status.lastChatId === null ? t('boundNone') : String(status.lastChatId))))
      }

      /** One read-only identity row with the restart badge. */
      function ReadOnlyRow({ t, label, value }) {
        return h('div', { className: 'fsr-row' },
          h('span', { className: 'fsr-label' }, label, h('span', { className: 'fsr-badge' }, t('restartBadge'))),
          h('code', { className: 'fsr-code' }, value))
      }

      /**
       * The live config form over `props.form`. Rendered only when the host
       * serves a form; identity keys stay read-only regardless.
       */
      function ConfigForm({ t, form }) {
        const [phase, setPhase] = useState('idle')
        const [failure, setFailure] = useState('')
        const value = form !== undefined && form.state !== undefined ? form.state.value ?? {} : {}
        const revision = form !== undefined && form.state !== undefined ? form.state.revision : undefined
        const mutate = (key, next) => {
          setPhase('saving')
          setFailure('')
          void (async () => {
            try {
              const ok = await form.mutate([{ op: 'set', path: [key], value: next }], revision)
              if (ok === false) {
                setPhase('conflict')
                return
              }
              setPhase('saved')
            } catch (error) {
              setPhase('failed')
              setFailure(messageOf(error))
            }
          })()
        }
        const numberField = (key, label, min, max, step) => h('div', { className: 'fsr-row', key },
          h('span', { className: 'fsr-label' }, label),
          h('div', { className: 'fsr-field' },
            h('input', {
              className: 'fsr-input',
              type: 'number',
              min,
              max,
              step: step ?? 1,
              value: String(value[key] ?? ''),
              onChange: (event) => {
                const parsed = Number(event.currentTarget.value)
                if (Number.isFinite(parsed)) mutate(key, parsed)
              },
            }),
            phase === 'saving' ? h('span', { className: 'fsr-hint' }, t('saving')) : null,
            phase === 'failed' ? h('span', { className: 'fsr-err' }, `${t('saveFailed')}: ${failure}`) : null,
            phase === 'conflict' ? h('span', { className: 'fsr-err' }, t('configStatusConflict')) : null,
            phase === 'saved' ? h('span', { className: 'fsr-ok' }, t('saved')) : null))
        const enumField = (key, label, choices) => h('div', { className: 'fsr-row', key },
          h('span', { className: 'fsr-label' }, label),
          h('div', { className: 'fsr-field' },
            h('select', {
              className: 'fsr-select',
              value: String(value[key] ?? choices[0]),
              onChange: (event) => mutate(key, event.currentTarget.value),
            }, choices.map((choice) => h('option', { key: choice, value: choice }, choice))),
            phase === 'saving' ? h('span', { className: 'fsr-hint' }, t('saving')) : null))
        const boolField = (key, label) => h('div', { className: 'fsr-row', key },
          h('span', { className: 'fsr-label' }, label),
          h('div', { className: 'fsr-field' },
            h(Button ?? FallbackButton, {
              variant: 'primary',
              onClick: () => mutate(key, value[key] !== true),
            }, value[key] === true ? t('on') : t('off'))))
        return h('section', { className: 'fsr-card' },
          h('h4', { className: 'fsr-title' }, t('sectionConfig')),
          h('p', { className: 'fsr-status' }, t('configHint')),
          enumField('navbarEntry', t('navbarEntryRow'), ['auto', 'show', 'hide']),
          numberField('statusIntervalMs', t('statusIntervalMs'), 5000, 600000),
          numberField('bodySegmentChars', t('bodySegmentChars'), 500, 30000),
          enumField('resumeListStyle', t('resumeListStyle'), ['auto', 'table', 'list']),
          numberField('btwContextMessages', t('btwContextMessages'), 0, 50),
          enumField('backgroundPush', t('backgroundPush'), ['off', 'cron', 'all']),
          enumField('roundButtons', t('roundButtons'), ['on', 'off']),
          enumField('toolDetail', t('toolDetail'), ['off', 'brief', 'full']),
          boolField('askRace', t('askRace')),
          boolField('askRouterTakeover', t('askRouterTakeover')))
      }

      /** One credential field + save/clear with confirmation. */
      function CredentialField({ t, refName, label, actions }) {
        const [state, setState] = useState({ loaded: false, configured: false, writable: true })
        const [draft, setDraft] = useState('')
        const [phase, setPhase] = useState('idle')
        const [failure, setFailure] = useState('')
        const [confirming, setConfirming] = useState(false)
        const load = useCallback(async () => {
          try {
            const next = await actions.describe(refName)
            setState({ loaded: true, configured: next.configured, writable: next.writable })
          } catch (error) {
            setState({ loaded: false, configured: false, writable: false })
            setFailure(messageOf(error))
          }
        }, [actions, refName])
        useEffect(() => { void load() }, [load])
        const busy = phase === 'saving' || phase === 'clearing'
        const save = async () => {
          if (draft.trim() === '') return
          setPhase('saving')
          setFailure('')
          try {
            await actions.setKey(refName, draft.trim())
            setDraft('')
            setPhase('saved')
          } catch (error) {
            setPhase('failed')
            setFailure(messageOf(error))
          }
          await load()
        }
        const clear = async () => {
          setPhase('clearing')
          setFailure('')
          try {
            await actions.clearKey(refName)
            setPhase('cleared')
            setConfirming(false)
          } catch (error) {
            setPhase('failed')
            setFailure(messageOf(error))
          }
          await load()
        }
        const stateLabel = state.loaded ? (state.configured ? t('keySet') : t('keyUnset')) : ''
        const controls = [SettingsSecretField !== undefined
          ? h(SettingsSecretField, {
            key: 'field',
            id: `feishu-cred-${refName}`,
            label,
            hint: formatOf(t('credentialHint'), { ref: refName }),
            disabled: busy || state.loaded && !state.writable,
            text: draft,
            configured: state.configured,
            stateLabel,
            onEdit: (text) => { setDraft(text); if (!busy) { setPhase('idle'); setFailure('') } },
          })
          : h(NativeSecret, {
            key: 'field',
            id: `feishu-cred-${refName}`,
            label,
            hint: formatOf(t('credentialHint'), { ref: refName }),
            disabled: busy || state.loaded && !state.writable,
            text: draft,
            onEdit: (text) => { setDraft(text); if (!busy) { setPhase('idle'); setFailure('') } },
            stateLabel,
          })]
        controls.push(h('div', { key: 'controls', className: 'fsr-field' },
          h(Button ?? FallbackButton, { variant: 'primary', disabled: busy || draft.trim() === '', onClick: () => void save() },
            phase === 'saving' ? t('savingKey') : t('save')),
          state.configured && state.writable ? (confirming
            ? [
                h(Button ?? FallbackButton, { key: 'confirm', disabled: busy, onClick: () => void clear() }, t('clearConfirm')),
                h(Button ?? FallbackButton, { key: 'cancel', disabled: busy, onClick: () => setConfirming(false) }, t('clearCancel')),
              ]
            : h(Button ?? FallbackButton, { key: 'ask', disabled: busy, onClick: () => setConfirming(true) }, t('clear')))
          : null,
          phase === 'saved' ? h('span', { className: 'fsr-ok', key: 'saved' }, t('saved')) : null,
          phase === 'cleared' ? h('span', { className: 'fsr-ok', key: 'cleared' }, t('cleared')) : null,
          phase === 'failed' ? h('span', { className: 'fsr-err', key: 'failed' }, `${t('saveFailed')}: ${failure}`) : null))
        return h('div', { className: 'fsr-row' }, ...controls)
      }

      /** The unbind / reconnect actions row, each with a confirmation click. */
      function ActionRow({ t, rpc, onDone }) {
        const [confirming, setConfirming] = useState(null)
        const [busy, setBusy] = useState(false)
        const [notice, setNotice] = useState(null)
        const run = async (endpoint, doneText) => {
          setBusy(true)
          setNotice(null)
          try {
            await rpc(endpoint)
            setNotice({ ok: true, text: doneText })
            setConfirming(null)
            if (onDone !== undefined) onDone()
          } catch (error) {
            setNotice({ ok: false, text: `${t('actionFailed')}${messageOf(error)}` })
          } finally {
            setBusy(false)
          }
        }
        const one = (key, label, confirmLabel, doneText) => confirming === key
          ? [
              h(Button ?? FallbackButton, { key: `${key}-yes`, variant: 'primary', disabled: busy, onClick: () => void run(key, doneText) }, confirmLabel),
              h(Button ?? FallbackButton, { key: `${key}-no`, disabled: busy, onClick: () => setConfirming(null) }, t('clearCancel')),
            ]
          : h(Button ?? FallbackButton, { key, disabled: busy, onClick: () => setConfirming(key) }, label)
        return h('div', { className: 'fsr-actions' },
          one('unbind', t('unbind'), t('unbindConfirm'), t('unbindDone')),
          one('reconnect', t('reconnect'), t('reconnectConfirm'), t('reconnectDone')),
          confirming !== null ? h('span', { className: 'fsr-hint' }, t('confirmHint')) : null,
          notice === null
            ? null
            : h('span', { className: notice.ok ? 'fsr-ok' : 'fsr-err', role: 'status' }, notice.text))
      }

      /**
       * The row page. `view === 'summary'` returns ONE STRING (the plugin
       * list subtitle); `view === 'page'` renders the three sections. A
       * missing form degrades the config section without throwing — a throw
       * here blanks the whole plugin page.
       */
      function RowPage(props) {
        const tBound = typeof props.t === 'function' ? props.t : (key) => key
        if (props.view === 'summary') {
          return tBound('summary')
        }
        // The slot's `inject()` result is spread ONTO props by the host (the
        // anysearch/orchestrator precedent: `props.describe`, `props.setKey`),
        // not delivered as a nested `actions` object.
        const rpc = typeof props.rpc === 'function' ? props.rpc : undefined
        const actions = typeof props.describe === 'function'
          ? { describe: props.describe, setKey: props.setKey, clearKey: props.clearKey }
          : undefined
        const form = props.form
        const formValue = form !== undefined && form.state !== undefined ? form.state.value ?? {} : {}
        const identity = form !== undefined && form.state !== undefined
        return h('div', { className: 'fsr-page' },
          identity === true
            ? [
                h(ReadOnlyRow, { key: 'ro-mode', t: tBound, label: tBound('modeRow'), value: String(formValue.mode ?? 'on') }),
                h(ReadOnlyRow, { key: 'ro-domain', t: tBound, label: tBound('domainRow'), value: String(formValue.domain ?? 'feishu') }),
                h(ReadOnlyRow, { key: 'ro-state-scope', t: tBound, label: tBound('stateScopeRow'), value: String(formValue.stateScope ?? 'shared') }),
                h(ReadOnlyRow, { key: 'ro-operators', t: tBound, label: tBound('operatorsRow'), value: Array.isArray(formValue.operators) ? formValue.operators.join(', ') : String(formValue.operators ?? '') }),
                h(ReadOnlyRow, { key: 'ro-refs', t: tBound, label: tBound('refRow'), value: `${formValue.appIdRef ?? DEFAULT_APP_ID_REF} / ${formValue.appSecretRef ?? DEFAULT_APP_SECRET_REF}` }),
              ]
            : null,
          rpc !== undefined ? h(RuntimeCard, { t: tBound, rpc }) : null,
          form === undefined
            ? h('p', { className: 'fsr-status' }, tBound('configUnavailable'))
            : h(ConfigForm, { t: tBound, form }),
          actions !== undefined && actions.describe !== undefined
            ? h('section', { className: 'fsr-card' },
                h('h4', { className: 'fsr-title' }, tBound('sectionCredentials')),
                h(CredentialField, { t: tBound, refName: String(formValue.appIdRef ?? DEFAULT_APP_ID_REF), label: tBound('appIdLabel'), actions }),
                h(CredentialField, { t: tBound, refName: String(formValue.appSecretRef ?? DEFAULT_APP_SECRET_REF), label: tBound('appSecretLabel'), actions }))
            : null,
          rpc !== undefined
            ? h('section', { className: 'fsr-card' },
                h('h4', { className: 'fsr-title' }, tBound('sectionActions')),
                h(ActionRow, { t: tBound, rpc }))
            : null)
      }

      /**
       * Sidebar glyph for the standalone page entry: a primitives icon when
       * one is served, otherwise an inline chat bubble at the requested edge.
       */
      function PanelIcon({ size }) {
        const edge = typeof size === 'number' && Number.isFinite(size) ? size : 20
        const Icon = primitives === undefined
          ? undefined
          : (primitives.IconFeishu ?? primitives.IconChat ?? primitives.IconMessage)
        if (typeof Icon === 'function') return h(Icon, { size: edge })
        return h('svg', {
          width: edge,
          height: edge,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
          h('path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }),
          h('path', { d: 'M8 10h.01M12 10h.01M16 10h.01' }))
      }

      /**
       * Occupant for the keyed `main` slot. `props.formSource` is a
       * ConfigForm-like (`getSnapshot`/`subscribe`/`mutate`) projected by the
       * host's `inject()`. Subscribe to it and hand RowPage the same
       * `{ state, mutate }` shape the Plugins page builds. Without a source,
       * pass `form: undefined` so RowPage's existing configUnavailable
       * fallback renders — never a throw.
       */
      function PanelPage(props) {
        const formSource = props.formSource
        const [snapshot, setSnapshot] = useState(() => {
          if (formSource === undefined || typeof formSource.getSnapshot !== 'function') return undefined
          try { return formSource.getSnapshot() } catch { return undefined }
        })
        useEffect(() => {
          if (formSource === undefined || typeof formSource.subscribe !== 'function') {
            setSnapshot(undefined)
            return undefined
          }
          setSnapshot(formSource.getSnapshot())
          return formSource.subscribe(() => setSnapshot(formSource.getSnapshot()))
        }, [formSource])
        const form = formSource === undefined || snapshot === undefined
          ? undefined
          : { state: snapshot, mutate: (ops, revision) => formSource.mutate(ops, revision) }
        return RowPage({ ...props, form, view: 'page' })
      }

      /** Required browser services. */
      const inject = ['slots', 'locale', 'remote', 'remote.credentials', 'connection', 'configForms']

      /** Register the row page, its dictionaries and its stylesheet. */
      function apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${PACKAGE}: dictionaries`)
        ctx.effect(() => {
          const doc = globalThis.document
          if (doc === undefined) return
          const style = doc.createElement('style')
          style.dataset.plugin = PACKAGE
          style.textContent = CSS
          doc.head.append(style)
          return () => { style.remove() }
        }, `${PACKAGE}: panel style`)
        const rpc = async (endpoint) => {
          const connection = ctx.connection
          if (connection === undefined || typeof connection.rpc?.call !== 'function') {
            throw new Error('ctx.connection.rpc is unavailable in this deployment')
          }
          const result = await connection.rpc.call('/api', `${RPC_NAMESPACE}/${endpoint}`, {})
          if (result === undefined || result === null || result.ok === undefined || result.ok === false) {
            throw new Error(messageOf(result === undefined || result === null ? undefined : result.error) || `${endpoint} was refused`)
          }
          return result.value
        }
        const actions = {
          t,
          rpc,
          describe: (ref) => readCredential(ctx, ref),
          setKey: async (ref, value) => {
            unwrap(await credentialsSeam(ctx).set(ref, value), 'credentials.set')
          },
          clearKey: async (ref) => {
            unwrap(await credentialsSeam(ctx).unset(ref), 'credentials.unset')
          },
        }
        // `slots.inject` rather than a bare `register`: the Plugins page
        // declares `plugins.row.config` when it mounts, which can follow
        // this activation.
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
          inject: () => actions,
        }, RowPage))

        // Standalone settings page: the host projects this plugin's ConfigForm
        // through `configForms`. A pre-0.20 host without the service yields
        // `undefined`; RowPage then renders its configUnavailable fallback.
        let formSource
        try {
          formSource = ctx.configForms === undefined ? undefined : ctx.configForms.get('dsh-feishu')
        } catch {
          formSource = undefined
        }
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ ...actions, formSource }),
        }, PanelPage))

        // Navbar entry: ONE decision, frozen for this apply lifecycle, no poll.
        // 'show' registers; 'hide' never does; 'auto' registers only while the
        // bot is not fully configured; a failed status read fails open.
        void (async () => {
          let register = true
          try {
            const status = await rpc('status')
            let navbarEntry = 'auto'
            try {
              navbarEntry = formSource?.getSnapshot?.()?.value?.navbarEntry ?? 'auto'
            } catch {
              navbarEntry = 'auto'
            }
            if (navbarEntry === 'show') register = true
            else if (navbarEntry === 'hide') register = false
            else register = status?.configured !== true
          } catch {
            register = true
          }
          if (!register) return
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 20,
            label: () => t('panel'),
            locale: NS,
          }, PanelIcon))
        })().catch(() => {})
      }

      return { inject, apply }
    },
  })
})()
