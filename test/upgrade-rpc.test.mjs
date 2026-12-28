/**
 * upgrade-rpc tests: version comparison, npmjs `check`, and the host-plugin-
 * manager `run` path. Every ambient dependency is injected — no real pnpm, no
 * network, no writes outside a mkdtemp tree under os.tmpdir().
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DIST_TAGS_URL,
  PACKAGE_NAME,
  UPGRADE_API_PATH,
  UpgradeRpcError,
  UPGRADE_MESSAGES,
  UpgradeService,
  interpretUpdateReply,
  isNewerVersion,
  registerUpgradeRpc,
  upgradeMessage,
} from '../lib/upgrade-rpc.js'

const tempDirs = []
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

/**
 * A fake installed plugin tree. `moduleUrl` deliberately points at a lib/
 * file that need not exist: installedVersionOf only resolves ../package.json.
 */
function makeTree({ version = '0.22.0' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-feishu-upgrade-test-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@aiwayds/dsh-feishu', version }))
  return {
    dir,
    moduleUrl: pathToFileURL(join(dir, 'lib', 'upgrade-rpc.js')).href,
  }
}

/** Service with no network, a deterministic ctx, and an injectable manager. */
function serviceFor(tree, { fetchImpl, ctx, managerOf, options = {} } = {}) {
  const fetchOrStub = fetchImpl ?? (async () => { throw new Error('network must be injected') })
  const baseCtx = ctx ?? { get: () => undefined }
  return new UpgradeService(
    baseCtx,
    fetchOrStub,
    tree.moduleUrl,
    managerOf ?? (() => baseCtx.get('pluginManager')),
    { checkTimeoutMs: 1000, ...options },
  )
}

async function captureError(promise) {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof UpgradeRpcError, `expected UpgradeRpcError, got ${String(error)}`)
    return error
  }
  assert.fail('expected run to reject')
}

async function rejectionOf(service, target = '0.23.0', locale = 'zh') {
  return captureError(service.run(target, locale))
}

function failedReply(step, error, restore) {
  const reply = { from: '0.22.0', to: '0.23.0', step, result: { application: 'failed', error } }
  if (restore !== undefined) reply.restore = restore
  return reply
}

function successReply({ application = 'applied', version = '0.23.0', restartReason } = {}) {
  const result = { application, version }
  if (restartReason !== undefined) result.restartReason = restartReason
  return { from: '0.22.0', to: version, step: 'install', result }
}

test('upgrade-rpc: standalone registrar exposes the one documented path', () => {
  assert.equal(UPGRADE_API_PATH, '/api/feishu/upgrade')
  registerUpgradeRpc({}, serviceFor(makeTree()))
  const routes = []
  registerUpgradeRpc({ connection: { fetch: { register: route => routes.push(route) } } }, serviceFor(makeTree()))
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, UPGRADE_API_PATH)
  assert.deepEqual(routes[0].methods, ['POST'])
  assert.equal(routes[0].requestBody, 'buffered')
})

// ------------------------------------------------------------ semver compare --

test('isNewerVersion handles release/prerelease boundaries', () => {
  assert.equal(isNewerVersion('0.23.0', '0.22.0'), true)
  assert.equal(isNewerVersion('0.22.0', '0.23.0'), false)
  assert.equal(isNewerVersion('0.22.0', '0.22.0'), false, 'equal is not newer')
  assert.equal(isNewerVersion('1.0.0', '0.99.99'), true)
  assert.equal(isNewerVersion('0.22.1', '0.22.0'), true)
})

test('isNewerVersion ranks a prerelease below its release and compares rc numbers numerically', () => {
  assert.equal(isNewerVersion('0.22.0-rc.1', '0.22.0'), false)
  assert.equal(isNewerVersion('0.22.0', '0.22.0-rc.1'), true)
  assert.equal(isNewerVersion('0.22.0-rc.10', '0.22.0-rc.2'), true)
  assert.equal(isNewerVersion('0.22.0-rc.2', '0.22.0-rc.10'), false)
  assert.equal(isNewerVersion('0.22.0-rc.2', '0.22.0-rc.2'), false)
  // SemVer 2.0.0 §11.4.4: longer prerelease wins when prefix identifiers match.
  assert.equal(isNewerVersion('1.0.0-alpha.1', '1.0.0-alpha'), true)
  assert.equal(isNewerVersion('1.0.0-alpha', '1.0.0-alpha.1'), false)
  // SemVer 2.0.0 §11.4.3: numeric identifiers rank below alphanumeric ones.
  assert.equal(isNewerVersion('1.0.0-alpha', '1.0.0-1'), true)
  assert.equal(isNewerVersion('1.0.0-1', '1.0.0-alpha'), false)
})

