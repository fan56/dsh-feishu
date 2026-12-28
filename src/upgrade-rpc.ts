/**
 * Standalone host-side upgrade route for the settings page's version chip.
 * `check` compares the installed version against npmjs `latest`; `run`
 * delegates the upgrade to the host's plugin manager (`updateBundle`), which
 * uses the pnpm configured for this profile and performs its own version,
 * compatibility, rollback and reload handling.
 *
 * NOTE: the live plugin registers `/api/feishu/upgrade` through panel-rpc.ts
 * (delegating to `deps.upgrade`). This module is the ALTERNATIVE standalone
 * registrar — index.ts deliberately does NOT call `registerUpgradeRpc`, so the
 * path is never registered twice. It is exported for hosts that want the
 * self-contained route + envelope instead of the panel-rpc delegation.
 *
 * The check asks npmjs first (mirrors lag, so "is there an update" must come
 * from the source of truth) and the upgrade asks npmjs first as well; the host
 * may fall back to its configured registries. The target version is still
 * passed explicitly so a lagging mirror can never satisfy it silently.
 *
 * Guards on `run`, in order: exact semver strictly newer than installed, a
 * host plugin manager exposing `updateBundle`, and a single-flight `running`
 * flag.
 *
 * @module @aiwayds/dsh-feishu/upgrade-rpc
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseClientRequest } from './panel-rpc.ts'
import { UpgradeRpcError } from './upgrade-error.ts'

export { UpgradeRpcError }

/** Exact path of the standalone upgrade endpoint. */
export const UPGRADE_API_PATH = '/api/feishu/upgrade'
/** Envelope `method`: the path without the `/api/` prefix. */
const METHOD = UPGRADE_API_PATH.slice('/api/'.length)
/** The chip checks and upgrades exactly this package. */
export const PACKAGE_NAME = '@aiwayds/dsh-feishu'
/** dist-tags is tiny; the full packument is megabytes. */
export const DIST_TAGS_URL = 'https://registry.npmjs.org/-/package/@aiwayds%2fdsh-feishu/dist-tags'
const CHECK_TIMEOUT_MS = 8000
/** Upgrade targets are exact versions (optional prerelease/build), never ranges/tags. */
export const TARGET_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/** What `check` answers: installed version, npmjs latest, and the comparison. */
export interface UpgradeCheckReply {
  current: string
  latest: string
  updateAvailable: boolean
}

/** What `run` answers after a successful upgrade. */
export interface UpgradeRunReply {
  version: string
  application: 'applied' | 'restart-required'
  restartReason?: string
}

/**
 * Numeric-triple semver comparison: on an equal triple a prerelease ranks
 * below the release; two prereleases compare dot-separated identifiers
 * (numeric numerically and below alphanumeric). Malformed input is never newer.
 */
export function isNewerVersion(candidate: string, installed: string): boolean {
  const a = versionOf(candidate)
  const b = versionOf(installed)
  if (a === undefined || b === undefined) return false
  for (let i = 0; i < 3; i += 1) {
    if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i]
  }
  if (a.pre === undefined && b.pre === undefined) return false
  if (a.pre === undefined) return true
  if (b.pre === undefined) return false
  const idsA = a.pre.split('.')
  const idsB = b.pre.split('.')
  for (let i = 0; i < Math.max(idsA.length, idsB.length); i += 1) {
    const x = idsA[i]
    const y = idsB[i]
    if (x === undefined) return false
    if (y === undefined) return true
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const delta = Number(x) - Number(y)
      if (delta !== 0) return delta > 0
      continue
    }
    if (xNumeric !== yNumeric) return yNumeric
    if (x !== y) return x > y
  }
  return false
}

/** Strict semver parse (no leading zeros, no partial triples). */
export function versionOf(value: string): { nums: [number, number, number]; pre?: string } | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z][0-9A-Za-z.-]*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim())
  if (match === null) return undefined
  return { nums: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] }
}

