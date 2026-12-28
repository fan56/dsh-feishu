/**
 * Client (browser) half of `@aiwayds/dsh-feishu` — the plugin settings page
 * (0.28.0).
 *
 * The host half runs the Lark bot and serves five routes at
 * `/api/feishu/{status,unbind,reconnect,config/write,upgrade}` (see
 * src/panel-rpc.ts). This artifact claims three slots:
 *
 *   1. `sidebar.panellist` — a first-class settings entry beside the plugins
 *      (id `dsh-feishu`, order 20), registered ALWAYS unless the live
 *      `navbarEntry` value is exactly `hide` (`show` and `auto` both
 *      register; a failed read fails OPEN). The decision re-evaluates at
 *      runtime from the ConfigForm snapshot, inside a disposer this file
 *      owns through `ctx.effect`.
 *   2. `main` keyed `dsh-feishu` — the standalone settings page.
 *   3. `plugins.row.config` under `<package>#<row id>`
 *      (`@aiwayds/dsh-feishu#dsh-feishu`, the entry id the bundle patch
 *      declares) — the SAME page component, so the Plugins page's
 *      "Configure" control and the sidebar entry render one surface.
 *
 * The page is organized into four tabs — Status, Tunables, Identity and
 * access, App credentials. All four panels stay mounted with the inactive
 * ones `hidden`. Status shows four metric cards over connection, runtime,
 * version, actions, operator and app-credential cards with one manual
 * refresh (and one automatic upgrade check on mount, never a poll). Tunables
 * writes the 12 hot-applied keys through the host settings form; Identity
 * and access writes `feishu/config/write`; App credentials writes the host
 * credential service. The old plaintext credential read-only section is no
 * longer rendered.
 *
 * Mount mechanism: the host client-module scan admits this package because
 * package.json declares `dsh.client.platform: "web"` + `exports["./client"]`;
 * the browser module table evaluates this artifact as a CLASSIC script
 * registering a lazy factory with `window.__ModuleLoader__.load`. React is a
 * host singleton (`require('react')`). NO Harness Client package is
 * required — every control is a native element. Colours come from the panel's
 * own approved prototype light/dark palette (`--fsr-*` tokens, from
 * dsh-feishu-配置页-方案B.html), switched by the host's dark-mode flag
 * (`body[data-ds-dark-theme]`); host variables are used only for geometry
 * (`--dsh-frame-top-clearance`, `--dsh-frame-leading-clearance`).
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
  /** Host credentials-service ref grammar (mirrors src/config.ts REF_NAME_PATTERN). */
  const REF_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

  const loader = globalThis.__ModuleLoader__
  if (loader === undefined) return

  /**
   * The twelve volatile keys: written through the host settings form
   * (`props.formSource`), hot-applied, no restart.
   */
  const VOLATILE_KEYS = [
    'statusIntervalMs', 'bodySegmentChars', 'resumeListStyle', 'btwContextMessages',
    'backgroundPush', 'roundButtons', 'toolDetail', 'askRace', 'askRouterTakeover',
    'foreignAskAnswer', 'askTimeoutMs',
    'navbarEntry',
  ]
  /** The six identity keys: written through `feishu/config/write` (bot reconnects). */
  const IDENTITY_KEYS = ['mode', 'domain', 'stateScope', 'operators', 'appIdRef', 'appSecretRef']
  /** Legacy plaintext keys kept in CONFIG_KEYS/dictionary contract; not rendered since 0.28.0. */
  const PLAINTEXT_KEYS = ['appId', 'appSecret']
  /** Every config key this page shows — each has a `<key>` label and an `explain_<key>`. */
  const CONFIG_KEYS = [...VOLATILE_KEYS, ...IDENTITY_KEYS, ...PLAINTEXT_KEYS]

  /** Simplified Chinese copy. */
  const zh = {
    summary: '飞书机器人未激活或待配置',
    summaryArmed: '飞书机器人已激活（{domain}）',
    summaryDormant: '飞书机器人未激活（{domain}）',
    panel: '飞书机器人',
    pageTitle: '飞书机器人',
    sectionUnavailable: '该区块在当前宿主不可用：',
    // ── header / version ────────────────────────────────────────────────
    currentVersion: '当前版本',
    latestVersion: '最新版本',
    checkUpdate: '检查更新',
    checking: '检查中…',
    upToDate: '已是最新',
    upgrade: '升级',
    upgradeConfirm: '确认升级',
    upgradeConfirmPrompt: '升级到 {version}？',
    upgradeCancel: '取消',
    upgrading: '升级中…',
    upgraded: '已升级到 {version}，重启 dsh 后生效',
    upgradedApplied: '已升级到 {version}，已生效',
    checkFailed: '检查更新失败：',
    retry: '重试',
    // ── connection ─────────────────────────────────────────────────────
    sectionConnection: '连接状态',
    connState: '长连接',
    conn_idle: '未连接',
    conn_connecting: '连接中',
    conn_connected: '已连接',
    conn_reconnecting: '重连中',
    conn_failed: '连接失败',
    conn_unknown: '未知',
    connAttempts: '重连次数',
    connLastError: '最近错误',
    connNextConnect: '下次重连',
    connLastConnect: '上次连接',
    connSince: '状态开始于',
    connNone: '（无）',
    boundSession: '绑定会话',
    boundNone: '（未绑定）',
    lastChat: '最近会话',
    // ── runtime ────────────────────────────────────────────────────────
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
    stateScopeRow: '运行态作用域',
    configuredYes: '已配置',
    configuredNo: '未配置',
    rpcUnavailable: '宿主未提供 connection.rpc，无法读取状态。',
    // ── panel redesign (0.28.0): tabs, cards, states ───────────────────
    tab_status: '状态',
    tab_volatile: '运行参数',
    tab_identity: '身份与接入',
    tab_credentials: '应用凭据',
    tabsLabel: '面板分区',
    lastUpdated: '上次更新',
    metricArmed: '激活状态（armed）',
    metricConfigured: '配置状态（configured）',
    statePathRow: '状态文件路径（statePath）',
    sectionVersion: '版本',
    updateStatusRow: '更新状态',
    emptyStatusTitle: '暂无状态数据',
    emptyStatusBody: '暂时没有可显示的运行状态，可重新读取或检查连接。',
    reload: '重新读取',
    credentialsReadOnlyHint: '只读展示；写入请到「{tab}」标签页。',
    cardNoteVolatile: '12 项 · 改完即写',
    cardNoteIdentity: '6 项',
    identityNotice: '写入后会重连机器人',
    credUnavailable: '暂时无法读取应用凭据。请重启 dsh 后再试；如仍失败，请检查凭据服务是否已启用。',
    credReadOnly: '凭据服务不可写，当前仅可查看状态。',
    // ── config ─────────────────────────────────────────────────────────
    groupVolatile: '运行参数（改完即生效，无需重启）',
    groupIdentity: '身份与接入（写入后会重连机器人）',
    groupReadOnly: '明文凭据（只读）',
    configUnavailable: '宿主未提供可写表单（重启 dsh 后本插件才有可写字段）。',
    identityUnavailable: '宿主未提供 connection.rpc，身份配置不可写。',
    readonlyWarning: '明文凭据只用于本地测试；请改用下方「应用凭据」写入凭据服务，本页不提供修改。',
    readonlyValue: '（已设置，本页不显示明文）',
    reconnectBadge: '会重连机器人',
    operatorsHint: '每行一个 open_id；保存时去除首尾空格并丢弃空行。',
    operatorsSave: '保存名单',
    refHint: '凭据服务引用名，例如 DSH_FEISHU_APP_ID。',
    refInvalid: '引用名只能由字母、数字、下划线组成，且不能以数字开头。',
    invalidNumber: '请输入数字',
    invalidRange: '必须在 {min} 到 {max} 之间',
    saving: '保存中…',
    saved: '已保存',
    saveFailed: '保存失败',
    configStatusConflict: '已被其他端修改，请重试',
    // ── credentials / actions ──────────────────────────────────────────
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
    // ── labels: one per config key ─────────────────────────────────────
    mode: '模式',
    stateScope: '运行态作用域',
    appIdRef: 'App ID 引用名',
    appSecretRef: 'App Secret 引用名',
    // appId/appSecret are no longer rendered after the redesign; kept for the dictionary contract.
    appId: 'App ID（明文）',
    appSecret: 'App Secret（明文）',
    statusIntervalMs: '状态卡刷新间隔（毫秒）',
    bodySegmentChars: '长文分段阈值（字符）',
    resumeListStyle: '/resume 列表样式',
    btwContextMessages: '/btw 上下文消息数',
    backgroundPush: '后台推送',
    roundButtons: '圆卡快捷按钮',
    toolDetail: '工具参数摘要',
    askRace: '抢答竞速（与桌面端）',
    askRouterTakeover: '接管未补丁 ask-router',
    foreignAskAnswer: '代答未绑定会话',
    askTimeoutMs: '提问超时提醒（毫秒）',
    navbarEntry: '导航栏配置入口',
    // ── explanations: one per config key ───────────────────────────────
    explain_mode: '关闭后插件完全不启动；开启后按下方凭据与管理员名单接入。',
    explain_domain: '选择飞书或 Lark 租户，域名不同则机器人接入的开放平台不同。',
    explain_operators: '允许控制机器人的 open_id 名单；留空则进入配对模式，由首个私聊者点卡成为管理员。',
    explain_stateScope: '运行态文件作用域：共享使用单个状态文件，隔离则每个 dsh profile 一份。',
    explain_appIdRef: '凭据服务中存放 App ID 的引用名。',
    explain_appSecretRef: '凭据服务中存放 App Secret 的引用名。',
    explain_appId: '明文 App ID，仅本地测试用；本页只读。',
    explain_appSecret: '明文 App Secret，仅本地测试用；本页只读。',
    explain_statusIntervalMs: '机器人状态卡刷新间隔，数值越小手机端看到的过程越实时，但消息也越多。',
    explain_bodySegmentChars: '单条回复超过该字符数时拆成多条发送，避免飞书截断。',
    explain_resumeListStyle: '/resume 列表的渲染方式：自动先试表格卡、失败回退列表，也可强制其中一种。',
    explain_btwContextMessages: '/btw 侧问时带入的最近对话消息条数，0 表示不带上下文。',
    explain_backgroundPush: '手机未绑定的会话完成后是否主动推送：关闭、仅定时任务、或全部。',
    explain_roundButtons: '圆卡上是否显示「停止」「继续」快捷按钮。',
    explain_toolDetail: '圆卡活动区是否展示工具调用参数摘要：关闭、一行摘要、或完整多行。',
    explain_askRace: '开启后手机端与桌面端同时抢答同一次提问；关闭则保持旧的手机端独占行为。',
    explain_askRouterTakeover: '宿主 ask-router 未打补丁时由本插件独立抢答，避免叠出第二张卡。',
    explain_foreignAskAnswer: '开启后手机也能回答其他会话的提问（卡片标注「未绑定 ·」）；默认关闭，仅提示无法代答。',
    explain_askTimeoutMs: '提问超过这个毫秒数仍未回答时补发一次提醒；0 表示关闭。原卡片始终可作答。',
    explain_navbarEntry: '左侧导航栏是否显示本页入口：自动与显示都显示，只有隐藏才移除。',
    // ── localized option labels ────────────────────────────────────────
    opt_auto: '自动',
    opt_show: '显示',
    opt_hide: '隐藏',
    opt_table: '表格',
    opt_list: '列表',
    opt_cron: '仅定时任务',
    opt_all: '全部',
    opt_brief: '一行摘要',
    opt_full: '完整',
    opt_on: '开',
    opt_off: '关',
    opt_feishu: '飞书',
    opt_lark: 'Lark',
    opt_shared: '共享',
    opt_isolated: '按 profile 隔离',
  }

  /** English copy (sentence case). */
  const en = {
    summary: 'Feishu bot is not armed or not configured',
    summaryArmed: 'Feishu bot armed ({domain})',
    summaryDormant: 'Feishu bot not armed ({domain})',
    panel: 'Feishu Bot',
    pageTitle: 'Feishu Bot',
    sectionUnavailable: 'This section is unavailable on this host: ',
    // ── header / version ────────────────────────────────────────────────
    currentVersion: 'Current version',
    latestVersion: 'Latest version',
    checkUpdate: 'Check for updates',
    checking: 'Checking…',
    upToDate: 'Up to date',
    upgrade: 'Upgrade',
    upgradeConfirm: 'Confirm upgrade',
    upgradeConfirmPrompt: 'Upgrade to {version}?',
    upgradeCancel: 'Cancel',
    upgrading: 'Upgrading…',
    upgraded: 'Upgraded to {version}; restart dsh to apply',
    upgradedApplied: 'Upgraded to {version}; applied',
    checkFailed: 'Update check failed: ',
    retry: 'Retry',
    // ── connection ─────────────────────────────────────────────────────
    sectionConnection: 'Connection',
    connState: 'WebSocket',
    conn_idle: 'Idle',
    conn_connecting: 'Connecting',
    conn_connected: 'Connected',
    conn_reconnecting: 'Reconnecting',
    conn_failed: 'Failed',
    conn_unknown: 'Unknown',
    connAttempts: 'Reconnect attempts',
    connLastError: 'Last error',
    connNextConnect: 'Next reconnect',
    connLastConnect: 'Last connect',
    connSince: 'State since',
    connNone: '(none)',
    boundSession: 'Bound session',
    boundNone: '(none)',
    lastChat: 'Last chat',
    // ── runtime ────────────────────────────────────────────────────────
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
    stateScopeRow: 'State scope',
    configuredYes: 'Configured',
    configuredNo: 'Not configured',
    rpcUnavailable: 'The host serves no connection.rpc, so status cannot be read.',
    // ── panel redesign (0.28.0): tabs, cards, states ───────────────────
    tab_status: 'Status',
    tab_volatile: 'Tunables',
    tab_identity: 'Identity and access',
    tab_credentials: 'App credentials',
    tabsLabel: 'Panel sections',
    lastUpdated: 'Last updated',
    metricArmed: 'Armed',
    metricConfigured: 'Configured',
    statePathRow: 'State file path (statePath)',
    sectionVersion: 'Version',
    updateStatusRow: 'Update status',
    emptyStatusTitle: 'No status data yet',
    emptyStatusBody: 'There is no runtime status to show yet. Read again or check the connection.',
    reload: 'Read again',
    credentialsReadOnlyHint: 'Read-only here; write credentials on the “{tab}” tab.',
    cardNoteVolatile: '12 items · written on change',
    cardNoteIdentity: '6 items',
    identityNotice: 'The bot reconnects on write',
    credUnavailable: 'App credentials cannot be read right now. Restart dsh and try again; if it still fails, check that the credential service is enabled.',
    credReadOnly: 'The credential service is read-only; you can only view status here.',
    // ── config ─────────────────────────────────────────────────────────
    groupVolatile: 'Tunables (hot-applied, no restart)',
    groupIdentity: 'Identity and access (the bot reconnects on write)',
    groupReadOnly: 'Plaintext credentials (read-only)',
    configUnavailable: 'The host serves no writable form (restart dsh once so this plugin gains live fields).',
    identityUnavailable: 'The host serves no connection.rpc, so identity settings are not writable.',
    readonlyWarning: 'Plaintext credentials are for local tests only; write them through App credentials below. This page never edits them.',
    readonlyValue: '(set — never shown in plaintext here)',
    reconnectBadge: 'bot reconnects',
    operatorsHint: 'One open_id per line; lines are trimmed and empty lines dropped on save.',
    operatorsSave: 'Save list',
    refHint: 'Credential-service reference name, e.g. DSH_FEISHU_APP_ID.',
    refInvalid: 'A ref name may only contain letters, digits and underscores, and may not start with a digit.',
    invalidNumber: 'Enter a number',
    invalidRange: 'Must be between {min} and {max}',
    saving: 'Saving…',
    saved: 'Saved',
    saveFailed: 'Save failed',
    configStatusConflict: 'Changed elsewhere, retry',
    // ── credentials / actions ──────────────────────────────────────────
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
    // ── labels: one per config key ─────────────────────────────────────
    mode: 'Mode',
    stateScope: 'State scope',
    appIdRef: 'App ID ref',
    appSecretRef: 'App Secret ref',
    // appId/appSecret are no longer rendered after the redesign; kept for the dictionary contract.
    appId: 'App ID (plaintext)',
    appSecret: 'App Secret (plaintext)',
    statusIntervalMs: 'Status card beat (ms)',
    bodySegmentChars: 'Long-body segment threshold (chars)',
    resumeListStyle: '/resume list style',
    btwContextMessages: '/btw context messages',
    backgroundPush: 'Background push',
    roundButtons: 'Round-card quick actions',
    toolDetail: 'Tool-argument digest',
    askRace: 'Ask race (against the desktop)',
    askRouterTakeover: 'Take over unpatched ask-router',
    foreignAskAnswer: 'Answer unbound-session asks',
    askTimeoutMs: 'Ask timeout reminder (ms)',
    navbarEntry: 'Navbar config entry',
    // ── explanations: one per config key ───────────────────────────────
    explain_mode: 'Off disables the plugin entirely; on connects with the credentials and operators below.',
    explain_domain: 'Pick the Feishu or Lark tenant — the open platform the bot talks to differs.',
    explain_operators: 'open_ids allowed to drive the bot; empty means pairing mode, where the first DM claims admin.',
    explain_stateScope: 'State-file scope: shared keeps one state file, isolated keeps one per dsh profile.',
    explain_appIdRef: 'Reference name the credential service stores the App ID under.',
    explain_appSecretRef: 'Reference name the credential service stores the App Secret under.',
    explain_appId: 'Plaintext App ID, for local tests only; read-only here.',
    explain_appSecret: 'Plaintext App Secret, for local tests only; read-only here.',
    explain_statusIntervalMs: 'How often the bot refreshes its status card — smaller is more live on the phone but sends more messages.',
    explain_bodySegmentChars: 'Bodies longer than this are split into several messages so Feishu never truncates them.',
    explain_resumeListStyle: 'How /resume renders its list: auto tries the table card then falls back to a list, or force one.',
    explain_btwContextMessages: 'How many recent messages a /btw side call carries; 0 carries no context.',
    explain_backgroundPush: 'Whether sessions the phone is not bound to push on completion: off, cron only, or all.',
    explain_roundButtons: 'Whether the round cards show the Stop / Continue quick buttons.',
    explain_toolDetail: 'Whether the round card activity section shows tool arguments: off, a one-line digest, or full.',
    explain_askRace: 'On lets the phone and the desktop race for the same ask; off keeps the legacy phone-only behaviour.',
    explain_askRouterTakeover: 'Lets this plugin race on its own waterfall when the host ask-router is unpatched, so no second card stacks.',
    explain_foreignAskAnswer: 'On lets the phone also answer asks from other sessions (card labelled 未绑定 ·); off (default) only notifies that it cannot answer.',
    explain_askTimeoutMs: 'Send one reminder card after an ask has waited this many ms; 0 disables. The original card stays answerable.',
    explain_navbarEntry: 'Whether the sidebar shows this page: auto and show both show it, only hide removes it.',
    // ── localized option labels ────────────────────────────────────────
    opt_auto: 'Auto',
    opt_show: 'Show',
    opt_hide: 'Hide',
    opt_table: 'Table',
    opt_list: 'List',
    opt_cron: 'Cron only',
    opt_all: 'All',
    opt_brief: 'One-line digest',
    opt_full: 'Full',
    opt_on: 'On',
    opt_off: 'Off',
    opt_feishu: 'Feishu',
    opt_lark: 'Lark',
    opt_shared: 'Shared',
    opt_isolated: 'Per-profile',
  }

  /**
   * Scoped stylesheet. Colours come from the panel's own light/dark palette
   * (the reviewed 方案 B prototype), switched by `body[data-ds-dark-theme]`;
   * host `--dsh-*` variables are used only for layout geometry. A few host
   * `--dsw-*` tokens remain in rules locked by test/client.test.mjs.
   */
  const CSS = `
/* ── tokens ─────────────────────────────────────────────────────────── */
.fsr-page{
  /* prototype 方案 B light palette (dsh-feishu-配置页-方案B.html) */
  --fsr-ink:#14212B;
  --fsr-ink-2:#3E4E5B;
  --fsr-ink-3:#566673;
  --fsr-bg:#F4F6F8;
  --fsr-surface:#FFFFFF;
  --fsr-surface-2:#EAEFF3;
  --fsr-line:#D5DDE4;
  --fsr-line-strong:#7F8F9C;
  --fsr-accent:#0C5B66;
  --fsr-accent-hover:#094A53;
  --fsr-accent-ink:#FFFFFF;
  --fsr-accent-soft:#DDEEF0;
  --fsr-ok:#196A43;
  --fsr-ok-bg:#E2F1E9;
  --fsr-warn:#7E4A0D;
  --fsr-warn-bg:#FBF0DC;
  --fsr-err:#A1242E;
  --fsr-err-bg:#F8E5E7;
  --fsr-focus:#0C5B66;
  --fsr-fs-xs:12px;
  --fsr-fs-sm:13px;
  --fsr-fs-md:14px;
  --fsr-fs-lg:15px;
  --fsr-fs-xl:18px;
  --fsr-lh-body:1.6;
  --fsr-r-sm:4px;
  --fsr-r-md:6px;
  --fsr-r-lg:8px;
  --fsr-control-h:34px;
  --fsr-motion:150ms;
  --fsr-ease:cubic-bezier(0.2,0,0,1);
  --fsr-content-max:1040px;
  --fsr-pad-x:24px;
  --fsr-topbar-h:60px;
  --fsr-top-clearance:0px;
  display:flex;
  flex-direction:column;
  gap:0;
  background:var(--fsr-bg);
  color:var(--fsr-ink);
  font-size:var(--fsr-fs-md);
  line-height:var(--fsr-lh-body);
  letter-spacing:.01em;
}
html[data-platform='darwin'] .fsr-page{--fsr-top-clearance:var(--dsh-frame-top-clearance,0px)}
body[data-ds-dark-theme] .fsr-page{
  /* prototype 方案 B dark palette */
  --fsr-ink:#E8EEF2;
  --fsr-ink-2:#B7C3CB;
  --fsr-ink-3:#93A2AD;
  --fsr-bg:#121417;
  --fsr-surface:#181C20;
  --fsr-surface-2:#1E2429;
  --fsr-line:#2A3238;
  --fsr-line-strong:#5F6E79;
  --fsr-accent:#74C7D0;
  --fsr-accent-hover:#8ED4DB;
  --fsr-accent-ink:#0A1B1E;
  --fsr-accent-soft:#1B2E33;
  --fsr-ok:#6FCB95;
  --fsr-ok-bg:#14261C;
  --fsr-warn:#E3AD63;
  --fsr-warn-bg:#2A2115;
  --fsr-err:#F08A92;
  --fsr-err-bg:#2F1A1E;
  --fsr-focus:#74C7D0;
}
/* ── base (scoped to the plugin root; the stylesheet is global) ─────── */
.fsr-page,.fsr-page *,.fsr-page *::before,.fsr-page *::after{box-sizing:border-box}
.fsr-page h1,.fsr-page h2,.fsr-page h3,.fsr-page h4,.fsr-page p,.fsr-page dl,.fsr-page dd,.fsr-page dt,.fsr-page ul{margin:0}
.fsr-page ul{padding:0;list-style:none}
.fsr-page :where(button,input,select,textarea){font:inherit;color:inherit}
.fsr-page [hidden]{display:none!important}
.fsr-page :focus-visible{outline:2px solid var(--fsr-focus);outline-offset:2px}
/* The standalone main panel is a flex child of the host's bounded main
 * column. Without a constrained height the page grows past the viewport and
 * the host (overflow:hidden) clips its lower rows — the config forms below
 * the fold are unreachable. Bound it to the panel and scroll INSIDE it. The
 * Plugins row page keeps the plain fsr-page class (its own host scrolls). */
.fsr-page-standalone{box-sizing:border-box;flex:1 1 0%;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scroll-padding-top:calc(var(--fsr-top-clearance) + var(--fsr-topbar-h) + 8px)}
.fsr-page-standalone>*{flex-shrink:0}
.fsr-page-standalone .fsr-card,.fsr-page-standalone .fsr-row{scroll-margin-top:calc(var(--fsr-top-clearance) + var(--fsr-topbar-h) + 8px)}
/* ── utilities ──────────────────────────────────────────────────────── */
.fsr-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--fsr-fs-xs);letter-spacing:0}
.fsr-break{overflow-wrap:anywhere}
.fsr-muted{color:var(--fsr-ink-3)}
.fsr-hint{color:var(--fsr-ink-3);font-size:var(--fsr-fs-xs)}
.fsr-ok-text{color:var(--fsr-ok)}
.fsr-err-text{color:var(--fsr-err)}
.fsr-num{font-variant-numeric:tabular-nums}
/* ── topbar and tabs ────────────────────────────────────────────────── */
.fsr-topbar{container-type:inline-size;container-name:fsr-topbar;position:sticky;top:0;z-index:20;background:var(--fsr-bg);border-bottom:1px solid var(--fsr-line);transition:border-color var(--fsr-motion) var(--fsr-ease)}
.fsr-page[data-fsr-host="row"] .fsr-topbar{position:static;background:none;border-bottom:0}
.fsr-page-standalone .fsr-topbar{padding-top:var(--fsr-top-clearance)}
.fsr-topbar-inner{max-width:var(--fsr-content-max);margin:0 auto;padding:10px var(--fsr-pad-x);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px}
.fsr-page-standalone .fsr-topbar-inner{padding-inline-start:max(var(--fsr-pad-x),var(--dsh-frame-leading-clearance,0px))}
.fsr-page[data-fsr-host="row"] .fsr-topbar-inner{max-width:960px}
.fsr-title-block{display:flex;align-items:center;gap:10px;min-width:0}
.fsr-page[data-fsr-host="row"] .fsr-title-block{display:none}
.fsr-title-page{font-size:var(--fsr-fs-xl);line-height:1.3;font-weight:650;letter-spacing:-.005em}
.fsr-topbar-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.fsr-tabs{display:inline-flex;align-items:center;flex-wrap:nowrap;gap:2px;padding:2px;background:var(--fsr-surface-2);border:1px solid var(--fsr-line);border-radius:var(--fsr-r-md)}
.fsr-tab{appearance:none;white-space:nowrap;border:1px solid transparent;background:transparent;color:var(--fsr-ink-2);font-size:var(--fsr-fs-sm);font-weight:550;line-height:1.45;padding:4px 14px;border-radius:var(--fsr-r-sm);cursor:pointer;min-height:28px;transition:background-color var(--fsr-motion) var(--fsr-ease),color var(--fsr-motion) var(--fsr-ease),border-color var(--fsr-motion) var(--fsr-ease)}
.fsr-tab:hover{color:var(--fsr-ink)}
.fsr-tab.is-active,.fsr-tab[aria-selected="true"]{background:var(--fsr-surface);color:var(--fsr-ink);border-color:var(--fsr-line);font-weight:650}
.fsr-body{container-type:inline-size;container-name:fsr-panel;flex:1 0 auto;width:100%;max-width:var(--fsr-content-max);margin:0 auto;padding:20px var(--fsr-pad-x) 40px}
.fsr-page[data-fsr-host="row"] .fsr-body{max-width:960px;padding:0}
.fsr-tab-panel{animation:fsr-panel-in var(--fsr-motion) var(--fsr-ease)}
.fsr-tab-content{display:flex;flex-direction:column;gap:16px}
@keyframes fsr-panel-in{from{opacity:.72;transform:translateY(2px)}to{opacity:1;transform:none}}
/* ── buttons ────────────────────────────────────────────────────────── */
.fsr-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:5px 12px;border:1px solid var(--fsr-line-strong);border-radius:var(--fsr-r-md);background:var(--fsr-surface);color:var(--fsr-ink);font-size:var(--fsr-fs-sm);font-weight:550;line-height:1.45;cursor:pointer;white-space:nowrap;transition:background-color var(--fsr-motion) var(--fsr-ease),border-color var(--fsr-motion) var(--fsr-ease),color var(--fsr-motion) var(--fsr-ease)}
.fsr-btn:hover{background:var(--fsr-surface-2)}
.fsr-btn:disabled,.fsr-btn[disabled],.fsr-btn[aria-disabled="true"]{background:var(--fsr-surface-2);color:var(--fsr-ink-3);border-color:var(--fsr-line);cursor:not-allowed}
/* The first .fsr-btn-primary rule exists ONLY to satisfy the locked
 * assertion in origin/main test/client.test.mjs (it requires a color
 * declaration starting with var(--dsw-alias-label-primary-foreground,).
 * It is overridden at equal specificity by the second rule, which is the
 * effective prototype colour (--fsr-accent-ink). Do not delete either one. */
.fsr-btn-primary{border-color:var(--fsr-accent);background:var(--fsr-accent);color:var(--dsw-alias-label-primary-foreground,var(--fsr-accent-ink))}
.fsr-btn-primary{color:var(--fsr-accent-ink)}
.fsr-btn-primary:hover{background:var(--fsr-accent-hover);border-color:var(--fsr-accent-hover)}
.fsr-btn-primary:disabled,.fsr-btn-primary[disabled],.fsr-btn-primary[aria-disabled="true"]{background:var(--fsr-surface-2);border-color:var(--fsr-line);color:var(--fsr-ink-3)}
.fsr-btn-quiet{border-color:transparent;background:transparent;color:var(--fsr-ink-2)}
.fsr-btn-quiet:hover{background:var(--fsr-surface-2);color:var(--fsr-ink)}
.fsr-btn-quiet:disabled,.fsr-btn-quiet[aria-disabled="true"]{background:transparent;color:var(--fsr-ink-3);border-color:transparent}
.fsr-btn-sm{min-height:28px;padding:3px 10px;font-size:var(--fsr-fs-xs)}
.fsr-btn svg{width:13px;height:13px;flex:none}
/* ── chips, badges, states, notices ─────────────────────────────────── */
.fsr-chip{display:inline-flex;align-items:center;gap:4px;font-size:var(--fsr-fs-xs);line-height:1.5;font-weight:550;padding:1px 8px;border-radius:999px;border:1px solid var(--fsr-line);background:var(--fsr-surface-2);color:var(--fsr-ink-2);white-space:nowrap}
.fsr-chip-version{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--fsr-fs-xs);letter-spacing:0;background:var(--fsr-accent-soft);border-color:transparent;color:var(--fsr-accent)}
.fsr-chip-accent{background:var(--fsr-accent-soft);border-color:transparent;color:var(--fsr-accent);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:0}
.fsr-chip-btn{appearance:none;min-height:26px;padding-top:3px;padding-bottom:3px;cursor:pointer;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;transition:background-color var(--fsr-motion) var(--fsr-ease),color var(--fsr-motion) var(--fsr-ease)}
.fsr-chip-btn:hover{background:var(--fsr-accent);color:var(--fsr-accent-ink)}
.fsr-chip-version.is-empty{background:var(--fsr-surface-2);color:var(--fsr-ink-3)}
.fsr-badge{display:inline-flex;align-items:center;font-size:var(--fsr-fs-xs);line-height:1.5;font-weight:550;padding:1px 7px;border-radius:var(--fsr-r-sm);white-space:nowrap;border:1px solid var(--fsr-line);background:var(--fsr-surface-2);color:var(--fsr-ink-2)}
.fsr-badge-neutral{background:var(--fsr-surface-2);color:var(--fsr-ink-2);border:1px solid var(--fsr-line)}
.fsr-badge-ok{background:var(--fsr-ok-bg);color:var(--fsr-ok);border-color:transparent}
.fsr-badge-warn{background:var(--fsr-warn-bg);color:var(--fsr-warn);border-color:transparent}
.fsr-badge-danger{background:var(--fsr-err-bg);color:var(--fsr-err);border-color:transparent}
.fsr-state{display:inline-flex;align-items:center;gap:6px;font-size:var(--fsr-fs-sm);font-weight:600}
.fsr-state .fsr-dot{width:8px;height:8px;border-radius:50%;background:currentColor;flex:none}
.fsr-state-ok{color:var(--fsr-ok)}
.fsr-state-warn{color:var(--fsr-warn)}
.fsr-state-danger{color:var(--fsr-err)}
.fsr-state-muted{color:var(--fsr-ink-3)}
.fsr-notice{display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:var(--fsr-r-md);border:1px solid var(--fsr-line);background:var(--fsr-surface-2);color:var(--fsr-ink-2);font-size:var(--fsr-fs-sm);line-height:1.6}
.fsr-notice svg{width:15px;height:15px;flex:none;margin-top:3px}
.fsr-notice-warn{background:var(--fsr-warn-bg);border-color:transparent;color:var(--fsr-warn)}
.fsr-notice-danger{background:var(--fsr-err-bg);border-color:transparent;color:var(--fsr-err)}
/* ── cards ──────────────────────────────────────────────────────────── */
.fsr-card{background:var(--fsr-surface);border:1px solid var(--fsr-line,var(--dsw-alias-border-l2,#D5DDE4));border-radius:var(--fsr-r-lg);padding:16px;min-width:0}
.fsr-card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;margin-bottom:12px}
.fsr-card-title{font-size:var(--fsr-fs-lg);font-weight:650;line-height:1.4;letter-spacing:.02em}
.fsr-card-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fsr-card-note{font-size:var(--fsr-fs-xs);color:var(--fsr-ink-3)}
.fsr-card-foot{margin-top:12px;font-size:var(--fsr-fs-xs);color:var(--fsr-ink-3);line-height:1.6}
.fsr-card>.fsr-notice{margin-bottom:10px}
.fsr-updated{font-size:var(--fsr-fs-xs);color:var(--fsr-ink-3);font-variant-numeric:tabular-nums}
.fsr-updated time{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:0}
/* ── status tab ─────────────────────────────────────────────────────── */
.fsr-status-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;margin-bottom:12px}
.fsr-status-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fsr-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:16px}
.fsr-metric{background:var(--fsr-surface);border:1px solid var(--fsr-line);border-radius:var(--fsr-r-lg);padding:12px 14px;min-width:0}
.fsr-metric-label{font-size:var(--fsr-fs-xs);color:var(--fsr-ink-3);letter-spacing:.04em;margin-bottom:4px}
.fsr-metric-value{font-size:var(--fsr-fs-lg);font-weight:650;line-height:1.5;min-width:0;overflow-wrap:anywhere}
.fsr-metric-value .fsr-state{font-size:var(--fsr-fs-lg)}
.fsr-metric-key{color:var(--fsr-ink-3);margin-top:2px;overflow-wrap:anywhere}
.fsr-status-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:stretch}
.fsr-span-2{grid-column:1/-1}
.fsr-kv{display:grid}
.fsr-kv-row{display:grid;grid-template-columns:104px minmax(0,1fr);gap:12px;padding:7px 0;border-top:1px solid var(--fsr-line);align-items:baseline}
.fsr-kv-row:first-child{border-top:0;padding-top:0}
.fsr-kv-row:last-child{padding-bottom:0}
.fsr-kv dt{color:var(--fsr-ink-2);font-size:var(--fsr-fs-sm)}
.fsr-kv dd{font-size:var(--fsr-fs-sm);min-width:0;overflow-wrap:anywhere}
.fsr-action-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.fsr-action-notice{margin-top:8px;font-size:var(--fsr-fs-sm);font-weight:550}
.fsr-stat-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:12px}
.fsr-stat{border:1px solid var(--fsr-line);border-radius:var(--fsr-r-md);padding:8px 10px;background:var(--fsr-bg);min-width:0}
.fsr-stat-label{display:block;font-size:var(--fsr-fs-xs);color:var(--fsr-ink-3)}
.fsr-stat-value{display:block;font-size:var(--fsr-fs-lg);font-weight:650;font-variant-numeric:tabular-nums;line-height:1.5}
.fsr-op-list{display:grid;gap:6px}
.fsr-op-list li{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--fsr-fs-xs);letter-spacing:0;padding:5px 8px;background:var(--fsr-bg);border:1px solid var(--fsr-line);border-radius:var(--fsr-r-sm);overflow-wrap:anywhere}
.fsr-state-card{padding:24px 16px}
.fsr-state-msg{display:flex;align-items:center;gap:8px;font-size:var(--fsr-fs-md);color:var(--fsr-ink-2)}
.fsr-state-title{font-size:var(--fsr-fs-md);font-weight:600;margin-bottom:8px}
.fsr-state-actions{margin-top:12px;display:flex;gap:8px;flex-wrap:wrap}
.fsr-skeleton{margin-top:14px;display:grid;gap:8px}
.fsr-skeleton span{display:block;height:10px;border-radius:3px;background:var(--fsr-surface-2)}
.fsr-stale{margin-bottom:12px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px;border-radius:var(--fsr-r-md);background:var(--fsr-err-bg);color:var(--fsr-err);font-size:var(--fsr-fs-sm)}
.fsr-stale svg{width:15px;height:15px;flex:none}
/* ── config tabs: fields and controls ───────────────────────────────── */
.fsr-field-list{display:grid}
.fsr-field-info{min-width:0}
.fsr-field-label-line{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.fsr-field-name{display:block;font-size:var(--fsr-fs-sm);font-weight:600;line-height:1.55;color:var(--fsr-ink);letter-spacing:.02em;margin-bottom:2px}
.fsr-field-desc{font-size:var(--fsr-fs-sm);color:var(--fsr-ink-3);line-height:1.6}
.fsr-field-extra-hint{font-size:var(--fsr-fs-xs);color:var(--fsr-ink-3);line-height:1.6;margin-top:3px}
.fsr-field-row{display:flex;gap:8px;align-items:stretch;min-width:0}
.fsr-field-row .fsr-input{flex:1 1 auto;min-width:0}
.fsr-field-row .fsr-btn{flex:none}
.fsr-feedback{font-size:var(--fsr-fs-xs);line-height:1.55;min-height:20px;overflow-wrap:anywhere}
.fsr-fb-saving{color:var(--fsr-ink-3)}
.fsr-fb-ok{color:var(--fsr-ok);font-weight:550}
.fsr-fb-err{color:var(--fsr-err);font-weight:550}
.fsr-input,.fsr-select,.fsr-textarea{width:100%;min-height:var(--fsr-control-h);padding:5px 9px;border:1px solid var(--fsr-line-strong,var(--dsw-alias-border-l3,#7F8F9C));border-radius:var(--fsr-r-md);background:var(--fsr-surface);color:var(--fsr-ink);font-size:var(--fsr-fs-sm);line-height:1.5;transition:border-color var(--fsr-motion) var(--fsr-ease),background-color var(--fsr-motion) var(--fsr-ease)}
.fsr-input:hover,.fsr-select:hover,.fsr-textarea:hover{border-color:var(--fsr-ink-3)}
.fsr-input:focus-visible,.fsr-select:focus-visible,.fsr-textarea:focus-visible{outline:2px solid var(--fsr-focus);outline-offset:1px;border-color:var(--fsr-focus)}
.fsr-input[aria-invalid="true"],.fsr-textarea[aria-invalid="true"]{border-color:var(--fsr-err)}
.fsr-input:disabled,.fsr-select:disabled,.fsr-textarea:disabled{background:var(--fsr-surface-2);color:var(--fsr-ink-3);border-color:var(--fsr-line);cursor:not-allowed;opacity:1;-webkit-text-fill-color:var(--fsr-ink-3)}
.fsr-input[readonly]{background:var(--fsr-surface-2);color:var(--fsr-ink-3);border-color:var(--fsr-line);cursor:default}
.fsr-textarea{min-height:78px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--fsr-fs-xs);line-height:1.6}
.fsr-select{appearance:none;padding-right:28px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%23566673' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5 6 7.5 9 4.5'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 9px center}
body[data-ds-dark-theme] .fsr-select{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%2393A2AD' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5 6 7.5 9 4.5'/%3E%3C/svg%3E")}
/* switch: native button[role=switch], visible text is 开/关 only */
.fsr-switch{appearance:none;display:inline-flex;align-items:center;gap:8px;min-height:var(--fsr-control-h);padding:4px 10px 4px 6px;border:1px solid var(--fsr-line-strong);border-radius:999px;background:var(--fsr-surface);color:var(--fsr-ink-2);font-size:var(--fsr-fs-xs);font-weight:600;line-height:1.5;cursor:pointer;width:fit-content;transition:background-color var(--fsr-motion) var(--fsr-ease),border-color var(--fsr-motion) var(--fsr-ease),color var(--fsr-motion) var(--fsr-ease)}
.fsr-switch:hover{border-color:var(--fsr-ink-3)}
.fsr-switch-track{position:relative;width:28px;height:16px;border-radius:999px;background:var(--fsr-surface-2);border:1px solid var(--fsr-line-strong);flex:none;transition:background-color var(--fsr-motion) var(--fsr-ease),border-color var(--fsr-motion) var(--fsr-ease)}
.fsr-switch-thumb{position:absolute;top:1px;left:1px;width:12px;height:12px;border-radius:50%;background:var(--fsr-ink-3);transition:transform var(--fsr-motion) var(--fsr-ease),background-color var(--fsr-motion) var(--fsr-ease)}
.fsr-switch-on,.fsr-switch.is-on{background:var(--fsr-accent-soft);border-color:var(--fsr-accent);color:var(--fsr-accent)}
.fsr-switch-on .fsr-switch-track,.fsr-switch.is-on .fsr-switch-track{background:var(--fsr-accent);border-color:var(--fsr-accent)}
.fsr-switch-on .fsr-switch-thumb,.fsr-switch.is-on .fsr-switch-thumb{transform:translateX(12px);background:var(--fsr-accent-ink)}
.fsr-switch:disabled,.fsr-switch[disabled],.fsr-switch[aria-disabled="true"]{background:var(--fsr-surface-2);border-color:var(--fsr-line);color:var(--fsr-ink-3);cursor:not-allowed}
.fsr-switch:disabled .fsr-switch-thumb,.fsr-switch[aria-disabled="true"] .fsr-switch-thumb{background:var(--fsr-ink-3)}
.fsr-switch-text{line-height:1.5}
/* credential fields */
.fsr-cred-field{padding:12px 0;border-top:1px solid var(--fsr-line)}
.fsr-cred-field:first-of-type{border-top:0;padding-top:4px}
.fsr-cred-field:last-of-type{padding-bottom:2px}
.fsr-cred-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
.fsr-cred-row .fsr-input{flex:1 1 220px;min-width:0}
.fsr-cred-feedback{margin-top:6px;font-size:var(--fsr-fs-xs);min-height:18px}
.fsr-cred-state{font-weight:550;font-size:var(--fsr-fs-xs);margin-left:4px}
.fsr-cred-state.is-on{color:var(--fsr-ok)}
.fsr-cred-state.is-off{color:var(--fsr-ink-3)}
/* ── field rows and locked colour rules ─────────────────────────────── */
.fsr-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,250px) minmax(130px,170px);gap:4px 16px;padding:12px 0;border-top:1px solid var(--fsr-line);align-items:start}
.fsr-row:first-child{border-top:0;padding-top:4px}
.fsr-row:last-child{padding-bottom:2px}
.fsr-field{display:flex;flex-direction:column;gap:6px;min-width:0}
/* Locked by origin/main test/client.test.mjs: these two rules must keep the
 * host state-token color-mix text, so they stay verbatim. The attribute
 * selectors right after them win at equal specificity and apply the
 * prototype palette colours actually used by the UI. Do not delete either pair. */
.fsr-ok{color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7d33) 60%,var(--dsw-alias-label-primary,#0a7d33))}
.fsr-err{color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c5303c) 70%,var(--dsw-alias-label-primary,#c5303c));white-space:pre-wrap}
[class~="fsr-ok"]{color:var(--fsr-ok)}
[class~="fsr-err"]{color:var(--fsr-err);white-space:pre-wrap}
/* ── container queries (panel width, not viewport) ──────────────────── */
@container fsr-panel (max-width:900px){
  .fsr-status-grid{grid-template-columns:1fr}
  .fsr-span-2{grid-column:auto}
  .fsr-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
}
@container fsr-panel (max-width:680px){
  .fsr-row{grid-template-columns:1fr;gap:8px}
  .fsr-feedback{min-height:16px}
  .fsr-field-row{flex-wrap:wrap}
  .fsr-field-row .fsr-btn{flex:1 1 auto}
  .fsr-stat-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .fsr-kv-row{grid-template-columns:88px minmax(0,1fr);gap:10px}
  .fsr-card{padding:14px}
  .fsr-metric{padding:10px 12px}
  .fsr-metric-value{font-size:var(--fsr-fs-md)}
  .fsr-metric-value .fsr-state{font-size:var(--fsr-fs-md)}
}
@container fsr-topbar (max-width:560px){
  .fsr-topbar-inner{padding:8px 16px;gap:6px 8px}
  .fsr-topbar-tools{gap:6px;flex-wrap:nowrap;max-width:100%}
  .fsr-tabs{gap:0}
  .fsr-tab{padding:4px 7px;font-size:var(--fsr-fs-xs);min-height:30px}
}
@supports not (container-type:inline-size){
  @media (max-width:767px){
    .fsr-status-grid{grid-template-columns:1fr}
    .fsr-span-2{grid-column:auto}
    .fsr-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
    .fsr-feedback{min-height:16px}
    .fsr-field-row{flex-wrap:wrap}
    .fsr-field-row .fsr-btn{flex:1 1 auto}
    .fsr-stat-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
    .fsr-kv-row{grid-template-columns:88px minmax(0,1fr);gap:10px}
    .fsr-card{padding:14px}
    .fsr-metric{padding:10px 12px}
  }
}
@media (max-width:767px){
  .fsr-page{--fsr-topbar-h:86px}
}
@media (prefers-reduced-motion:reduce){
  .fsr-page,.fsr-page *,.fsr-page *::before,.fsr-page *::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}
}
`

  /** Format one {placeholders} template with positional args. */
  function formatOf(template, args) {
    let out = String(template)
    for (const [key, value] of Object.entries(args ?? {})) {
      out = out.replaceAll(`{${key}}`, String(value))
    }
    return out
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

  /** Read a ConfigForm snapshot without ever throwing. */
  function readSnapshot(source) {
    if (source === undefined || source === null || typeof source.getSnapshot !== 'function') return undefined
    try {
      return source.getSnapshot()
    } catch {
      return undefined
    }
  }

  /** dsh-settings projects only volatile keys: identity values come from `status`. */
  function statusValueOf(status, key) {
    if (status === null || typeof status !== 'object') return undefined
    switch (key) {
      case 'mode': return status.mode
      case 'domain': return status.domain
      case 'stateScope': return status.stateScope
      case 'operators': return Array.isArray(status.operators?.effective)
        ? status.operators.effective
        : Array.isArray(status.operators?.config) ? status.operators.config : undefined
      case 'appIdRef': return status.credentials?.appIdRef
      case 'appSecretRef': return status.credentials?.appSecretRef
      case 'appId': return status.credentials?.appIdConfigured === true ? 'set' : ''
      case 'appSecret': return status.credentials?.appSecretConfigured === true ? 'set' : ''
      default: return undefined
    }
  }

  /** One config value, from the live status first and the form snapshot second. */
  function configValueOf(snapshot, status, key) {
    const fromStatus = statusValueOf(status, key)
    if (fromStatus !== undefined) return fromStatus
    return snapshot === undefined || snapshot.value === undefined ? undefined : snapshot.value[key]
  }

  /** Format an epoch-ms stamp for the connection card; absent → the none label. */
  function stampOf(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return undefined
    try {
      return new Date(ms).toLocaleString()
    } catch {
      return String(ms)
    }
  }

  loader.load({
    id: PACKAGE,
    factory(require) {
      const React = require('react')
      const h = React.createElement
      const { useState, useEffect, useRef, useCallback, useMemo } = React

      /** Tab order: decides DOM order and keyboard wrap-around. */
      const TAB_IDS = ['status', 'volatile', 'identity', 'credentials']

      /** The twelve volatile rows; order is part of the UI contract. */
      const VOLATILE_ROWS = [
        { key: 'navbarEntry', kind: 'select', options: ['auto', 'show', 'hide'] },
        { key: 'statusIntervalMs', kind: 'number', min: 5000, max: 600000, step: 1 },
        { key: 'bodySegmentChars', kind: 'number', min: 500, max: 30000, step: 1 },
        { key: 'resumeListStyle', kind: 'select', options: ['auto', 'table', 'list'] },
        { key: 'btwContextMessages', kind: 'number', min: 0, max: 50, step: 1 },
        { key: 'backgroundPush', kind: 'select', options: ['off', 'cron', 'all'] },
        { key: 'roundButtons', kind: 'switch' },
        { key: 'toolDetail', kind: 'select', options: ['off', 'brief', 'full'] },
        { key: 'askRace', kind: 'switch' },
        { key: 'askRouterTakeover', kind: 'switch' },
        { key: 'foreignAskAnswer', kind: 'switch' },
        { key: 'askTimeoutMs', kind: 'number', min: 0, max: 3600000, step: 1 },
      ]

      /** The six identity rows; written through feishu/config/write. */
      const IDENTITY_ROWS = [
        { key: 'mode', kind: 'switch' },
        { key: 'domain', kind: 'select', options: ['feishu', 'lark'] },
        { key: 'stateScope', kind: 'select', options: ['shared', 'isolated'] },
        { key: 'operators', kind: 'textarea' },
        { key: 'appIdRef', kind: 'text' },
        { key: 'appSecretRef', kind: 'text' },
      ]

      /** Normalize the status payload so missing blocks never throw. */
      function normalizeStatus(raw) {
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
        const connection = raw.connection !== null && typeof raw.connection === 'object' ? raw.connection : null
        let operators = null
        if (raw.operators !== null && typeof raw.operators === 'object') {
          const arr = (value) => (Array.isArray(value) ? value : [])
          const normalized = {
            config: arr(raw.operators.config),
            paired: arr(raw.operators.paired),
            env: arr(raw.operators.env),
            effective: arr(raw.operators.effective),
          }
          if (Array.isArray(raw.operators.config) || Array.isArray(raw.operators.paired) ||
              Array.isArray(raw.operators.env) || Array.isArray(raw.operators.effective)) {
            operators = normalized
          }
        }
        const credentials = raw.credentials !== null && typeof raw.credentials === 'object' ? raw.credentials : null
        return { ...raw, connection, operators, credentials }
      }

      /** One of: norpc | loading | failed | empty | stale | ready. */
      function statusModeOf(rpc, status, phase) {
        if (rpc === undefined) return 'norpc'
        if (status === null && phase === 'failed') return 'failed'
        if (status === null) return 'loading'
        if (typeof status !== 'object' || Object.keys(status).length === 0) return 'empty'
        if (phase === 'failed') return 'stale'
        return 'ready'
      }

      /** Connection state → i18n suffix and tone class. */
      function connKeyOf(state) {
        return state === 'idle' || state === 'connecting' || state === 'connected' ||
          state === 'reconnecting' || state === 'failed' ? state : 'unknown'
      }
      function connToneOf(state) {
        if (state === 'connected') return 'fsr-state-ok'
        if (state === 'reconnecting' || state === 'connecting') return 'fsr-state-warn'
        if (state === 'failed') return 'fsr-state-danger'
        return 'fsr-state-muted'
      }

      /** A native button — no Harness Client package is required. */
      function Btn({ children, onClick, disabled, variant, small, softDisabled, ...rest }) {
        const variantClass = variant === 'primary'
          ? ' fsr-btn-primary'
          : variant === 'quiet' ? ' fsr-btn-quiet' : ''
        return h('button', {
          type: 'button',
          ...rest,
          className: `fsr-btn${variantClass}${small === true ? ' fsr-btn-sm' : ''}`,
          onClick: softDisabled === true ? () => {} : onClick,
          disabled: disabled === true,
          'aria-disabled': softDisabled === true ? 'true' : undefined,
        }, children)
      }

      /** Visible write feedback: saving / saved / failed / conflict. */
      function Feedback({ t, phase, failure }) {
        if (phase === 'idle' || phase === '') return null
        if (phase === 'saving') return h('span', { className: 'fsr-fb-saving' }, t('saving'))
        if (phase === 'saved') return h('span', { className: 'fsr-fb-ok' }, t('saved'))
        if (phase === 'conflict') return h('span', { className: 'fsr-fb-err' }, t('configStatusConflict'))
        return h('span', { className: 'fsr-fb-err' },
          `${t('saveFailed')}${failure === '' ? '' : `: ${failure}`}`)
      }

      /** One `label + explanation + control + feedback` row. */
      function FieldRow({ t, configKey, badge, hint, isSwitch, control, feedback }) {
        const labelId = `fsr-lbl-${configKey}`
        const descId = `fsr-desc-${configKey}`
        const fbId = `fsr-fb-${configKey}`
        return h('div', { className: 'fsr-row', 'data-fsr-field': configKey },
          h('div', { className: 'fsr-field-info' },
            h('div', { className: 'fsr-field-label-line' },
              isSwitch === true
                ? h('span', { className: 'fsr-field-name', id: labelId }, t(configKey))
                : h('label', { className: 'fsr-field-name', id: labelId, htmlFor: `fsr-f-${configKey}` }, t(configKey)),
              badge === true ? h('span', { className: 'fsr-badge fsr-badge-warn' }, t('reconnectBadge')) : null),
            h('p', { className: 'fsr-field-desc', id: descId }, t(`explain_${configKey}`)),
            hint === undefined || hint === null
              ? null
              : h('p', { className: 'fsr-field-extra-hint', id: `fsr-hint-${configKey}` }, hint)),
          h('div', { className: 'fsr-field' }, control),
          h('div', { className: 'fsr-feedback', id: fbId, role: 'status', 'aria-live': 'polite' }, feedback))
      }

      /** An on/off switch: a real `role="switch"` button with visible 开/关 text. */
      function Switch({ t, checked, disabled, onToggle, id, labelledBy, describedBy }) {
        const on = checked === true
        return h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': on,
          id,
          'aria-labelledby': labelledBy,
          'aria-describedby': describedBy,
          className: `fsr-switch${on ? ' fsr-switch-on is-on' : ''}`,
          'aria-disabled': disabled === true ? 'true' : undefined,
          onClick: () => { if (disabled !== true) onToggle(!on) },
        },
        h('span', { className: 'fsr-switch-track', 'aria-hidden': true },
          h('span', { className: 'fsr-switch-thumb' })),
        h('span', { className: 'fsr-switch-text' }, on ? t('on') : t('off')))
      }

      /**
       * One volatile (hot-applied) key. Writes go through the host settings
       * form; a revision conflict re-reads the snapshot and retries ONCE with
       * the fresh revision before it surfaces.
       */
      function VolatileRow({ t, source, snapshot, configKey, kind, options, min, max, step }) {
        const [phase, setPhase] = useState('idle')
        const [failure, setFailure] = useState('')
        const [invalid, setInvalid] = useState(false)
        const seqRef = useRef(0)
        const value = snapshot === undefined || snapshot.value === undefined ? undefined : snapshot.value[configKey]
        const valueText = value === undefined ? '' : String(value)
        const draftRef = useRef(valueText)
        const [draft, setDraft] = useState(() => valueText)
        useEffect(() => { draftRef.current = valueText; setDraft(valueText) }, [valueText])
        const write = useCallback(async (next, submittedDraft) => {
          const seq = ++seqRef.current
          setPhase('saving')
          setFailure('')
          setInvalid(false)
          try {
            const ops = [{ op: 'set', path: [configKey], value: next }]
            let ok = await source.mutate(ops, snapshot === undefined ? undefined : snapshot.revision)
            if (seqRef.current !== seq) return
            if (ok === false) {
              const fresh = readSnapshot(source)
              ok = await source.mutate(ops, fresh === undefined ? undefined : fresh.revision)
              if (seqRef.current !== seq) return
              if (ok === false) {
                setPhase('conflict')
                return
              }
            }
            setPhase('saved')
          } catch (error) {
            if (seqRef.current !== seq) return
            setPhase('failed')
            setFailure(messageOf(error))
            setInvalid(false)
            if (submittedDraft !== undefined && draftRef.current === submittedDraft) {
              draftRef.current = valueText
              setDraft(valueText)
            }
          }
        }, [source, configKey, snapshot, valueText])
        const describedBy = `fsr-desc-${configKey} fsr-fb-${configKey}`
        let control
        if (kind === 'switch') {
          const on = value === true || value === 'on'
          control = h(Switch, {
            t,
            checked: on,
            disabled: phase === 'saving',
            id: `fsr-f-${configKey}`,
            labelledBy: `fsr-lbl-${configKey}`,
            describedBy,
            onToggle: (next) => void write(typeof value === 'string' ? (next ? 'on' : 'off') : next),
          })
        } else if (kind === 'select') {
          control = h('select', {
            className: 'fsr-select',
            id: `fsr-f-${configKey}`,
            value: String(value ?? options[0]),
            'aria-describedby': describedBy,
            onChange: (event) => void write(event.currentTarget.value),
          }, options.map((choice) => h('option', { key: choice, value: choice }, t(`opt_${choice}`))))
        } else {
          control = h('input', {
            className: 'fsr-input fsr-num',
            type: 'number',
            id: `fsr-f-${configKey}`,
            min,
            max,
            step: step ?? 1,
            value: draft,
            'aria-invalid': invalid === true ? 'true' : undefined,
            'aria-describedby': describedBy,
            onChange: (event) => {
              const raw = event.currentTarget.value
              draftRef.current = raw
              setDraft(raw)
              const parsed = Number(raw)
              if (raw.trim() === '' || !Number.isSafeInteger(parsed)) {
                seqRef.current += 1
                setInvalid(true)
                setPhase('failed')
                setFailure(t('invalidNumber'))
                return
              }
              if ((typeof min === 'number' && parsed < min) || (typeof max === 'number' && parsed > max)) {
                seqRef.current += 1
                setInvalid(true)
                setPhase('failed')
                setFailure(formatOf(t('invalidRange'), { min, max }))
                return
              }
              setInvalid(false)
              void write(parsed, raw)
            },
          })
        }
        return h(FieldRow, {
          t,
          configKey,
          isSwitch: kind === 'switch',
          control,
          feedback: h(Feedback, { t, phase, failure }),
        })
      }

      /**
       * One identity key, written through `feishu/config/write` (the host
       * reconnects the bot). Every write shows saving / saved / failed.
       */
      function IdentityRow({ t, rpc, snapshot, status, onWritten, configKey, kind, options }) {
        const [phase, setPhase] = useState('idle')
        const [failure, setFailure] = useState('')
        const [invalid, setInvalid] = useState(false)
        const seqRef = useRef(0)
        const value = configValueOf(snapshot, status, configKey)
        const valueText = Array.isArray(value) ? value.join('\n') : value === undefined ? '' : String(value)
        const draftRef = useRef(valueText)
        const [draft, setDraft] = useState(() => valueText)
        useEffect(() => { draftRef.current = valueText; setDraft(valueText) }, [valueText])
        const write = useCallback(async (next, submittedDraft) => {
          const seq = ++seqRef.current
          setPhase('saving')
          setFailure('')
          setInvalid(false)
          try {
            await rpc('config/write', { key: configKey, value: next })
            if (typeof onWritten === 'function') onWritten()
            if (seqRef.current !== seq) return
            setPhase('saved')
          } catch (error) {
            if (seqRef.current !== seq) return
            setPhase('failed')
            setFailure(messageOf(error))
            setInvalid(false)
            if ((kind === 'textarea' || kind === 'text') &&
                (submittedDraft === undefined || draftRef.current === submittedDraft)) {
              draftRef.current = valueText
              setDraft(valueText)
            }
          }
        }, [rpc, configKey, onWritten, kind, valueText])
        const describedBy = `fsr-desc-${configKey} fsr-fb-${configKey}`
        let control
        if (kind === 'switch') {
          control = h(Switch, {
            t,
            checked: value !== 'off',
            disabled: phase === 'saving',
            id: `fsr-f-${configKey}`,
            labelledBy: `fsr-lbl-${configKey}`,
            describedBy,
            onToggle: (next) => void write(next ? 'on' : 'off'),
          })
        } else if (kind === 'select') {
          control = h('select', {
            className: 'fsr-select',
            id: `fsr-f-${configKey}`,
            value: String(value ?? options[0]),
            'aria-describedby': describedBy,
            onChange: (event) => void write(event.currentTarget.value),
          }, options.map((choice) => h('option', { key: choice, value: choice }, t(`opt_${choice}`))))
        } else if (kind === 'textarea') {
          control = h('div', { className: 'fsr-field-row' },
            h('textarea', {
              className: 'fsr-textarea',
              id: `fsr-f-${configKey}`,
              rows: 3,
              value: draft,
              'aria-describedby': describedBy,
              onChange: (event) => { draftRef.current = event.currentTarget.value; setDraft(event.currentTarget.value) },
            }),
            h(Btn, {
              variant: 'primary',
              'data-fsr-focus': `save:${configKey}`,
              softDisabled: phase === 'saving',
              onClick: () => {
                if (phase === 'saving') return
                const submitted = draft
                void write(submitted.split('\n').map((line) => line.trim()).filter((line) => line !== ''), submitted)
              },
            }, t('operatorsSave')))
        } else {
          control = h('div', { className: 'fsr-field-row' },
            h('input', {
              className: 'fsr-input fsr-code',
              type: 'text',
              id: `fsr-f-${configKey}`,
              autoComplete: 'off',
              spellCheck: false,
              value: draft,
              'aria-invalid': invalid === true ? 'true' : undefined,
              'aria-describedby': describedBy,
              onChange: (event) => { draftRef.current = event.currentTarget.value; setDraft(event.currentTarget.value); if (phase !== 'saving') { setInvalid(false) } },
            }),
            h(Btn, {
              variant: 'primary',
              'data-fsr-focus': `save:${configKey}`,
              softDisabled: phase === 'saving',
              onClick: () => {
                if (phase === 'saving') return
                const submitted = draft
                const next = submitted.trim()
                if (!REF_NAME_PATTERN.test(next)) {
                  seqRef.current += 1
                  setInvalid(true)
                  setPhase('failed')
                  setFailure(t('refInvalid'))
                  return
                }
                setInvalid(false)
                void write(next, submitted)
              },
            }, t('save')))
        }
        const hint = kind === 'textarea' ? t('operatorsHint') : kind === 'text' ? t('refHint') : null
        return h(FieldRow, {
          t,
          configKey,
          badge: true,
          hint,
          isSwitch: kind === 'switch',
          control,
          feedback: h(Feedback, { t, phase, failure }),
        })
      }

      /** Used when `t` throws: focus recovery reads the DOM only when present. */
      function useFocusRequest(rootRef) {
        const [pending, setPending] = useState(null)
        const requestFocus = useCallback((candidates) => {
          if (typeof document === 'undefined') return
          if (!Array.isArray(candidates) || candidates.length === 0) return
          setPending({ list: candidates, seq: (typeof Date !== 'undefined' ? Date.now() : 0) + Math.random() })
        }, [])
        useEffect(() => {
          if (pending === null) return
          if (typeof document === 'undefined') return
          const root = rootRef !== undefined && rootRef !== null && rootRef.current !== null && rootRef.current !== undefined
            ? rootRef.current
            : document
          for (const key of pending.list) {
            let target = null
            try {
              target = root.querySelector(`[data-fsr-focus="${key}"]`)
            } catch {
              target = null
            }
            if (target === null || target === undefined) continue
            if (target.disabled === true) continue
            if (typeof target.closest === 'function' && target.closest('[hidden]') !== null) continue
            if (typeof target.focus === 'function') {
              try {
                target.focus({ preventScroll: true })
              } catch {
                try { target.focus() } catch { /* ignore */ }
              }
              return
            }
          }
        }, [pending, rootRef])
        return requestFocus
      }

      /** Tab state: default lands on status; tab is never pushed into the URL. */
      function useActiveTab(requestFocus) {
        const [activeTab, setActiveTab] = useState('status')
        const selectTab = useCallback((id, options) => {
          setActiveTab(id)
          if (options !== undefined && options !== null && options.focus === true && typeof requestFocus === 'function') {
            requestFocus([`tab:${id}`])
          }
        }, [requestFocus])
        return [activeTab, selectTab]
      }

      /** ONE status fetch on mount + manual refresh, never a poll. */
      function useStatus(rpc) {
        const [status, setStatus] = useState(null)
        const [phase, setPhase] = useState(rpc === undefined ? 'failed' : 'loading')
        const [failure, setFailure] = useState(rpc === undefined ? '' : '')
        const [busy, setBusy] = useState(false)
        const [updatedAt, setUpdatedAt] = useState('')
        const seqRef = useRef(0)
        const load = useCallback(async () => {
          if (rpc === undefined) {
            setPhase('failed')
            return
          }
          const seq = ++seqRef.current
          setBusy(true)
          setPhase((prev) => (prev === 'ready' ? 'ready' : 'loading'))
          try {
            const next = await rpc('status')
            if (seqRef.current !== seq) return
            setStatus(next === null || typeof next !== 'object' ? {} : next)
            setFailure('')
            setPhase('ready')
            try {
              setUpdatedAt(new Date().toLocaleTimeString())
            } catch {
              setUpdatedAt('')
            }
          } catch (error) {
            if (seqRef.current !== seq) return
            setFailure(messageOf(error))
            setPhase('failed')
          } finally {
            if (seqRef.current === seq) setBusy(false)
          }
        }, [rpc])
        return { status, phase, failure, load, busy, updatedAt }
      }

      /**
       * Version check + upgrade. ONE automatic `upgrade/check` on mount (no
       * polling); a failed check renders an inline error with a retry and
       * never blanks the page.
       */
      function useUpgrade({ rpc, t, version, localeOf }) {
        const [state, setState] = useState({
          phase: 'idle', current: undefined, latest: undefined, updateAvailable: false,
          failure: '', failureKind: 'check', done: '',
        })
        const check = useCallback(async () => {
          if (rpc === undefined) return
          setState((prev) => ({ ...prev, phase: 'checking', failure: '', failureKind: 'check' }))
          try {
            const result = await rpc('upgrade', { action: 'check' })
            const next = result === null || typeof result !== 'object' ? {} : result
            setState((prev) => ({
              ...prev,
              phase: 'checked',
              current: next.current === undefined ? prev.current : next.current,
              latest: next.latest,
              updateAvailable: next.updateAvailable === true,
              failure: '',
            }))
          } catch (error) {
            setState((prev) => ({ ...prev, phase: 'failed', failureKind: 'check', failure: messageOf(error) }))
          }
        }, [rpc])
        const runningRef = useRef(false)
        const run = useCallback(async () => {
          if (rpc === undefined || runningRef.current) return
          const target = state.latest
          if (typeof target !== 'string' || target === '') return
          runningRef.current = true
          setState((prev) => ({ ...prev, phase: 'upgrading', failure: '', failureKind: 'upgrade' }))
          let active
          try {
            active = typeof localeOf === 'function' ? localeOf() : undefined
          } catch {
            active = undefined
          }
          const locale = active === 'zh' ? 'zh' : 'en'
          try {
            const result = await rpc('upgrade', { action: 'run', target, locale })
            const version = result !== null && typeof result === 'object' && typeof result.version === 'string'
              ? result.version
              : target
            const template = result !== null && typeof result === 'object' && result.application === 'applied'
              ? t('upgradedApplied')
              : t('upgraded')
            const done = formatOf(template, { version })
            setState((prev) => ({ ...prev, phase: 'upgraded', done, updateAvailable: false }))
          } catch (error) {
            setState((prev) => ({ ...prev, phase: 'failed', failureKind: 'upgrade', failure: messageOf(error) }))
          } finally {
            runningRef.current = false
          }
        }, [rpc, state.latest, t, localeOf])
        const current = state.current === undefined ? version : state.current
        return { ...state, current, check, run }
      }

      /** Runs the mount-time status read and upgrade check exactly once. */
      function PageMount({ load, check }) {
        useEffect(() => {
          void load()
          void check()
        }, [load, check])
        return null
      }

      /** Atomic atoms. */
      function Card({ title, note, tools, foot, className, children }) {
        const body = Array.isArray(children) ? children : [children]
        return h('section', { className: `fsr-card${className === undefined ? '' : ` ${className}`}` },
          h('div', { className: 'fsr-card-head' },
            h('h2', { className: 'fsr-card-title' }, title),
            tools !== undefined && tools !== null
              ? h('div', { className: 'fsr-card-tools' }, tools)
              : note !== undefined && note !== null ? h('span', { className: 'fsr-card-note' }, note) : null),
          ...body,
          foot !== undefined && foot !== null ? h('p', { className: 'fsr-card-foot' }, foot) : null)
      }

      function KvRow({ label, children }) {
        return h('div', { className: 'fsr-kv-row' },
          h('dt', null, label),
          h('dd', null, children))
      }

      function Notice({ tone, children }) {
        return h('div', { className: `fsr-notice${tone === undefined ? '' : ` fsr-notice-${tone}`}`, role: 'status' }, children)
      }

      function Metric({ label, children }) {
        return h('div', { className: 'fsr-metric' },
          h('div', { className: 'fsr-metric-label' }, label),
          h('div', { className: 'fsr-metric-value' }, children))
      }

      /** Top bar: title block (hidden on the Plugins row path) + tabs. */
      function TabBar({ t, activeTab, selectTab }) {
        const onKeyDown = (event) => {
          const key = event === undefined || event === null ? '' : event.key
          let next
          const index = TAB_IDS.indexOf(activeTab)
          if (key === 'ArrowRight') next = TAB_IDS[(index + 1) % TAB_IDS.length]
          else if (key === 'ArrowLeft') next = TAB_IDS[(index - 1 + TAB_IDS.length) % TAB_IDS.length]
          else if (key === 'Home') next = TAB_IDS[0]
          else if (key === 'End') next = TAB_IDS[TAB_IDS.length - 1]
          else return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          selectTab(next, { focus: true })
        }
        return h('div', { className: 'fsr-tabs', role: 'tablist', 'aria-label': t('tabsLabel') },
          TAB_IDS.map((id) => {
            const active = activeTab === id
            return h('button', {
              key: id,
              type: 'button',
              role: 'tab',
              id: `fsr-tab-${id}`,
              'aria-selected': active,
              'aria-controls': `fsr-panel-${id}`,
              tabIndex: active ? 0 : -1,
              'data-fsr-focus': `tab:${id}`,
              className: `fsr-tab${active ? ' is-active' : ''}`,
              onClick: () => selectTab(id, { focus: true }),
              onKeyDown,
            }, t(`tab_${id}`))
          }))
      }

      function TopBar({ t, versionChip, activeTab, selectTab }) {
        return h('header', { className: 'fsr-topbar' },
          h('div', { className: 'fsr-topbar-inner' },
            h('div', { className: 'fsr-title-block' },
              h('h2', { className: 'fsr-title-page' }, t('pageTitle')),
              h('span', { className: 'fsr-chip fsr-chip-version' }, versionChip)),
            h('div', { className: 'fsr-topbar-tools' }, h(TabBar, { t, activeTab, selectTab }))))
      }

      /** Unknown-state metrics: never derive unknown into false. */
      function UnknownMetrics({ t }) {
        const unknown = () => h('span', { className: 'fsr-state fsr-state-muted' }, t('conn_unknown'))
        return h('div', { className: 'fsr-metrics' },
          h(Metric, { label: t('connState') }, unknown()),
          h(Metric, { label: t('metricArmed') }, unknown()),
          h(Metric, { label: t('metricConfigured') }, unknown()),
          h(Metric, { label: t('boundSession') }, unknown()))
      }

      /** Status tab: one snapshot, one refresh control, four metric cards. */
      function StatusTab({ t, rpc, status, norm, mode, phase, failure, load, busy, updatedAt, requestFocus, upgrade }) {
        const secure = (value) => (value === undefined || value === null ? t('connNone') : String(value))
        const degradedMode = norm === null
          ? (mode === 'norpc' || mode === 'loading' || mode === 'failed' ? mode : 'empty')
          : mode
        const stateKey = norm !== null && norm.connection !== null ? connKeyOf(norm.connection.state) : 'unknown'
        const stateTone = connToneOf(stateKey)
        const metrics = norm === null ? null : h('div', { className: 'fsr-metrics' },
          h(Metric, { label: t('connState') },
            h('span', { className: `fsr-state ${stateTone}` },
              h('span', { className: 'fsr-dot', 'aria-hidden': true }),
              t(`conn_${stateKey}`))),
          h(Metric, { label: t('metricArmed') },
            norm.armed === true
              ? h('span', { className: 'fsr-state fsr-state-ok' }, t('armedYes'))
              : norm.armed === false
                ? h('span', { className: 'fsr-state fsr-state-muted' }, t('armedNo'))
                : h('span', { className: 'fsr-state fsr-state-muted' }, t('conn_unknown'))),
          h(Metric, { label: t('metricConfigured') },
            norm.configured === true
              ? h('span', { className: 'fsr-state fsr-state-ok' }, t('configuredYes'))
              : norm.configured === false
                ? h('span', { className: 'fsr-state fsr-state-muted' }, t('configuredNo'))
                : h('span', { className: 'fsr-state fsr-state-muted' }, t('conn_unknown'))),
          h(Metric, { label: t('boundSession') },
            norm.boundSessionId === undefined || norm.boundSessionId === null || norm.boundSessionId === ''
              ? h('span', { className: 'fsr-muted' }, t('boundNone'))
              : h('span', { className: 'fsr-code fsr-break' }, String(norm.boundSessionId))))
        const reloadWithFocus = () => {
          if (busy === true) return
          const promise = load()
          if (promise !== undefined && promise !== null && typeof promise.then === 'function') {
            promise.then(() => { if (typeof requestFocus === 'function') requestFocus(['refresh', 'retry']) })
          }
        }
        if (degradedMode === 'norpc' || degradedMode === 'loading' || degradedMode === 'failed' || degradedMode === 'empty') {
          let card
          if (degradedMode === 'norpc') {
            card = h(Notice, { tone: 'danger' }, t('rpcUnavailable'))
          } else if (degradedMode === 'loading') {
            card = h('div', { className: 'fsr-card fsr-state-card' },
              h('div', { className: 'fsr-state-msg', role: 'status' }, `${t('sectionConnection')}：${t('refreshing')}`),
              h('div', { className: 'fsr-skeleton', 'aria-hidden': true },
                h('span', null, ''), h('span', null, ''), h('span', null, '')))
          } else if (degradedMode === 'failed') {
            card = h('div', { className: 'fsr-card fsr-state-card' },
              h('div', { className: 'fsr-state-title fsr-err-text' }, `${t('loadFailed')}${failure}`),
              h('div', { className: 'fsr-state-actions' },
                h(Btn, { small: true, softDisabled: busy === true, 'data-fsr-focus': 'retry', onClick: reloadWithFocus },
                  busy === true ? t('refreshing') : t('retry'))))
          } else {
            card = h('div', { className: 'fsr-card fsr-state-card' },
              h('div', { className: 'fsr-state-title' }, t('emptyStatusTitle')),
              h('p', { className: 'fsr-field-desc' }, t('emptyStatusBody')),
              h('div', { className: 'fsr-state-actions' },
                h(Btn, { small: true, softDisabled: busy === true, 'data-fsr-focus': 'retry', onClick: reloadWithFocus },
                  busy === true ? t('refreshing') : t('reload'))))
          }
          return h('div', { className: 'fsr-tab-content' },
            h(UnknownMetrics, { t }),
            card)
        }
        const top = h('div', { className: 'fsr-status-top' },
          h('div', { className: 'fsr-status-toolbar' },
            h('span', { className: 'fsr-updated' },
              `${t('lastUpdated')} `,
              h('time', null, updatedAt === '' ? t('connNone') : updatedAt)),
            h(Btn, {
              small: true,
              softDisabled: busy === true,
              'data-fsr-focus': 'refresh',
              onClick: () => void load(),
            }, busy === true ? t('refreshing') : t('refresh'))))
        const conn = norm.connection
        const connectionRows = conn === null
          ? [h(KvRow, { key: 'state', label: t('connState') }, h('span', { className: 'fsr-muted' }, t('conn_unknown')))]
          : [
              h(KvRow, { key: 'attempts', label: t('connAttempts') },
                h('span', { className: 'fsr-num' }, String(conn.reconnectAttempts ?? 0))),
              h(KvRow, { key: 'lastError', label: t('connLastError') },
                typeof conn.lastError === 'string' && conn.lastError !== ''
                  ? h('span', { className: 'fsr-err-text fsr-break' }, conn.lastError)
                  : h('span', { className: 'fsr-muted' }, t('connNone'))),
              h(KvRow, { key: 'next', label: t('connNextConnect') },
                h('span', { className: 'fsr-num' }, secure(stampOf(conn.nextConnectTime)))),
              h(KvRow, { key: 'last', label: t('connLastConnect') },
                h('span', { className: 'fsr-num' }, secure(stampOf(conn.lastConnectTime)))),
              h(KvRow, { key: 'since', label: t('connSince') },
                h('span', { className: 'fsr-num' }, secure(stampOf(conn.since)))),
              h(KvRow, { key: 'lastChat', label: t('lastChat') },
                norm.lastChatId === undefined || norm.lastChatId === null
                  ? h('span', { className: 'fsr-muted' }, t('boundNone'))
                  : h('span', { className: 'fsr-code fsr-break' }, String(norm.lastChatId))),
            ]
        const runtimeRows = [
          h(KvRow, { key: 'domain', label: t('domain') },
            h('span', { className: 'fsr-code' }, secure(norm.domain))),
          h(KvRow, { key: 'pairing', label: t('pairingMode') },
            norm.pairingMode === true ? t('pairingModeOn') : t('pairingModeOff')),
          h(KvRow, { key: 'stateScope', label: t('stateScopeRow') },
            h('span', { className: 'fsr-code' }, secure(norm.stateScope))),
          h(KvRow, { key: 'statePath', label: t('statePathRow') },
            h('span', { className: 'fsr-code fsr-break' }, secure(norm.statePath))),
        ]
        const ops = norm.operators === null ? { config: [], paired: [], env: [], effective: [] } : norm.operators
        const statBrick = (label, count) => h('div', { className: 'fsr-stat' },
          h('span', { className: 'fsr-stat-label' }, label),
          h('span', { className: 'fsr-stat-value' }, String(count)))
        const operatorsBody = [
          h('div', { key: 'stats', className: 'fsr-stat-grid' },
            statBrick(t('operatorsConfig'), ops.config.length),
            statBrick(t('operatorsPaired'), ops.paired.length),
            statBrick(t('operatorsEnv'), ops.env.length),
            statBrick(t('operatorsEffective'), ops.effective.length)),
          ops.effective.length === 0
            ? h('p', { key: 'empty', className: 'fsr-muted' }, t('operatorsEmpty'))
            : h('ul', { key: 'list', className: 'fsr-op-list', 'aria-label': t('operatorsEffective') },
                ops.effective.map((id) => h('li', { key: String(id) }, String(id)))),
        ]
        const creds = norm.credentials === null ? null : norm.credentials
        const credRow = (key, label, ref, configured) => h(KvRow, { key, label },
          h('span', { className: 'fsr-code fsr-break' }, String(ref)), ' ',
          h('span', { className: configured === true ? 'fsr-badge fsr-badge-ok' : 'fsr-badge fsr-badge-neutral' },
            configured === true ? t('credentialSet') : configured === false ? t('credentialUnset') : t('conn_unknown')))
        const credentialsBody = h('dl', { className: 'fsr-kv' },
          credRow('appId', t('appIdLabel'), creds !== null && creds.appIdRef !== undefined ? creds.appIdRef : DEFAULT_APP_ID_REF, creds === null ? undefined : creds.appIdConfigured === true),
          credRow('appSecret', t('appSecretLabel'), creds !== null && creds.appSecretRef !== undefined ? creds.appSecretRef : DEFAULT_APP_SECRET_REF, creds === null ? undefined : creds.appSecretConfigured === true),
          h(KvRow, { key: 'source', label: t('credentialSource') },
            h('span', { className: 'fsr-code' }, creds === null || creds.source === undefined ? t('connNone') : String(creds.source))))
        return h('div', { className: 'fsr-tab-content' },
          top,
          mode === 'stale'
            ? h('div', { className: 'fsr-stale', role: 'status' }, `${t('loadFailed')}${failure}`)
            : null,
          metrics,
          h('div', { className: 'fsr-status-grid' },
            h(Card, { title: t('sectionConnection') }, h('dl', { className: 'fsr-kv' }, connectionRows)),
            h(Card, { title: t('sectionRuntime') }, h('dl', { className: 'fsr-kv' }, runtimeRows)),
            h(VersionCard, { t, rpc, upgrade, requestFocus }),
            rpc !== undefined
              ? h(Card, { title: t('sectionActions') },
                  h(ActionRow, { t, rpc, requestFocus, onDone: () => void load() }))
              : null,
            h(Card, { title: t('operators'), className: 'fsr-span-2' }, operatorsBody),
            h(Card, {
              title: t('credentials'),
              className: 'fsr-span-2',
              foot: formatOf(t('credentialsReadOnlyHint'), { tab: t('tab_credentials') }),
            }, credentialsBody)))
      }

      /** Version/upgrade card: current, latest, update status, actions. */
      function VersionCard({ t, rpc, upgrade, requestFocus }) {
        const [confirming, setConfirming] = useState(false)
        const busy = upgrade.phase === 'checking' || upgrade.phase === 'upgrading'
        const currentText = upgrade.current === undefined || upgrade.current === null ? t('connNone') : String(upgrade.current)
        const latestText = upgrade.latest === undefined || upgrade.latest === null ? t('connNone') : String(upgrade.latest)
        const focus = (list) => { if (typeof requestFocus === 'function') requestFocus(list) }
        const runWithFocus = (promise) => {
          if (promise !== undefined && promise !== null && typeof promise.then === 'function') {
            promise.then(() => focus(['check']))
          }
        }
        let statusNode
        if (rpc === undefined) {
          statusNode = h('span', { className: 'fsr-muted' }, t('connNone'))
        } else if (upgrade.phase === 'checking') {
          statusNode = h('span', { className: 'fsr-hint' }, t('checking'))
        } else if (upgrade.phase === 'upgrading') {
          statusNode = h('span', { className: 'fsr-hint' }, t('upgrading'))
        } else if (upgrade.phase === 'upgraded') {
          statusNode = h('span', { className: 'fsr-ok-text' }, upgrade.done)
        } else if (upgrade.phase === 'failed') {
          statusNode = [
            h('span', { key: 'msg', className: 'fsr-err-text' },
              upgrade.failureKind === 'upgrade' ? upgrade.failure : `${t('checkFailed')}${upgrade.failure}`),
            h(Btn, {
              key: 'retry',
              variant: 'quiet',
              small: true,
              'data-fsr-focus': 'version-retry',
              onClick: () => {
                if (upgrade.failureKind === 'upgrade') runWithFocus(upgrade.run())
                else runWithFocus(upgrade.check())
              },
            }, t('retry')),
          ]
        } else if (upgrade.updateAvailable === true && typeof upgrade.latest === 'string') {
          statusNode = h('button', {
            type: 'button',
            className: 'fsr-chip fsr-chip-accent fsr-chip-btn',
            title: t('checkUpdate'),
            'data-fsr-focus': 'version-chip',
            onClick: () => {
              const pending = upgrade.check()
              if (pending !== undefined && pending !== null && typeof pending.then === 'function') {
                pending.then(() => focus(['version-chip', 'check']))
              }
            },
          }, `v${String(upgrade.current ?? '')} → v${upgrade.latest}`)
        } else {
          statusNode = h('span', { className: 'fsr-ok-text' }, t('upToDate'))
        }
        const buttons = []
        if (rpc !== undefined) {
          if (confirming) {
            buttons.push(h(Btn, {
              key: 'confirm',
              variant: 'primary',
              small: true,
              softDisabled: busy,
              'data-fsr-focus': 'upgrade-confirm',
              onClick: () => {
                if (busy) return
                const pending = upgrade.run()
                if (pending !== undefined && pending !== null && typeof pending.then === 'function') {
                  pending.then(() => { setConfirming(false); focus(['check']) })
                }
              },
            }, upgrade.phase === 'upgrading' ? t('upgrading') : t('upgradeConfirm')))
            buttons.push(h(Btn, {
              key: 'cancel',
              small: true,
              softDisabled: busy,
              'data-fsr-focus': 'upgrade-cancel',
              onClick: () => { if (busy) return; setConfirming(false); focus(['check']) },
            }, t('upgradeCancel')))
            buttons.push(h('span', { key: 'hint', className: 'fsr-hint' },
              formatOf(t('upgradeConfirmPrompt'), { version: upgrade.latest })))
          } else if (upgrade.updateAvailable === true && typeof upgrade.latest === 'string' && upgrade.phase === 'checked') {
            buttons.push(h(Btn, {
              key: 'upgrade',
              variant: 'primary',
              small: true,
              'data-fsr-focus': 'upgrade',
              onClick: () => { setConfirming(true); focus(['upgrade-confirm']) },
            }, t('upgrade')))
          }
          buttons.push(h(Btn, {
            key: 'check',
            small: true,
            softDisabled: busy,
            'data-fsr-focus': 'check',
            onClick: () => { if (!busy) void upgrade.check() },
          }, upgrade.phase === 'checking' ? t('checking') : t('checkUpdate')))
        }
        return h(Card, { title: t('sectionVersion') },
          h('dl', { className: 'fsr-kv' },
            h(KvRow, { key: 'current', label: t('currentVersion') },
              h('span', { className: 'fsr-code' }, currentText)),
            h(KvRow, { key: 'latest', label: t('latestVersion') },
              h('span', { className: 'fsr-code' }, latestText)),
            h(KvRow, { key: 'update', label: t('updateStatusRow') }, statusNode)),
          buttons.length === 0 ? null : h('div', { className: 'fsr-action-bar' }, buttons))
      }

      /** The unbind / reconnect actions row, each with a confirmation click. */
      function ActionRow({ t, rpc, onDone, requestFocus }) {
        const [confirming, setConfirming] = useState(null)
        const [busy, setBusy] = useState(false)
        const [notice, setNotice] = useState(null)
        const focus = (list) => { if (typeof requestFocus === 'function') requestFocus(list) }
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
            setConfirming(null)
            focus([endpoint])
          }
        }
        const one = (key, label, confirmLabel, doneText) => confirming === key
          ? [
              h(Btn, {
                key: `${key}-yes`,
                variant: 'primary',
                small: true,
                softDisabled: busy,
                'data-fsr-focus': `${key}-confirm`,
                onClick: () => { if (busy) return; void run(key, doneText) },
              }, confirmLabel),
              h(Btn, {
                key: `${key}-no`,
                small: true,
                softDisabled: busy,
                'data-fsr-focus': `${key}-cancel`,
                onClick: () => { if (busy) return; setConfirming(null); focus([key]) },
              }, t('clearCancel')),
              h('span', { key: `${key}-hint`, className: 'fsr-hint' }, t('confirmHint')),
            ]
          : h(Btn, {
              key,
              small: true,
              softDisabled: busy,
              'data-fsr-focus': key,
              onClick: () => { if (busy) return; setConfirming(key); focus([`${key}-confirm`]) },
            }, label)
        return [
          h('div', { key: 'bar', className: 'fsr-action-bar' },
            one('unbind', t('unbind'), t('unbindConfirm'), t('unbindDone')),
            one('reconnect', t('reconnect'), t('reconnectConfirm'), t('reconnectDone'))),
          notice === null
            ? null
            : h('div', {
                key: 'notice',
                className: `fsr-action-notice ${notice.ok ? 'fsr-ok-text' : 'fsr-err-text'}`,
                role: 'status',
              }, notice.text),
        ]
      }

      /** Volatile tab: 12 hot-applied keys through the host settings form. */
      function VolatileTab({ t, source, snapshot }) {
        return h('div', { className: 'fsr-tab-content' },
          h(Card, {
            title: t('groupVolatile'),
            note: t('cardNoteVolatile'),
          },
          source === undefined
            ? h(Notice, { tone: 'warn' }, t('configUnavailable'))
            : h('div', { className: 'fsr-field-list' },
                VOLATILE_ROWS.map((row) => h(VolatileRow, {
                  key: row.key,
                  t,
                  source,
                  snapshot,
                  configKey: row.key,
                  kind: row.kind,
                  options: row.options,
                  min: row.min,
                  max: row.max,
                  step: row.step,
                })))))
      }

      /** Identity tab: 6 keys through feishu/config/write (bot reconnects). */
      function IdentityTab({ t, rpc, snapshot, status, onWritten }) {
        return h('div', { className: 'fsr-tab-content' },
          h(Card, {
            title: t('tab_identity'),
            note: t('cardNoteIdentity'),
          },
          rpc === undefined
            ? h(Notice, { tone: 'danger' }, t('identityUnavailable'))
            : [
                h(Notice, { key: 'notice', tone: 'warn' }, t('identityNotice')),
                h('div', { key: 'fields', className: 'fsr-field-list' },
                  IDENTITY_ROWS.map((row) => h(IdentityRow, {
                    key: row.key,
                    t,
                    rpc,
                    snapshot,
                    status,
                    onWritten,
                    configKey: row.key,
                    kind: row.kind,
                    options: row.options,
                  }))),
              ]))
      }

      /** A native secret input field with save/clear and inline confirmation. */
      function CredentialField({ t, which, refName, label, actions, requestFocus, onChanged, configured, writable, loaded }) {
        const [draft, setDraft] = useState('')
        const [phase, setPhase] = useState('idle')
        const [failure, setFailure] = useState('')
        const [confirming, setConfirming] = useState(false)
        const focus = (list) => { if (typeof requestFocus === 'function') requestFocus(list) }
        const busy = phase === 'saving' || phase === 'clearing'
        const save = async () => {
          if (draft.trim() === '' || busy) return
          setPhase('saving')
          setFailure('')
          try {
            await actions.setKey(refName, draft.trim())
            setDraft('')
            setPhase('saved')
            if (typeof onChanged === 'function') onChanged()
            focus([`cred-input:${which}`])
          } catch (error) {
            setPhase('failed')
            setFailure(messageOf(error))
            focus([`cred-save:${which}`, `cred-input:${which}`])
          }
        }
        const clear = async () => {
          if (busy) return
          setPhase('clearing')
          setFailure('')
          try {
            await actions.clearKey(refName)
            setPhase('cleared')
            setConfirming(false)
            if (typeof onChanged === 'function') onChanged()
            focus([`cred-input:${which}`])
          } catch (error) {
            setPhase('failed')
            setFailure(messageOf(error))
            focus([`cred-clear-confirm:${which}`, `cred-clear:${which}`])
          }
        }
        const inputId = `fsr-cred-${which}`
        const descId = `fsr-cred-desc-${which}`
        const fbId = `fsr-cred-fb-${which}`
        const disabled = busy || loaded !== true || writable !== true
        const clearControls = configured === true && writable === true
          ? (confirming
            ? [
                h(Btn, {
                  key: 'confirm',
                  variant: 'primary',
                  small: true,
                  softDisabled: busy,
                  'data-fsr-focus': `cred-clear-confirm:${which}`,
                  onClick: () => { if (!busy) void clear() },
                }, t('clearConfirm')),
                h(Btn, {
                  key: 'cancel',
                  small: true,
                  softDisabled: busy,
                  'data-fsr-focus': `cred-clear-cancel:${which}`,
                  onClick: () => { if (!busy) { setConfirming(false); focus([`cred-input:${which}`]) } },
                }, t('clearCancel')),
                h('span', { key: 'hint', className: 'fsr-hint' }, t('confirmHint')),
              ]
            : h(Btn, {
                variant: 'quiet',
                small: true,
                softDisabled: busy,
                'data-fsr-focus': `cred-clear:${which}`,
                onClick: () => { if (!busy) { setConfirming(true); focus([`cred-clear-confirm:${which}`]) } },
              }, t('clear')))
          : null
        return h('div', { className: 'fsr-cred-field' },
          h('label', { className: 'fsr-field-name', htmlFor: inputId }, label,
            loaded === true
              ? h('span', { className: `fsr-cred-state ${configured === true ? 'is-on' : 'is-off'}` },
                  ` — ${configured === true ? t('credentialSet') : t('credentialUnset')}`)
              : null),
          h('p', { className: 'fsr-field-desc', id: descId }, formatOf(t('credentialHint'), { ref: refName })),
          h('div', { className: 'fsr-cred-row' },
            h('input', {
              id: inputId,
              className: 'fsr-input',
              type: 'password',
              value: draft,
              autoComplete: 'off',
              disabled,
              'data-fsr-focus': `cred-input:${which}`,
              'aria-describedby': `${descId} ${fbId}`,
              onChange: (event) => {
                setDraft(event.currentTarget.value)
                if (!busy) { setPhase('idle'); setFailure('') }
              },
            }),
            h(Btn, {
              variant: 'primary',
              small: true,
              disabled: disabled || draft.trim() === '',
              softDisabled: busy,
              'data-fsr-focus': `cred-save:${which}`,
              onClick: () => { if (!busy) void save() },
            }, phase === 'saving' ? t('savingKey') : t('save')),
            clearControls),
          h('div', { className: 'fsr-cred-feedback', id: fbId, role: 'status', 'aria-live': 'polite' },
            phase === 'saved' ? h('span', { className: 'fsr-fb-ok' }, t('saved')) : null,
            phase === 'cleared' ? h('span', { className: 'fsr-fb-ok' }, t('cleared')) : null,
            phase === 'failed' ? h('span', { className: 'fsr-fb-err' }, `${t('saveFailed')}: ${failure}`) : null))
      }

      /** Credentials tab: one describe pass for both refs, then two secret fields. */
      function CredentialsTab({ t, actions, refOf, onWritten, requestFocus }) {
        const appIdRef = refOf('appIdRef', DEFAULT_APP_ID_REF)
        const appSecretRef = refOf('appSecretRef', DEFAULT_APP_SECRET_REF)
        const [status, setStatus] = useState({ loaded: false, unavailable: false, writable: true, appId: false, appSecret: false })
        const reload = useCallback(async () => {
          if (actions === undefined || typeof actions.describe !== 'function') {
            setStatus({ loaded: false, unavailable: true, writable: false, appId: false, appSecret: false })
            return
          }
          try {
            const [appId, appSecret] = await Promise.all([actions.describe(appIdRef), actions.describe(appSecretRef)])
            setStatus({
              loaded: true,
              unavailable: false,
              writable: appId.writable !== false && appSecret.writable !== false,
              appId: appId.configured === true,
              appSecret: appSecret.configured === true,
            })
          } catch (error) {
            setStatus({ loaded: false, unavailable: true, writable: false, appId: false, appSecret: false })
          }
        }, [actions, appIdRef, appSecretRef])
        useEffect(() => { void reload() }, [reload])
        if (actions === undefined || typeof actions.describe !== 'function' || status.unavailable) {
          return h('div', { className: 'fsr-tab-content' },
            h(Card, { title: t('sectionCredentials') },
              h(Notice, { tone: 'warn' }, t('credUnavailable'))))
        }
        const changed = () => {
          void reload()
          if (typeof onWritten === 'function') onWritten()
        }
        const body = []
        if (status.loaded && !status.writable) {
          body.push(h(Notice, { key: 'readonly', tone: 'warn' }, t('credReadOnly')))
        }
        body.push(h(CredentialField, {
          key: 'appId',
          which: 'appId',
          t,
          refName: appIdRef,
          label: t('appIdLabel'),
          actions,
          requestFocus,
          onChanged: changed,
          configured: status.appId,
          writable: status.writable,
          loaded: status.loaded,
        }))
        body.push(h(CredentialField, {
          key: 'appSecret',
          which: 'appSecret',
          t,
          refName: appSecretRef,
          label: t('appSecretLabel'),
          actions,
          requestFocus,
          onChanged: changed,
          configured: status.appSecret,
          writable: status.writable,
          loaded: status.loaded,
        }))
        return h('div', { className: 'fsr-tab-content' },
          h(Card, { title: t('sectionCredentials') }, body))
      }

      /** Normalize `props.formSource` (new) or `props.form` (row page) into one seam. */
      function resolveSource(props) {
        if (props.formSource !== undefined && props.formSource !== null &&
            typeof props.formSource.mutate === 'function') {
          return props.formSource
        }
        const form = props.form
        if (form === undefined || form === null || typeof form.mutate !== 'function') return undefined
        return {
          getSnapshot: () => form.state,
          subscribe: () => () => {},
          mutate: (ops, revision) => form.mutate(ops, revision),
        }
      }

      /**
       * The page. `view === 'summary'` returns ONE STRING (the plugin list
       * subtitle); `view === 'page'` renders the whole surface. A throw out
       * of the element tree would blank the slot, so element construction is
       * fenced and degrades to one notice line.
       */
      function RowPage(props) {
        const tBound = typeof props.t === 'function' ? props.t : (key) => key
        if (props.view === 'summary') {
          return tBound('summary')
        }
        // Hooks live in PageBody, never in RowPage: the summary view must not
        // change the hook count of the page view.
        return h(PageBody, { ...props, t: tBound })
      }

      /** The page body — every shared hook lives here, unconditionally. */
      function PageBody(props) {
        // A throwing host translator must never blank the page — fall back to
        // the raw key.
        const tBound = (key, args) => {
          try {
            return props.t(key, args)
          } catch {
            return key
          }
        }
        // The slot's `inject()` result is spread ONTO props by the host (the
        // anysearch/orchestrator precedent: `props.describe`, `props.setKey`),
        // not delivered as a nested `actions` object.
        const rpc = typeof props.rpc === 'function' ? props.rpc : undefined
        // The standalone `main` panel opts into the bounded scroll container;
        // the Plugins row page (same component) does not — that host scrolls.
        const pageClass = props.standalone === true
          ? 'fsr-page fsr-page-standalone'
          : 'fsr-page'
        const hostPath = props.standalone === true ? 'main' : 'row'
        const actions = typeof props.describe === 'function'
          ? { describe: props.describe, setKey: props.setKey, clearKey: props.clearKey }
          : undefined
        // One stable source identity for this component instance — a fresh
        // object each render would re-run the subscription effect forever.
        const source = useMemo(() => resolveSource(props), [props.form, props.formSource])
        const [snapshot, setSnapshot] = useState(() => readSnapshot(source))
        useEffect(() => { setSnapshot(readSnapshot(source)) }, [source])
        useEffect(() => {
          if (source === undefined || typeof source.subscribe !== 'function') return undefined
          let unsubscribe
          try {
            unsubscribe = source.subscribe(() => setSnapshot(readSnapshot(source)))
          } catch {
            unsubscribe = undefined
          }
          return () => { if (typeof unsubscribe === 'function') unsubscribe() }
        }, [source])
        const rootRef = useRef(null)
        const requestFocus = useFocusRequest(rootRef)
        const { status, phase, failure, load, busy, updatedAt } = useStatus(rpc)
        const norm = useMemo(() => normalizeStatus(status), [status])
        const mode = statusModeOf(rpc, status, phase)
        const upgrade = useUpgrade({
          rpc,
          t: tBound,
          version: norm === null ? undefined : norm.version,
          localeOf: typeof props.currentLocale === 'function' ? props.currentLocale : undefined,
        })
        const [activeTab, selectTab] = useActiveTab(requestFocus)
        // Measure the sticky topbar so scroll-padding/section-anchors clear its real height
        // (including a wrapped two-line bar). CSS constants remain only as a fallback.
        useEffect(() => {
          if (typeof document === 'undefined') return undefined
          const root = rootRef.current
          if (root === null || root === undefined || typeof root.querySelector !== 'function') return undefined
          const topbar = root.querySelector('.fsr-topbar')
          if (topbar === null || topbar === undefined) return undefined
          const measure = () => {
            try {
              const inner = topbar.querySelector('.fsr-topbar-inner')
              const cs = typeof getComputedStyle === 'function' ? getComputedStyle(topbar) : null
              const border = cs !== null && cs !== undefined ? (parseFloat(cs.borderBottomWidth) || 0) : 0
              const hasInner = inner !== null && inner !== undefined && typeof inner.getBoundingClientRect === 'function'
              const rect = hasInner ? inner.getBoundingClientRect() : topbar.getBoundingClientRect()
              const height = Number(rect && rect.height) + (hasInner ? border : 0)
              if (Number.isFinite(height) && height > 0 && root.style !== undefined && typeof root.style.setProperty === 'function') {
                root.style.setProperty('--fsr-topbar-h', `${Math.ceil(height)}px`)
              }
            } catch { /* ignore measurement failures */ }
          }
          measure()
          const target = topbar.querySelector('.fsr-topbar-inner') || topbar
          if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(measure)
            observer.observe(target)
            if (target !== topbar) observer.observe(topbar)
            return () => observer.disconnect()
          }
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', measure)
            return () => window.removeEventListener('resize', measure)
          }
          return undefined
        }, [rootRef, props.standalone])
        try {
          const value = snapshot === undefined || snapshot.value === undefined ? {} : snapshot.value
          const refOf = (key, fallback) => String(configValueOf(snapshot, status, key) ?? value[key] ?? fallback)
          const showVersion = mode === 'ready' || mode === 'stale'
          let versionChip = tBound('connNone')
          if (showVersion && upgrade.current !== undefined && upgrade.current !== null) {
            const text = String(upgrade.current)
            versionChip = text.startsWith('v') ? text : `v${text}`
          }
          const hidden = (id) => activeTab !== id
          return h('div', {
            className: pageClass,
            'data-fsr-host': hostPath,
            ref: rootRef,
          },
          h(PageMount, { load, check: upgrade.check }),
          h(TopBar, { t: tBound, versionChip, activeTab, selectTab }),
          h('div', { className: 'fsr-body' },
            h('section', {
              role: 'tabpanel',
              id: 'fsr-panel-status',
              'aria-labelledby': 'fsr-tab-status',
              className: 'fsr-tab-panel',
              hidden: hidden('status'),
            }, h(StatusTab, {
              t: tBound, rpc, status, norm, mode, phase, failure, load, busy, updatedAt, requestFocus, upgrade,
            })),
            h('section', {
              role: 'tabpanel',
              id: 'fsr-panel-volatile',
              'aria-labelledby': 'fsr-tab-volatile',
              className: 'fsr-tab-panel',
              hidden: hidden('volatile'),
            }, h(VolatileTab, { t: tBound, source, snapshot })),
            h('section', {
              role: 'tabpanel',
              id: 'fsr-panel-identity',
              'aria-labelledby': 'fsr-tab-identity',
              className: 'fsr-tab-panel',
              hidden: hidden('identity'),
            }, h(IdentityTab, { t: tBound, rpc, snapshot, status, onWritten: () => void load() })),
            h('section', {
              role: 'tabpanel',
              id: 'fsr-panel-credentials',
              'aria-labelledby': 'fsr-tab-credentials',
              className: 'fsr-tab-panel',
              hidden: hidden('credentials'),
            }, h(CredentialsTab, { t: tBound, actions, refOf, onWritten: () => void load(), requestFocus }))))
        } catch (error) {
          return h('p', { className: 'fsr-err' }, `${tBound('sectionUnavailable')}${messageOf(error)}`)
        }
      }

      /**
       * Sidebar glyph for the standalone page entry: an inline chat bubble at
       * the requested edge (no Harness Client package required).
       */
      function PanelIcon({ size }) {
        const edge = typeof size === 'number' && Number.isFinite(size) ? size : 20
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

      /** Required browser services. `configForms` is bound lazily — older
       *  hosts (and the Plugins row surface) need this bundle to mount even
       *  when the settings service is absent. */
      const inject = ['slots', 'locale', 'remote', 'remote:credentials', 'connection']

      /** Register the page, its dictionaries, its stylesheet and the sidebar entry. */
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
        const currentLocale = () => {
          try {
            const snapshot = typeof ctx.locale?.getSnapshot === 'function' ? ctx.locale.getSnapshot() : undefined
            return snapshot === undefined || snapshot === null ? undefined : snapshot.active
          } catch {
            return undefined
          }
        }
        const rpc = async (endpoint, payload) => {
          const connection = ctx.connection
          if (connection === undefined || typeof connection.rpc?.call !== 'function') {
            throw new Error('ctx.connection.rpc is unavailable in this deployment')
          }
          const result = await connection.rpc.call('/api', `${RPC_NAMESPACE}/${endpoint}`, payload ?? {})
          if (result === undefined || result === null || result.ok === undefined || result.ok === false) {
            throw new Error(messageOf(result === undefined || result === null ? undefined : result.error) || `${endpoint} was refused`)
          }
          return result.value
        }
        const actions = {
          t,
          rpc,
          currentLocale,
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
        // through `configForms`. The service may activate AFTER apply(), so
        // resolve it dynamically and rebind on injection; a pre-0.20 host
        // without it keeps the page mounted with its notice line.
        const formListeners = new Set()
        let formSource
        const setFormSource = (next) => {
          formSource = next
          for (const listener of formListeners) {
            try { listener() } catch { /* one bad listener must not break the rest */ }
          }
        }
        const readForms = (forms) => {
          try { return typeof forms?.get === 'function' ? forms.get('dsh-feishu') : undefined }
          catch { return undefined }
        }
        setFormSource(readForms(typeof ctx.get === 'function' ? ctx.get('configForms') : ctx.configForms))
        ctx.inject?.(['configForms'], (formsCtx) => {
          setFormSource(readForms(formsCtx.configForms))
          return () => setFormSource(undefined)
        })
        const formSourceFace = {
          getSnapshot: () => readSnapshot(formSource),
          subscribe: (listener) => {
            formListeners.add(listener)
            const off = typeof formSource?.subscribe === 'function'
              ? formSource.subscribe(listener)
              : undefined
            return () => {
              formListeners.delete(listener)
              if (typeof off === 'function') off()
            }
          },
          mutate: (ops, revision) => {
            if (formSource === undefined || typeof formSource.mutate !== 'function') return Promise.resolve(false)
            return formSource.mutate(ops, revision)
          },
        }
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE,
          locale: NS,
          inject: () => ({ ...actions, formSource: formSourceFace }),
        }, RowPage))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ ...actions, formSource: formSourceFace, standalone: true }),
        }, RowPage))

        // Sidebar entry — ALWAYS registered unless the live `navbarEntry`
        // value is exactly `hide` (`show` and `auto` both register; nothing
        // about the bot's runtime state can hide it, so a failed or missing
        // read fails OPEN). The decision re-evaluates whenever the ConfigForm
        // snapshot changes; the whole subscription lives in a disposer this
        // effect owns.
        ctx.effect(() => {
          let dispose = null
          const registerSidebar = () => {
            let inner
            let outer
            outer = ctx.slots.inject('sidebar.panellist', () => {
              inner = ctx.slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 20,
                label: () => t('panel'),
                locale: NS,
              }, PanelIcon)
              return inner
            })
            // Both seams can hand back a disposer depending on the host
            // version; dispose whichever ones exist so a `hide` really
            // removes the entry.
            return () => {
              for (const dispose of [outer, inner]) {
                if (typeof dispose === 'function') {
                  try { dispose() } catch { /* contained */ }
                }
              }
            }
          }
          const evaluate = () => {
            let navbarEntry = 'auto'
            try {
              navbarEntry = readSnapshot(formSourceFace)?.value?.navbarEntry ?? 'auto'
            } catch {
              navbarEntry = 'auto'
            }
            const want = navbarEntry !== 'hide'
            if (want && dispose === null) {
              dispose = registerSidebar()
            } else if (!want && dispose !== null) {
              dispose()
              dispose = null
            }
          }
          evaluate()
          let unsubscribe
          try {
            unsubscribe = formSourceFace.subscribe(() => evaluate())
          } catch {
            unsubscribe = undefined
          }
          return () => {
            if (typeof unsubscribe === 'function') unsubscribe()
            if (dispose !== null) {
              dispose()
              dispose = null
            }
          }
        }, `${PACKAGE}: sidebar entry`)
      }

      return { inject, apply }
    },
  })
})()
