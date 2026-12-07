/**
 * Inbound command classification — the pure routing table. Mirrors the design
 * doc §4 three-way split:
 *
 * - bot-owned mirrors: /resume (picker), /new (detach), /status, /help,
 *   /stop, /feishu-plugin, /sub, /model — implemented here, no host
 *   involvement; plus the interactive adapters (/think /permission
 *   /select-skill /profile-switch) that present a selection card through the
 *   selector FW and apply the pick over an existing channel;
 * - host passthrough: a whitelist of agent-addressed dsh commands forwarded
 *   through ctx.commands.execute — currently EMPTY as a standing table (the
 *   former entries are interactive on the desktop and are answered with the
 *   "use the desktop" notice via REJECTED_COMMANDS); the /permission adapter
 *   hands its explicit `/permission <name>` form here directly;
 * - rejected: two refuse tiers answered with a desktop pointer —
 *   TUI_PI_COMMANDS (owned by the desktop dsh-tui-pi plugin) and
 *   UNADAPTED_COMMANDS (exist in the runtime, no phone UI yet).
 *
 * Anything else — including syntactically-valid but unregistered slash names —
 * falls through as a prompt, matching dsh's own "unknown command goes to the
 * model" behavior.
 */

/** What one inbound text becomes. */
export type Intent =
  | { kind: 'prompt'; text: string }
  | { kind: 'resume' }
  | { kind: 'resume-pick'; n: number }
  | { kind: 'new' }
  | { kind: 'status' }
  | { kind: 'mute' }
  | { kind: 'unmute' }
  | { kind: 'help' }
  | { kind: 'stop' }
  | { kind: 'sub'; n: number }
  | { kind: 'model' }
  | { kind: 'think' }
  | { kind: 'permission' }
  | { kind: 'select-skill' }
  | { kind: 'profile-switch' }
  | { kind: 'display'; target: 'think' | 'ask'; value: 'on' | 'off' }
  | { kind: 'btw'; line: string }
  | { kind: 'onboard' }
  | { kind: 'passthrough'; name: string; line: string }
  | { kind: 'rejected'; name: string }

/**
 * dsh commands forwarded verbatim to the host registry (design §4 透传表).
 * Deliberately EMPTY for now: the former entries are interactive on the
 * desktop (panels/selectors with no phone UI) — see UNADAPTED_COMMANDS.
 * A command becomes passthrough-eligible only when it acts on the
 * agent/session and returns plain text.
 */
export const PASSTHROUGH_COMMANDS: readonly string[] = []

/**
 * Commands owned by the desktop dsh-tui-pi plugin. Without that plugin they
 * do not exist in the runtime at all; with it they open desktop-only UI.
 * Either way the phone refuses them with a pointer to the desktop instead of
 * letting them fall through to the model as a prompt.
 */
export const TUI_PI_COMMANDS: readonly string[] = [
  'settings',
  'preset',
  'theme',
  'reload',
  'hotkeys',
  'model-sync',
  'export',
  'agents',
  'subagents',
  'profile-cfg',
  'login',
  'logout',
  'skills',
]

/**
 * Commands that exist in the dsh runtime (core or other plugins) but have no
 * phone adaptation yet — refused with a plain desktop pointer. Distinct tier
 * from TUI_PI_COMMANDS: these are not dsh-tui-pi's, so the reply must not
 * claim they are.
 */
export const UNADAPTED_COMMANDS: readonly string[] = [
  'goal',
  'dcp',
]

/** Union of both refuse tiers (classification treats them the same). */
export const REJECTED_COMMANDS: readonly string[] = [...TUI_PI_COMMANDS, ...UNADAPTED_COMMANDS]

/** Near-miss pointers for refused dsh-tui-pi commands with a phone-side stand-in. */
const TUI_PI_HINTS: Readonly<Record<string, string>> = {
  skills: '技能激活可直接用 /select-skill。',
  'profile-cfg': '切换已有 profile 可用 /profile-switch。',
}

/** The reply text for refused commands. */
export function refusedReply(name: string): string {
  if ((TUI_PI_COMMANDS as readonly string[]).includes(name)) {
    const hint = TUI_PI_HINTS[name]
    const base = `「/${name}」由桌面端 dsh-tui-pi 插件提供，手机端未适配，请在电脑端使用。`
    return hint === undefined ? base : `${base}提示：${hint}`
  }
  return `「/${name}」手机端暂未适配，请在电脑端操作。`
}

/** dsh's command-name charset: [a-z][a-z0-9_-]*. */
const COMMAND_RE = /^\/([a-z][a-z0-9_-]*)(?:\s+(.*))?$/s

/** Parse `/resume 3`-style arguments; undefined when the arg is not a plain int. */
function parseIntArg(rest: string | undefined): number | undefined {
  if (rest === undefined) return undefined
  const value = Number.parseInt(rest.trim(), 10)
  return Number.isInteger(value) && value >= 1 && String(value) === rest.trim() ? value : undefined
}

/**
 * Classify one inbound text. Slash-prefixed lines that parse as command names
 * route by the tables above; everything else is a prompt (also the fallback
 * for unknown commands, matching dsh's fall-through).
 */