test('isNewerVersion never calls malformed input newer', () => {
  for (const bad of ['', '0.23', 'v0.23.0', 'latest', '^0.23.0', '0.23.0.1', '00.23.0', '0.23.x']) {
    assert.equal(isNewerVersion(bad, '0.22.0'), false, `${bad} must not be newer`)
    assert.equal(isNewerVersion('0.23.0', bad), false, `nothing is newer than ${bad}`)
  }
})

// -------------------------------------------------------------------- check --

test('UpgradeService.check parses dist-tags from the injected fetch', async () => {
  const tree = makeTree()
  const requests = []
  const service = serviceFor(tree, {
    fetchImpl: async (url, init) => {
      requests.push({ url, init })
      return { ok: true, json: async () => ({ latest: '0.23.0', beta: '0.24.0-beta.1' }) }
    },
  })
  assert.deepEqual(await service.check(), { current: '0.22.0', latest: '0.23.0', updateAvailable: true })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, DIST_TAGS_URL)
  assert.ok(requests[0].init.signal instanceof AbortSignal)
})

test('UpgradeService.check reports no update when latest is not newer', async () => {
  const service = serviceFor(makeTree(), {
    fetchImpl: async () => ({ ok: true, json: async () => ({ latest: '0.22.0' }) }),
  })
  assert.deepEqual(await service.check(), { current: '0.22.0', latest: '0.22.0', updateAvailable: false })
})

test('UpgradeService.check surfaces a network failure as UpgradeRpcError', async () => {
  const service = serviceFor(makeTree(), {
    fetchImpl: async () => { throw new Error('ENOTFOUND registry.npmjs.org') },
  })
  await assert.rejects(service.check(), error =>
    error instanceof UpgradeRpcError && error.code === 'upstream_unavailable' && /ENOTFOUND/.test(error.message))
})

// ---------------------------------------------------------------------- run --

test('UPGRADE_MESSAGES has non-empty, distinct zh and en text for every key', () => {
  const keys = Object.keys(UPGRADE_MESSAGES)
  assert.ok(keys.length >= 14, `expected the full table, got ${keys.length} keys`)
  for (const key of keys) {
    const entry = UPGRADE_MESSAGES[key]
    assert.equal(typeof entry.zh, 'string', key)
    assert.equal(typeof entry.en, 'string', key)
    assert.notEqual(entry.zh.trim(), '', `${key}.zh must not be empty`)
    assert.notEqual(entry.en.trim(), '', `${key}.en must not be empty`)
    assert.notEqual(entry.zh, entry.en, `${key} zh and en must differ`)
  }
})

test('S1 manager missing, managerOf throwing, or non-object manager → host_manager_unavailable', async () => {
  {
    const error = await rejectionOf(serviceFor(makeTree()), '0.23.0', 'zh')
    assert.equal(error.code, 'host_manager_unavailable')
    assert.equal(error.message, upgradeMessage('zh', 'manager_missing'))
  }
  {
    const service = serviceFor(makeTree(), { managerOf: () => { throw new Error('ctx getter exploded') } })
    const error = await rejectionOf(service, '0.23.0', 'zh')
    assert.equal(error.code, 'host_manager_unavailable')
    assert.equal(error.message, upgradeMessage('zh', 'manager_missing'))
  }
  {
    const service = serviceFor(makeTree(), { managerOf: () => null })
    const error = await rejectionOf(service, '0.23.0', 'en')
    assert.equal(error.code, 'host_manager_unavailable')
    assert.equal(error.message, upgradeMessage('en', 'manager_missing'))
  }
})

test('S2 manager without updateBundle → host_manager_unavailable with manager_no_update', async () => {
  const service = serviceFor(makeTree(), { managerOf: () => ({ other: true }) })
  const error = await rejectionOf(service, '0.23.0', 'zh')
  assert.equal(error.code, 'host_manager_unavailable')
  assert.equal(error.message, upgradeMessage('zh', 'manager_no_update'))
})