/** This package's installed version, read from the package.json above lib/. */
export function installedVersionOf(moduleUrl: string): string {
  try {
    const raw = readFileSync(fileURLToPath(new URL('../package.json', moduleUrl)), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && typeof (parsed as { version?: unknown }).version === 'string') {
      return (parsed as { version: string }).version
    }
    return ''
  } catch {
    return ''
  }
}

/** The context slice this module reads; every service is optional. */
export interface UpgradeContext {
  get(name: string): unknown
  logger?: { warn?(format: string, ...args: unknown[]): void }
}

/** Local structural type for the host plugin manager; never imported from the host. */
export interface PluginManagerLike {
  updateBundle(name: string, version: string, options?: { registry?: string }): Promise<unknown>
}

export interface UpgradeServiceOptions {
  checkTimeoutMs?: number
}

/** UI language for upgrade-stage messages; anything else falls back to English. */
export type UpgradeLocale = 'zh' | 'en'

/** User-facing upgrade-stage copy, one entry per failure/success branch. */
export const UPGRADE_MESSAGES = {
  invalid_target: {
    zh: '目标版本必须是比当前更新的精确版本号',
    en: 'The target must be an exact version newer than the installed one',
  },
  manager_missing: {
    zh: '当前宿主没有提供插件管理器，请到插件页升级',
    en: 'This host provides no plugin manager; upgrade from the Plugins page',
  },
  manager_no_update: {
    zh: '当前宿主的插件管理器不支持升级，请到插件页操作',
    en: "This host's plugin manager cannot upgrade; use the Plugins page",
  },
  in_progress: {
    zh: '升级正在进行中',
    en: 'An upgrade is already in progress',
  },
  host_rejected: {
    zh: '宿主拒绝了这次升级：{reason}',
    en: 'The host refused this upgrade: {reason}',
  },
  host_threw: {
    zh: '升级失败：{reason}',
    en: 'The upgrade failed: {reason}',
  },
  unrecognized: {
    zh: '升级失败：宿主返回了无法识别的结果',
    en: 'The upgrade failed: the host returned an unrecognized result',
  },
  unrecognized_value: {
    zh: '升级失败：宿主返回了无法识别的结果（{value}）',
    en: 'The upgrade failed: the host returned an unrecognized result ({value})',
  },
  cancelled: {
    zh: '升级被取消，插件可能已被停用。请到插件页检查后重试。',
    en: 'The upgrade was cancelled and the plugin may be disabled. Check the Plugins page and try again.',
  },
  remove_failed: {
    zh: '升级在停用旧版本时失败，插件已被停用。请到插件页重新启用或重新安装。原因：{reason}',
    en: 'The upgrade failed while disabling the old version, and the plugin is now disabled. Re-enable or reinstall it from the Plugins page. Reason: {reason}',
  },
  install_failed_restored: {
    zh: '安装新版本失败，已恢复到原版本。原因：{reason}',
    en: 'Installing the new version failed; the previous version was restored. Reason: {reason}',
  },
  install_failed_restored_restart: {
    zh: '安装新版本失败，已恢复到原版本，重启后生效。原因：{reason}',
    en: 'Installing the new version failed; the previous version was restored and takes effect after a restart. Reason: {reason}',
  },
  install_failed_unrecovered: {
    zh: '安装新版本失败，原版本也未能恢复。请到插件页重新安装。原因：{reason}',
    en: 'Installing the new version failed and the previous version could not be restored. Reinstall it from the Plugins page. Reason: {reason}',
  },
  install_failed: {
    zh: '安装新版本失败。原因：{reason}',
    en: 'Installing the new version failed. Reason: {reason}',
  },
} as const

export type UpgradeMessageKey = keyof typeof UPGRADE_MESSAGES