export function classifyInbound(text: string): Intent {
  const trimmed = text.trim()
  if (trimmed === '') return { kind: 'prompt', text }
  if (!trimmed.startsWith('/')) return { kind: 'prompt', text: trimmed }

  const match = COMMAND_RE.exec(trimmed)
  if (match === null) {
    // Slash line that is not a bare command token (e.g. "/foo bar/baz") —
    // treat the whole line as a prompt like dsh does.
    return { kind: 'prompt', text: trimmed }
  }
  const name = match[1]!
  const rest = match[2]

  switch (name) {
    case 'resume': {
      const n = parseIntArg(rest)
      return n === undefined ? { kind: 'resume' } : { kind: 'resume-pick', n }
    }
    case 'new': return { kind: 'new' }
    case 'status':
      // /session is the TUI's info panel — the bot's mirror of it is /status.
    case 'session': return { kind: 'status' }
    // Mute toggles act on the CURRENTLY BOUND session; extra args are
    // ignored, exactly like /new and /model.
    case 'mute': return { kind: 'mute' }
    case 'unmute': return { kind: 'unmute' }
    case 'help': return { kind: 'help' }
    case 'stop': return { kind: 'stop' }
    case 'sub': {
      const n = parseIntArg(rest)
      return n === undefined ? { kind: 'prompt', text: trimmed } : { kind: 'sub', n }
    }
    case 'model': return { kind: 'model' }
    case 'think': return { kind: 'think' }
    case 'permission':
      // Bare /permission opens the preset picker (TUI parity); the explicit
      // `/permission <name>` form rides the passthrough execution directly.
      return rest === undefined || rest.trim() === ''
        ? { kind: 'permission' }
        : { kind: 'passthrough', name, line: trimmed }
    case 'select-skill': return { kind: 'select-skill' }
    case 'profile-switch': return { kind: 'profile-switch' }
    case 'btw': return { kind: 'btw', line: rest ?? '' }
    case 'feishu-onboard':
      // This plugin's own desktop one-shot config command. On the phone it
      // must NEVER fall through to the model as a prompt — answer with the
      // fixed desktop pointer instead.
      return { kind: 'onboard' }
    case 'feishu-plugin': {
      // Named after the plugin itself: ownership of phone-side commands
      // must be self-evident (a bare /display read as a dsh/TUI command
      // caused real confusion in live use).
      const args = (rest ?? '').trim().split(/\s+/)
      if (args[0] === 'think' && (args[1] === 'on' || args[1] === 'off')) {
        return { kind: 'display', target: 'think', value: args[1] }
      }
      // ask on|off rides the SAME display intent (a second display target, not
      // a new command kind): on = ask cards pop, off = silent (requests
      // delegate to the remaining surfaces).
      if (args[0] === 'ask' && (args[1] === 'on' || args[1] === 'off')) {
        return { kind: 'display', target: 'ask', value: args[1] }
      }
      return { kind: 'prompt', text: trimmed }
    }
    default:
      if (PASSTHROUGH_COMMANDS.includes(name)) return { kind: 'passthrough', name, line: trimmed }
      if (REJECTED_COMMANDS.includes(name)) {
        return { kind: 'rejected', name }
      }
      // Unknown command token → prompt (dsh fall-through semantics).
      return { kind: 'prompt', text: trimmed }
  }
}

/** The /help text. */
export function helpText(bound: boolean): string {
  const lines = [
    '**dsh-feishu — 手机驾驶舱**',
    bound ? '当前已绑定会话，直接发消息即派活（排队注入当前 turn 之后）。' : '当前未绑定会话。',
    '',
    '**会话**',
    '· /resume — 列出最近 10 个可恢复会话，点卡片进入',
    '· /resume N — 直接进入列表第 N 个会话',
    '· /new — 解绑当前会话（回到未绑定态）',
    '· /status — 绑定与运行状态',
    '· /mute — 屏蔽当前会话：其提问/审批不再发到手机（委托其他端）',
    '· /unmute — 解除当前会话的屏蔽',
    '· /stop — 停止当前正在运行的 turn',
    '· /btw 问题 — 主线运行中顺带问一句（旁路回答，卡片呈现，不进会话；空参回看上一条）',
    '· /sub N — 查看第 N 个子代理近况',
    '',
    '**派活**',
    '· 直接发消息注入会话；运行中的 turn 会被实时 steer',
    '· 直接发图片 — 下载后作为图像块进会话（模型需支持图像输入）',
    '· 回合卡片上的 ⛔ 停止 / ▶️ 继续 — 免打字快捷操作',
    '',
    '**群聊**',
    '· 把机器人拉进群并 @它 — 派活、命令与 DM 一致（仅允许名单成员可触发）',
    '· 在机器人正驱动的群里发图无需 @，直接进会话',
    '**模型与权限**（弹出选择卡，点选后按场景生效）',
    '· /model — 选模型（provider → model 两步卡片）',
    '· /think — 选推理档位（按当前模型支持的 effort）',
    '· /permission — 切换权限 preset',
    '· /profile-switch — 切换模型 profile（电脑端 /profile-cfg 维护）',
    '',
    '**技能**',
    '· /select-skill — 列出可用技能，点选后激活到当前会话',
    '',
    '**本插件**',
    '· /feishu-onboard — 桌面端命令：扫码创建/绑定飞书应用并自动写好凭据与管理员（首次配置请回电脑端运行）',
    '· /feishu-plugin think on|off — 开关回复尾部的思考显示（默认开）',
    '· /feishu-plugin ask on|off — 开关提问/审批弹卡（默认开；off=静默，提问委托其他端）',
    '· /help — 显示本说明',
    '',
    '其余以 / 开头的内容会作为 prompt 发给模型；',
    '/settings /preset /theme /agents /skills /login 等由桌面端 dsh-tui-pi 提供，/goal /dcp 暂未适配——均请电脑端操作。',
  ]
  return lines.join('\n')
}