test('S3 check reject with incompatible → host_rejected with reason and details', async () => {
  const incompatible = [
    { name: '@aiwayds/dsh-feishu', version: '0.23.0', requirements: { 'engines.dsh': '>=0.4.0' } },
    { name: '@aiwayds/dsh-helper', version: '', requirements: {} },
    { version: '9.9.9' },
  ]
  const reply = {
    from: '0.22.0',
    to: '0.23.0',
    step: 'check',
    result: { application: 'failed', error: { code: 'incompatible-version', incompatible } },
  }
  let calls = 0
  const service = serviceFor(makeTree(), {
    managerOf: () => ({ updateBundle: async () => { calls += 1; return reply } }),
  })
  const error = await rejectionOf(service)
  assert.equal(error.code, 'host_rejected')
  assert.deepEqual(error.details, { step: 'check', code: 'incompatible-version', incompatible })
  assert.equal(error.message, upgradeMessage('zh', 'host_rejected', {
    reason: '与当前 dsh 版本不兼容：@aiwayds/dsh-feishu@0.23.0 不满足要求：engines.dsh >=0.4.0；@aiwayds/dsh-helper 不满足当前 dsh 版本要求',
  }))
  assert.equal(calls, 1)
})

test('S4 check reject with diagnostic extracts only codes and never leaks the diagnostic or paths', async () => {
  const diagnostic = 'pnpm failed E404 reading /Users/alice/.dsh/profiles/default/package.json ERR_PNPM_OTHER E404'
  const reply = failedReply('check', { code: 'operation-error', diagnostic })
  const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
  const error = await rejectionOf(service)
  assert.equal(error.code, 'host_rejected')
  assert.deepEqual(error.details, { step: 'check', code: 'operation-error', codes: ['E404', 'ERR_PNPM_OTHER'] })
  assert.equal(error.message, upgradeMessage('zh', 'host_rejected', {
    reason: '查询或安装失败（E404 ERR_PNPM_OTHER）',
  }))
  assert.ok(!error.message.includes(diagnostic))
  assert.ok(!error.message.includes('/Users'))
  assert.equal(error.details.diagnostic, undefined)
})

test('S5 check reject with platforms only → host_rejected; empty platforms omitted', async () => {
  {
    const reply = failedReply('check', { code: 'unsupported-platform', platforms: ['darwin', 'linux'] })
    const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
    const error = await rejectionOf(service)
    assert.equal(error.code, 'host_rejected')
    assert.deepEqual(error.details, { step: 'check', code: 'unsupported-platform', platforms: ['darwin', 'linux'] })
    assert.equal(error.message, upgradeMessage('zh', 'host_rejected', {
      reason: '不支持当前平台：仅支持以下平台：darwin、linux',
    }))
  }
  {
    const reply = failedReply('check', { code: 'unsupported-platform', platforms: [] })
    const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
    const error = await rejectionOf(service)
    assert.deepEqual(error.details, { step: 'check', code: 'unsupported-platform' })
    assert.equal(error.message, upgradeMessage('zh', 'host_rejected', { reason: '不支持当前平台' }))
  }
})

test('S6 remove failure → upgrade_failed with remove_failed message and no diagnostic leak', async () => {
  const diagnostic = 'EACCES writing /Users/bob/.dsh/profiles/default ERR_PNPM_EPERM'
  const reply = failedReply('remove', { code: 'operation-error', diagnostic })
  const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
  const error = await rejectionOf(service)
  assert.equal(error.code, 'upgrade_failed')
  assert.deepEqual(error.details, { step: 'remove', code: 'operation-error', codes: ['ERR_PNPM_EPERM'] })
  assert.equal(error.message, upgradeMessage('zh', 'remove_failed', {
    reason: 'operation-error（ERR_PNPM_EPERM）',
  }))
  assert.ok(!error.message.includes('/Users'))
})