const HOST_ERROR_REASONS: Record<string, { zh: string; en: string }> = {
  'incompatible-version': {
    zh: '与当前 dsh 版本不兼容',
    en: 'incompatible with the current dsh version',
  },
  'unsupported-platform': {
    zh: '不支持当前平台',
    en: 'not supported on this platform',
  },
  'not-bundle': {
    zh: '该版本不是可安装的插件包',
    en: 'that version is not an installable plugin bundle',
  },
  'invalid-spec': {
    zh: '该安装来源不支持升级',
    en: 'this install source cannot be upgraded',
  },
  'not-found': {
    zh: '版本不存在',
    en: 'version not found',
  },
  'operation-error': {
    zh: '查询或安装失败',
    en: 'the registry or install operation failed',
  },
}

function normalizeLocale(value: unknown): UpgradeLocale {
  return value === 'zh' ? 'zh' : 'en'
}

/** Render one table entry, substituting `{name}` placeholders from params. */
export function upgradeMessage(
  locale: UpgradeLocale | string | undefined,
  key: UpgradeMessageKey,
  params: Record<string, string> = {},
): string {
  const entry = UPGRADE_MESSAGES[key]
  const template = normalizeLocale(locale) === 'zh' ? entry.zh : entry.en
  return template.replace(/\{([a-z_]+)\}/g, (match, name: string) => params[name] ?? match)
}

function hostReasonOf(code: string, locale: UpgradeLocale): string {
  const known = HOST_ERROR_REASONS[code]
  if (known !== undefined) return locale === 'zh' ? known.zh : known.en
  return locale === 'zh' ? `宿主错误 ${code}` : `host error ${code}`
}

/**
 * The service behind the upgrade endpoint. Plain class (not a cordis Service):
 * every ambient dependency (fetch, plugin manager) arrives through the
 * constructor so tests can stub it. check/run throw UpgradeRpcError on failure;
 * the route handler wraps that into the error envelope.
 */
export class UpgradeService {
  private readonly ctx: UpgradeContext
  private readonly fetchImpl: typeof fetch
  private readonly moduleUrl: string
  private readonly options: UpgradeServiceOptions
  private readonly managerOf: () => unknown
  /** One upgrade at a time, process-wide. */
  private running = false

  constructor(
    ctx: UpgradeContext,
    fetchImpl: typeof fetch = fetch,
    moduleUrl: string = import.meta.url,
    managerOf: () => unknown = () => ctx.get('pluginManager'),
    options: UpgradeServiceOptions = {},
  ) {
    this.ctx = ctx
    this.fetchImpl = fetchImpl
    this.moduleUrl = moduleUrl
    this.managerOf = managerOf
    this.options = options
  }

  /** Compare the installed version with npmjs `latest`. Throws on failure. */
  async check(): Promise<UpgradeCheckReply> {
    const current = installedVersionOf(this.moduleUrl)
    if (current === '') throw new UpgradeRpcError('io_error', 'cannot read the installed package version')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.options.checkTimeoutMs ?? CHECK_TIMEOUT_MS)
    let tags: unknown
    try {
      const response = await this.fetchImpl(DIST_TAGS_URL, { signal: controller.signal, redirect: 'error' })
      if (!response.ok) throw new UpgradeRpcError('upstream_error', `registry answered ${response.status}`)
      try {
        tags = await response.json()
      } catch {
        throw new UpgradeRpcError('upstream_error', 'registry body is not JSON')
      }
    } catch (error) {
      if (error instanceof UpgradeRpcError) throw error
      throw new UpgradeRpcError('upstream_unavailable', error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
    }
    const latest = distTagLatestOf(tags)
    if (latest === '') throw new UpgradeRpcError('upstream_error', 'registry reply has no latest dist-tag')
    return { current, latest, updateAvailable: isNewerVersion(latest, current) }
  }

