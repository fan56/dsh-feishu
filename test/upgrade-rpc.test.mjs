/**
 * upgrade-rpc tests: version comparison, npmjs `check`, and the guarded pnpm
 * `run` path. Every ambient dependency is injected — no real pnpm, no network,
 * no writes outside a mkdtemp tree under os.tmpdir().
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DIST_TAGS_URL,
  UPGRADE_API_PATH,
  UpgradeRpcError,
  UpgradeService,
  isNewerVersion,
  packageManagerOf,
  registerUpgradeRpc,
  resolvePnpmCommand,
} from '../lib/upgrade-rpc.js'

const tempDirs = []
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

/**
 * A fake installed plugin tree. `moduleUrl` deliberately points at a lib/
 * file that need not exist: installedVersionOf only resolves ../package.json.
 */
function makeTree({ version = '0.22.0', packageManager = 'pnpm@10.0.0', modulesFile = true, installedFile = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-feishu-upgrade-test-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@aiwayds/dsh-feishu', version }))
  const nodeModules = join(dir, 'node_modules')
  const packageDir = join(nodeModules, '@aiwayds', 'dsh-feishu')
  mkdirSync(packageDir, { recursive: true })
  if (modulesFile) {
    // .modules.yaml is JSON-flavoured YAML; packageManagerOf reads the quoted key.
    writeFileSync(join(nodeModules, '.modules.yaml'), `"packageManager": "${packageManager}"\nhoistPattern: '*'\n`)
  }
  const installedPath = join(packageDir, 'package.json')
  if (installedFile) writeFileSync(installedPath, JSON.stringify({ version }))
  return {
    dir,
    installedPath,
    moduleUrl: pathToFileURL(join(dir, 'lib', 'upgrade-rpc.js')).href,
    writeInstalled: (value) => writeFileSync(installedPath, JSON.stringify({ version: value })),
  }
}

const withProfile = dir => ({ get: name => name === 'profileContext' ? { dir } : undefined })
const noProfile = { get: () => undefined }

/** Controllable fake child process: emits close/error on demand. */
function fakeChild() {
  const out = []
  const err = []
  const errors = []
  const closes = []
  return {
    stdout: { on: (_event, fn) => out.push(fn) },
    stderr: { on: (_event, fn) => err.push(fn) },
    once: (event, fn) => { if (event === 'error') errors.push(fn) },
    on: (event, fn) => { if (event === 'close') closes.push(fn) },
    kill: () => true,
    emitStderr: text => { for (const fn of err) fn(text) },
    emitError: error => { for (const fn of errors) fn(error) },
    emitClose: code => { for (const fn of closes) fn(code, null) },
  }
}

/** Spawn seam recording command/args/cwd. */
function fakeSpawn(child) {
  const calls = []
  return {
    calls,
    spawn: (command, args, options) => {
      calls.push({ command, args, options })
      return child
    },
  }
}

/** Service with no network, a deterministic pnpm command, and short timeouts. */
function serviceFor(tree, { fetchImpl, spawnImpl, ctx, options = {} } = {}) {
  const fetchOrStub = fetchImpl ?? (async () => { throw new Error('network must be injected') })
  const spawnOrStub = spawnImpl ?? fakeSpawn(fakeChild()).spawn
  return new UpgradeService(
    ctx ?? withProfile(tree.dir),
    fetchOrStub,
    spawnOrStub,
    existsSync,
    { PNPM_PATH: 'pnpm-stub' },
    tree.moduleUrl,
    { checkTimeoutMs: 1000, runTimeoutMs: 2000, ...options },
  )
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

// ------------------------------------------------------- package-manager seam --

test('packageManagerOf reads the quoted .modules.yaml field', () => {
  assert.equal(packageManagerOf('hoistPattern: "*"\n"packageManager": "pnpm@9.15.0"\n'), 'pnpm@9.15.0')
  assert.equal(packageManagerOf('hoistPattern: "*"\n'), '')
})

test('resolvePnpmCommand honors PNPM_PATH, the homebrew fallback, then bare pnpm', () => {
  assert.equal(resolvePnpmCommand({ PNPM_PATH: ' /custom/pnpm ' }, () => false), '/custom/pnpm')
  assert.equal(resolvePnpmCommand({}, () => true), '/opt/homebrew/bin/pnpm')
  assert.equal(resolvePnpmCommand({}, () => false), 'pnpm')
  assert.equal(resolvePnpmCommand({ PNPM_PATH: '  ' }, () => false), 'pnpm')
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

test('UpgradeService.run rejects invalid and non-newer targets before spawning', async () => {
  const tree = makeTree()
  const { spawn, calls } = fakeSpawn(fakeChild())
  const service = serviceFor(tree, { spawnImpl: spawn })
  for (const target of ['', '0.23', '^0.23.0', 'latest', '0.23.0-beta!', '   ']) {
    await assert.rejects(service.run(target), error =>
      error instanceof UpgradeRpcError && error.code === 'invalid_target', `target ${target}`)
  }
  for (const target of ['0.22.0', '0.22.0-rc.1', '0.21.9']) {
    await assert.rejects(service.run(target), error =>
      error instanceof UpgradeRpcError && error.code === 'invalid_target' && /not newer/.test(error.message))
  }
  assert.deepEqual(calls, [])
})

test('UpgradeService.run refuses a missing profile, missing .modules.yaml, and a non-pnpm tree', async () => {
  const tree = makeTree()
  const { spawn, calls } = fakeSpawn(fakeChild())

  await assert.rejects(serviceFor(tree, { ctx: noProfile, spawnImpl: spawn }).run('0.23.0'), error =>
    error instanceof UpgradeRpcError && error.code === 'no_profile')

  const bareTree = makeTree({ modulesFile: false })
  await assert.rejects(serviceFor(bareTree, { spawnImpl: spawn }).run('0.23.0'), error =>
    error instanceof UpgradeRpcError && error.code === 'not_pnpm_profile')

  const yarnTree = makeTree({ packageManager: 'yarn@4.1.0' })
  await assert.rejects(serviceFor(yarnTree, { spawnImpl: spawn }).run('0.23.0'), error =>
    error instanceof UpgradeRpcError && error.code === 'package_manager_mismatch')

  assert.deepEqual(calls, [], 'no guard failure may spawn pnpm')
})

test('UpgradeService.run refuses a concurrent upgrade', async () => {
  const tree = makeTree()
  const child = fakeChild()
  const { spawn, calls } = fakeSpawn(child)
  const service = serviceFor(tree, { spawnImpl: spawn })

  const first = service.run('0.23.0')
  assert.equal(calls.length, 1, 'the first run spawned pnpm synchronously')
  await assert.rejects(service.run('0.23.0'), error =>
    error instanceof UpgradeRpcError && error.code === 'upgrade_in_progress')
  assert.equal(calls.length, 1)

  tree.writeInstalled('0.23.0')
  child.emitClose(0)
  assert.deepEqual(await first, { version: '0.23.0' })
})

test('UpgradeService.run surfaces a non-zero pnpm exit with its stderr tail', async () => {
  const tree = makeTree()
  const child = fakeChild()
  const service = serviceFor(tree, { spawnImpl: fakeSpawn(child).spawn })
  const pending = service.run('0.23.0')
  child.emitStderr('ERR_PNPM_FETCH_404')
  child.emitClose(1)
  await assert.rejects(pending, error =>
    error instanceof UpgradeRpcError && error.code === 'upgrade_failed' && /ERR_PNPM_FETCH_404/.test(error.message))
})

test('UpgradeService.run refuses an unreadable or mismatched installed version', async () => {
  {
    const tree = makeTree({ installedFile: false })
    const child = fakeChild()
    const service = serviceFor(tree, { spawnImpl: fakeSpawn(child).spawn })
    const pending = service.run('0.23.0')
    child.emitClose(0)
    await assert.rejects(pending, error =>
      error instanceof UpgradeRpcError && error.code === 'upgrade_failed' && /unreadable/.test(error.message))
  }
  {
    const tree = makeTree()
    const child = fakeChild()
    const service = serviceFor(tree, { spawnImpl: fakeSpawn(child).spawn })
    const pending = service.run('0.23.0')
    child.emitClose(0) // fake pnpm "installed" nothing: package.json still 0.22.0
    await assert.rejects(pending, error =>
      error instanceof UpgradeRpcError && error.code === 'verify_failed' && /0\.22\.0/.test(error.message))
  }
})

test('UpgradeService.run pins the target, verifies the tree, and returns the new version', async () => {
  const tree = makeTree()
  const child = fakeChild()
  const { spawn, calls } = fakeSpawn(child)
  const service = serviceFor(tree, { spawnImpl: spawn })

  const pending = service.run('0.23.0')
  tree.writeInstalled('0.23.0') // the fake pnpm wrote the target into the profile
  child.emitClose(0)
  assert.deepEqual(await pending, { version: '0.23.0' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'pnpm-stub')
  assert.deepEqual(calls[0].args, ['add', '@aiwayds/dsh-feishu@0.23.0', '--registry=https://registry.npmjs.org'])
  assert.deepEqual(calls[0].options, { cwd: tree.dir })
})