test('S7 install failure restore variants are table-driven', async () => {
  const error = { code: 'operation-error', diagnostic: 'tarball 404' }
  const cases = [
    {
      name: 'no restore',
      reply: failedReply('install', error),
      key: 'install_failed',
      details: { step: 'install', code: 'operation-error' },
    },
    {
      name: 'restore applied',
      reply: failedReply('install', error, { application: 'applied', changed: true }),
      key: 'install_failed_restored',
      details: { step: 'install', code: 'operation-error', restore: { application: 'applied' } },
    },
    {
      name: 'restore restart-required',
      reply: failedReply('install', error, { application: 'restart-required' }),
      key: 'install_failed_restored_restart',
      details: { step: 'install', code: 'operation-error', restore: { application: 'restart-required' } },
    },
    {
      name: 'restore failed',
      reply: failedReply('install', error, {
        application: 'failed',
        error: { code: 'operation-error', diagnostic: 'still failing' },
      }),
      key: 'install_failed_unrecovered',
      details: {
        step: 'install',
        code: 'operation-error',
        restore: { application: 'failed', code: 'operation-error' },
      },
    },
    {
      name: 'restore is not an object',
      reply: failedReply('install', error, 'garbage'),
      key: 'install_failed',
      details: { step: 'install', code: 'operation-error' },
    },
    {
      name: 'restore without application',
      reply: failedReply('install', error, {}),
      key: 'install_failed_unrecovered',
      details: { step: 'install', code: 'operation-error', restore: { application: 'unknown' } },
    },
    {
      name: 'restore with empty error code',
      reply: failedReply('install', error, { application: 'cancelled', error: { code: '' } }),
      key: 'install_failed_unrecovered',
      details: { step: 'install', code: 'operation-error', restore: { application: 'cancelled' } },
    },
  ]
  for (const testCase of cases) {
    const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => testCase.reply }) })
    const caught = await rejectionOf(service)
    assert.equal(caught.code, 'upgrade_failed', testCase.name)
    assert.deepEqual(caught.details, testCase.details, testCase.name)
    assert.equal(caught.message, upgradeMessage('zh', testCase.key, { reason: 'operation-error' }), testCase.name)
  }
})

test('S8 cancelled at remove and install → upgrade_cancelled', async () => {
  const cases = [
    { step: 'remove', result: { application: 'cancelled' }, details: { step: 'remove' } },
    {
      step: 'install',
      result: { application: 'cancelled', error: { code: 'operation-error' } },
      details: { step: 'install', code: 'operation-error' },
    },
  ]
  for (const testCase of cases) {
    const reply = { from: '0.22.0', to: '0.23.0', step: testCase.step, result: testCase.result }
    const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
    const error = await rejectionOf(service)
    assert.equal(error.code, 'upgrade_cancelled', testCase.step)
    assert.deepEqual(error.details, testCase.details, testCase.step)
    assert.equal(error.message, upgradeMessage('zh', 'cancelled'), testCase.step)
  }
})

test('S9 overridden or missing application → unrecognized_value with clipped value', async () => {
  const cases = [
    { result: { application: 'overridden' }, value: 'overridden' },
    { result: { version: '0.23.0' }, value: 'undefined' },
    { result: { application: { weird: true } }, value: '{"weird":true}' },
    { result: { application: 'x'.repeat(100) }, value: 'x'.repeat(80) },
  ]
  for (const testCase of cases) {
    const reply = { from: '0.22.0', to: '0.23.0', step: 'install', result: testCase.result }
    const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
    const error = await rejectionOf(service)
    assert.equal(error.code, 'upgrade_failed')
    assert.equal(error.details, undefined)
    assert.equal(error.message, upgradeMessage('zh', 'unrecognized_value', { value: testCase.value }))
  }
})

test('S10 malformed replies and non-install success → unrecognized', async () => {
  const replies = [
    { ok: true, value: { version: '0.23.0', application: 'applied' } },
    { from: '0.22.0', to: '0.23.0', step: 'check', result: { application: 'applied', version: '0.23.0' } },
    { from: '0.22.0', to: '0.23.0', step: 'remove', result: { application: 'restart-required' } },
    undefined,
    null,
    'text',
    42,
    {},
    { result: null, step: 'install' },
    { result: {}, step: 'other' },
  ]
  for (const reply of replies) {
    let calls = 0
    const service = serviceFor(makeTree(), {
      managerOf: () => ({ updateBundle: async () => { calls += 1; return reply } }),
    })
    const error = await rejectionOf(service)
    assert.equal(error.code, 'upgrade_failed')
    assert.equal(error.message, upgradeMessage('zh', 'unrecognized'))
    assert.equal(calls, 1)
  }
})

test('S11 updateBundle rejection and synchronous throw use host_threw with the host message', async () => {
  {
    const service = serviceFor(makeTree(), {
      managerOf: () => ({ updateBundle: async () => { throw new Error('profile package.json lock timed out') } }),
    })
    const error = await rejectionOf(service)
    assert.equal(error.code, 'upgrade_failed')
    assert.equal(error.message, upgradeMessage('zh', 'host_threw', { reason: 'profile package.json lock timed out' }))
  }
  {
    const service = serviceFor(makeTree(), {
      managerOf: () => ({ updateBundle: () => { throw 'boom from host' } }),
    })
    const error = await rejectionOf(service)
    assert.equal(error.code, 'upgrade_failed')
    assert.equal(error.message, upgradeMessage('zh', 'host_threw', { reason: 'boom from host' }))
  }
})