  /** Guarded upgrade of this package through the host plugin manager. */
  async run(target: string, locale: UpgradeLocale = 'en'): Promise<UpgradeRunReply> {
    const lang = normalizeLocale(locale)
    const version = exactVersionOf(target)
    if (version === undefined) throw new UpgradeRpcError('invalid_target', upgradeMessage(lang, 'invalid_target'))
    const current = installedVersionOf(this.moduleUrl)
    if (current === '' || !isNewerVersion(version, current)) {
      throw new UpgradeRpcError('invalid_target', upgradeMessage(lang, 'invalid_target'))
    }
    let manager: unknown
    try {
      manager = this.managerOf()
    } catch {
      throw new UpgradeRpcError('host_manager_unavailable', upgradeMessage(lang, 'manager_missing'))
    }
    if (manager === null || typeof manager !== 'object') {
      throw new UpgradeRpcError('host_manager_unavailable', upgradeMessage(lang, 'manager_missing'))
    }
    const updateBundle = (manager as { updateBundle?: unknown }).updateBundle
    if (typeof updateBundle !== 'function') {
      throw new UpgradeRpcError('host_manager_unavailable', upgradeMessage(lang, 'manager_no_update'))
    }
    if (this.running) throw new UpgradeRpcError('upgrade_in_progress', upgradeMessage(lang, 'in_progress'))
    this.running = true
    try {
      let reply: unknown
      try {
        reply = await (updateBundle as PluginManagerLike['updateBundle']).call(manager, PACKAGE_NAME, version, {
          registry: 'https://registry.npmjs.org',
        })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, 'host_threw', { reason }))
      }
      return interpretUpdateReply(reply, version, lang)
    } finally {
      this.running = false
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function exactVersionOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!TARGET_PATTERN.test(trimmed)) return undefined
  return versionOf(trimmed) === undefined ? undefined : trimmed
}

function displayValue(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    const json = JSON.stringify(value)
    return json === undefined ? String(value) : json
  } catch {
    return String(value)
  }
}

function codesOfDiagnostic(diagnostic: unknown): string[] {
  if (typeof diagnostic !== 'string') return []
  const matches = diagnostic.match(/\b(?:ERR_[A-Z0-9_]+|E\d{3})\b/g)
  if (matches === null) return []
  const unique: string[] = []
  for (const match of matches) {
    if (!unique.includes(match)) unique.push(match)
    if (unique.length === 5) break
  }
  return unique
}

function withCodes(reason: string, codes: string[]): string {
  return codes.length === 0 ? reason : `${reason}（${codes.join(' ')}）`
}

function incompatibleLineOf(item: unknown, locale: UpgradeLocale): string | undefined {
  if (!isRecord(item)) return undefined
  const name = typeof item.name === 'string' ? item.name : ''
  if (name === '') return undefined
  const version = typeof item.version === 'string' ? item.version : ''
  const head = version === '' ? name : `${name}@${version}`
  const rawRequirements = isRecord(item.requirements) ? item.requirements : {}
  const requirements = Object.entries(rawRequirements)
    .filter(([, requirement]) => typeof requirement === 'string' && requirement !== '')
    .map(([key, requirement]) => `${key} ${String(requirement)}`)
  if (requirements.length === 0) {
    return locale === 'zh'
      ? `${head} 不满足当前 dsh 版本要求`
      : `${head} does not meet the current dsh version requirements`
  }
  return locale === 'zh'
    ? `${head} 不满足要求：${requirements.join('；')}`
    : `${head} does not meet: ${requirements.join('; ')}`
}

function checkReasonOf(
  error: Record<string, unknown>,
  locale: UpgradeLocale,
  code: string,
  codes: string[],
): string {
  let reason = hostReasonOf(code, locale)
  const separator = locale === 'zh' ? '；' : '; '
  const lines = Array.isArray(error.incompatible)
    ? error.incompatible
      .map(item => incompatibleLineOf(item, locale))
      .filter((line): line is string => line !== undefined)
    : []
  const platforms = Array.isArray(error.platforms)
    ? error.platforms.filter((platform): platform is string => typeof platform === 'string')
    : []
  if (lines.length > 0) {
    reason = `${reason}${locale === 'zh' ? '：' : ': '}${lines.join(separator)}`
  } else if (platforms.length > 0) {
    const platformText = locale === 'zh'
      ? `仅支持以下平台：${platforms.join('、')}`
      : `Supported platforms: ${platforms.join(', ')}`
    reason = `${reason}${locale === 'zh' ? '：' : ': '}${platformText}`
  }
  return withCodes(reason, codes)
}