test('S12 successful replies carry version, application, and restartReason', async () => {
  {
    const service = serviceFor(makeTree(), {
      managerOf: () => ({ updateBundle: async () => successReply({ version: '0.23.0' }) }),
    })
    assert.deepEqual(await service.run('0.23.0'), { version: '0.23.0', application: 'applied' })
  }
  {
    const service = serviceFor(makeTree(), {
      managerOf: () => ({ updateBundle: async () => successReply({ application: 'restart-required', restartReason: 'no-hmr' }) }),
    })
    assert.deepEqual(await service.run('0.23.0'), {
      version: '0.23.0',
      application: 'restart-required',
      restartReason: 'no-hmr',
    })
  }
  {
    const reply = {
      from: '0.22.0',
      to: '0.23.0',
      step: 'install',
      result: { application: 'restart-required', version: '0.23.0', restartReason: 42 },
    }
    const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
    assert.deepEqual(await service.run('0.23.0'), { version: '0.23.0', application: 'restart-required' })
  }
  {
    const reply = { from: '0.22.0', to: '0.23.0', step: 'install', result: { application: 'applied', version: 'not-semver' } }
    const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
    assert.deepEqual(await service.run('0.23.0'), { version: '0.23.0', application: 'applied' })
  }
})

test('S13 messages follow locale; missing or invalid locale falls back to English', async () => {
  const reply = failedReply('remove', { code: 'operation-error' })
  const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
  const zh = await rejectionOf(service, '0.23.0', 'zh')
  const en = await rejectionOf(service, '0.23.0', 'en')
  const missing = await captureError(service.run('0.23.0'))
  const invalid = await rejectionOf(service, '0.23.0', 'fr')
  assert.equal(zh.message, upgradeMessage('zh', 'remove_failed', { reason: 'operation-error' }))
  assert.equal(en.message, upgradeMessage('en', 'remove_failed', { reason: 'operation-error' }))
  assert.equal(missing.message, en.message)
  assert.equal(invalid.message, en.message)
  assert.notEqual(zh.message, en.message)
})

test('S14 route forwards locale and treats an invalid locale as English', async () => {
  const routes = []
  const reply = failedReply('remove', { code: 'operation-error' })
  const service = serviceFor(makeTree(), { managerOf: () => ({ updateBundle: async () => reply }) })
  registerUpgradeRpc({ connection: { fetch: { register: route => routes.push(route) } } }, service)
  const call = async (payload, rpcId) => {
    const response = await routes[0].fetch(new Request('http://host/api/feishu/upgrade', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        rpcId,
        method: 'feishu/upgrade',
        payload,
      }),
    }))
    return response.json()
  }
  const zh = await call({ action: 'run', target: '0.23.0', locale: 'zh' }, 'loc-zh')
  assert.equal(zh.result.error.code, 'upgrade_failed')
  assert.equal(zh.result.error.message, upgradeMessage('zh', 'remove_failed', { reason: 'operation-error' }))
  const plain = await call({ action: 'run', target: '0.23.0' }, 'loc-none')
  assert.equal(plain.result.error.message, upgradeMessage('en', 'remove_failed', { reason: 'operation-error' }))
  const invalid = await call({ action: 'run', target: '0.23.0', locale: 'fr' }, 'loc-fr')
  assert.equal(invalid.result.error.message, upgradeMessage('en', 'remove_failed', { reason: 'operation-error' }))
  const checked = await call({ action: 'check', locale: 'zh' }, 'loc-check')
  assert.equal(checked.result.error.code, 'upstream_unavailable')
})

test('S15 updateBundle is called with the package name, exact version, and npmjs registry preference', async () => {
  const calls = []
  const service = serviceFor(makeTree(), {
    managerOf: () => ({
      updateBundle: async (...args) => {
        calls.push(args)
        return successReply()
      },
    }),
  })
  await service.run('0.23.0')
  assert.deepEqual(calls, [[PACKAGE_NAME, '0.23.0', { registry: 'https://registry.npmjs.org' }]])
})

test('S16 invalid or non-newer targets fail with invalid_target before touching the manager', async () => {
  const tree = makeTree()
  let managerCalls = 0
  const manager = { updateBundle: async () => successReply() }
  const service = serviceFor(tree, {
    managerOf: () => {
      managerCalls += 1
      return manager
    },
  })
  for (const target of ['', '0.23', '^0.23.0', 'latest', '0.23.0-beta!', '   ']) {
    await assert.rejects(service.run(target, 'zh'), error =>
      error instanceof UpgradeRpcError
      && error.code === 'invalid_target'
      && error.message === upgradeMessage('zh', 'invalid_target'), `target ${target}`)
  }
  for (const target of ['0.22.0', '0.22.0-rc.1', '0.21.9']) {
    await assert.rejects(service.run(target, 'zh'), error =>
      error instanceof UpgradeRpcError
      && error.code === 'invalid_target'
      && error.message === upgradeMessage('zh', 'invalid_target'), `target ${target}`)
  }
  assert.equal(managerCalls, 0, 'no guard failure may touch the host manager')
})

test('S17 concurrent run is rejected and the flag resets after settle', async () => {
  let release
  let calls = 0
  const service = serviceFor(makeTree(), {
    managerOf: () => ({
      updateBundle: () => {
        calls += 1
        if (calls === 1) return new Promise(resolve => { release = resolve })
        return Promise.resolve(successReply({ version: '0.24.0' }))
      },
    }),
  })
  const first = service.run('0.23.0')
  assert.equal(calls, 1, 'updateBundle is called before the first await')
  await assert.rejects(service.run('0.23.0', 'zh'), error =>
    error instanceof UpgradeRpcError
    && error.code === 'upgrade_in_progress'
    && error.message === upgradeMessage('zh', 'in_progress'))
  assert.equal(calls, 1)
  release(successReply())
  assert.deepEqual(await first, { version: '0.23.0', application: 'applied' })
  assert.deepEqual(await service.run('0.24.0'), { version: '0.24.0', application: 'applied' })
  assert.equal(calls, 2)
})

test('S18 ctx is never accessed after the manager lookup', async () => {
  let lookedUp = false
  const manager = { updateBundle: async () => successReply() }
  const ctx = new Proxy({}, {
    get(_target, property) {
      if (property === 'get' && !lookedUp) {
        return () => {
          lookedUp = true
          return manager
        }
      }
      throw new Error(`ctx.${String(property)} accessed after lookup`)
    },
  })
  const service = new UpgradeService(
    ctx,
    async () => { throw new Error('unused') },
    makeTree().moduleUrl,
    () => ctx.get('pluginManager'),
    { checkTimeoutMs: 1000 },
  )
  assert.deepEqual(await service.run('0.23.0'), { version: '0.23.0', application: 'applied' })
  assert.equal(lookedUp, true)
})

test('S19 route response stays a complete ok envelope when the route is disposed mid-upgrade', async () => {
  const routes = []
  let disposeRoute
  const connection = {
    fetch: {
      register(route) {
        routes.push(route)
        disposeRoute = () => {
          routes.length = 0
        }
        return disposeRoute
      },
    },
  }
  let release
  const manager = {
    updateBundle: () => new Promise(resolve => { release = resolve }),
  }
  const service = serviceFor(makeTree(), { managerOf: () => manager })
  registerUpgradeRpc({ connection }, service)
  assert.equal(routes.length, 1)
  const route = routes[0]
  const pendingResponse = route.fetch(new Request('http://host/api/feishu/upgrade', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'rpc-s14',
      method: 'feishu/upgrade',
      payload: { action: 'run', target: '0.23.0' },
    }),
  }))
  while (release === undefined) await new Promise(resolve => setImmediate(resolve))
  const savedRelease = release
  disposeRoute()
  savedRelease(successReply())
  const response = await pendingResponse
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.type, 'server-response')
  assert.equal(payload.rpcId, 'rpc-s14')
  assert.equal(payload.result.ok, true)
  assert.deepEqual(payload.result.value, { version: '0.23.0', application: 'applied' })
})

test('interpretUpdateReply is pure and rejects malformed shapes without bare throws', () => {
  for (const bad of [undefined, null, 'text', 42, {}, { result: null, step: 'install' }, { result: {}, step: 'other' }]) {
    assert.throws(() => interpretUpdateReply(bad, '0.23.0', 'zh'), error =>
      error instanceof UpgradeRpcError
      && error.code === 'upgrade_failed'
      && error.message === upgradeMessage('zh', 'unrecognized'))
  }
})