function failureFieldsOf(error: Record<string, unknown>): {
  code?: string
  codes: string[]
  incompatible?: unknown[]
  platforms?: string[]
} {
  const fields: {
    code?: string
    codes: string[]
    incompatible?: unknown[]
    platforms?: string[]
  } = { codes: codesOfDiagnostic(error.diagnostic) }
  if (typeof error.code === 'string' && error.code !== '') fields.code = error.code
  if (Array.isArray(error.incompatible)) fields.incompatible = error.incompatible
  if (Array.isArray(error.platforms)) {
    const platforms = error.platforms.filter((platform): platform is string => typeof platform === 'string')
    if (platforms.length > 0) fields.platforms = platforms
  }
  return fields
}

/**
 * Interpret the host plugin manager's `updateBundle` reply. Pure: only reads
 * its inputs and only ever throws UpgradeRpcError.
 */
export function interpretUpdateReply(reply: unknown, target: string, locale: UpgradeLocale = 'en'): UpgradeRunReply {
  const lang = normalizeLocale(locale)
  try {
    if (!isRecord(reply) || !isRecord(reply.result)) {
      throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, 'unrecognized'))
    }
    const step = reply.step
    if (step !== 'check' && step !== 'remove' && step !== 'install') {
      throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, 'unrecognized'))
    }
    const result = reply.result
    const application = result.application
    if (application === 'applied' || application === 'restart-required') {
      if (step !== 'install') {
        throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, 'unrecognized'))
      }
      const reported = exactVersionOf(result.version)
      const fallbackTarget = exactVersionOf(target)
      const version = reported ?? fallbackTarget ?? target
      if (application === 'restart-required' && typeof result.restartReason === 'string') {
        return { version, application, restartReason: result.restartReason }
      }
      return { version, application }
    }
    const resultError = isRecord(result.error) ? result.error : {}
    const failure = failureFieldsOf(resultError)
    if (application === 'failed') {
      const code = failure.code ?? 'unknown'
      if (step === 'check') {
        const reason = checkReasonOf(resultError, lang, code, failure.codes)
        const details: Record<string, unknown> = { step: 'check' }
        if (failure.code !== undefined) details.code = failure.code
        if (failure.incompatible !== undefined) details.incompatible = failure.incompatible
        if (failure.platforms !== undefined) details.platforms = failure.platforms
        if (failure.codes.length > 0) details.codes = failure.codes
        throw new UpgradeRpcError('host_rejected', upgradeMessage(lang, 'host_rejected', { reason }), details)
      }
      const reason = withCodes(code, failure.codes)
      if (step === 'remove') {
        const details: Record<string, unknown> = { step: 'remove' }
        if (failure.code !== undefined) details.code = failure.code
        if (failure.codes.length > 0) details.codes = failure.codes
        throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, 'remove_failed', { reason }), details)
      }
      const rawRestore = reply.restore
      let key: UpgradeMessageKey = 'install_failed'
      let restoreSummary: Record<string, unknown> | undefined
      if (isRecord(rawRestore)) {
        const restoreApplication = typeof rawRestore.application === 'string' && rawRestore.application !== ''
          ? rawRestore.application
          : 'unknown'
        restoreSummary = { application: restoreApplication }
        const restoreError = isRecord(rawRestore.error) ? rawRestore.error : {}
        if (typeof restoreError.code === 'string' && restoreError.code !== '') {
          restoreSummary.code = restoreError.code
        }
        if (restoreApplication === 'applied') key = 'install_failed_restored'
        else if (restoreApplication === 'restart-required') key = 'install_failed_restored_restart'
        else key = 'install_failed_unrecovered'
      }
      const details: Record<string, unknown> = { step: 'install' }
      if (failure.code !== undefined) details.code = failure.code
      if (failure.codes.length > 0) details.codes = failure.codes
      if (restoreSummary !== undefined) details.restore = restoreSummary
      throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, key, { reason }), details)
    }
    if (application === 'cancelled') {
      const details: Record<string, unknown> = { step }
      if (failure.code !== undefined) details.code = failure.code
      throw new UpgradeRpcError('upgrade_cancelled', upgradeMessage(lang, 'cancelled'), details)
    }
    const value = displayValue(application).slice(0, 80)
    throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, 'unrecognized_value', { value }))
  } catch (error) {
    if (error instanceof UpgradeRpcError) throw error
    throw new UpgradeRpcError('upgrade_failed', upgradeMessage(lang, 'unrecognized'))
  }
}

function distTagLatestOf(tags: unknown): string {
  if (tags === null || typeof tags !== 'object') return ''
  const latest = (tags as { latest?: unknown }).latest
  return typeof latest === 'string' ? latest : ''
}

/** `{action:'check'}` or `{action:'run', target:'<semver>'}`, nothing else. */
function actionOfPayload(payload: unknown): { action: 'check' } | { action: 'run'; target: string; locale: UpgradeLocale } {
  if (!isRecord(payload)) throw new UpgradeRpcError('invalid_input', 'payload must be an object')
  for (const key of Object.keys(payload)) {
    if (key !== 'action' && key !== 'target' && key !== 'locale') {
      throw new UpgradeRpcError('invalid_input', `unknown parameter: ${key}`)
    }
  }
  if (payload.action === 'check' && payload.target === undefined) return { action: 'check' }
  if (payload.action === 'run') {
    if (typeof payload.target !== 'string' || payload.target.trim() === '') {
      throw new UpgradeRpcError('invalid_input', 'run needs a target version')
    }
    return { action: 'run', target: payload.target.trim(), locale: normalizeLocale(payload.locale) }
  }
  throw new UpgradeRpcError('invalid_input', 'action must be "check" or "run"')
}

/**
 * Register the self-contained upgrade route. A seam-less context skips
 * registration; every failure answers as a structured error envelope.
 * NOT called by the plugin's index.ts (panel-rpc.ts owns the live path).
 */
export function registerUpgradeRpc(ctx: {
  connection?: { fetch?: { register?(route: { path: string; methods: string[]; requestBody: string; fetch(request: Request): Promise<Response> }): void } }
  logger?: { warn?(message: string): void }
}, service: UpgradeService): void {
  const register = ctx.connection?.fetch?.register
  if (typeof register !== 'function') return
  register.call(ctx.connection?.fetch, {
    path: UPGRADE_API_PATH,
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
      let rpcId = isRecord(raw) && typeof raw.rpcId === 'string' ? raw.rpcId : undefined
      try {
        const envelope = await parseClientRequest(raw, METHOD)
        if (!envelope.success || envelope.data === undefined || envelope.data.method !== METHOD) {
          return Response.json({ error: 'invalid_rpc_envelope' }, { status: 400 })
        }
        if (typeof envelope.data.rpcId !== 'string' || envelope.data.rpcId.trim() === '') {
          return Response.json({ error: 'invalid_rpc_envelope' }, { status: 400 })
        }
        rpcId = envelope.data.rpcId
        request.signal.throwIfAborted()
        const action = actionOfPayload(envelope.data.payload)
        const value = action.action === 'check' ? await service.check() : await service.run(action.target, action.locale)
        return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
      } catch (error) {
        const record = error !== null && typeof error === 'object' ? error as { code?: unknown; message?: unknown; details?: unknown } : undefined
        const code = record !== undefined && typeof record.code === 'string' ? record.code : 'io_error'
        const message = error instanceof Error ? error.message : String(error)
        const details = record !== undefined && isRecord(record.details) ? record.details : {}
        return Response.json({
          type: 'server-response',
          rpcId,
          result: { ok: false, error: { code, message, details } },
        })
      }
    },
  })
}
