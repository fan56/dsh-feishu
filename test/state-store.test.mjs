import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { STATE_FILENAME, StateStore, resolveStatePath } from '../lib/state-store.js'

/** A printf-style logger double recording every formatted line. */
function spyLogger() {
  const lines = { info: [], warn: [] }
  const format = (fmt, ...args) => {
    let index = 0
    return fmt.replace(/%s/g, () => String(args[index++]))
  }
  return {
    lines,
    info(fmt, ...args) { lines.info.push(format(fmt, ...args)) },
    warn(fmt, ...args) { lines.warn.push(format(fmt, ...args)) },
  }
}

// --------------------------------------------------- legacy absorption (0.1.5 → 0.1.7) --

test('a single-line quoted pairedOperators list decodes to every operator, and the absorption lands on disk immediately', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  await writeFile(join(dir, 'settings.yaml.imported'), [
    'dsh-feishu:',
    '  boundSessionId: sess-legacy',
    "  pairedOperators: '[\"ou_a\",\"ou_b\",\"ou_c\"]'",
    '  displayThink: false',
    ].join('\n'))
  const logger = spyLogger()
  const store = new StateStore({ inject() {} }, { path, logger })
  await store.ready()
  // The 0.1.5 writer encoded the list as ONE quoted JSON string — all three
  // operators must survive, not just the first.
  assert.deepEqual(store.getPairedOperators(), ['ou_a', 'ou_b', 'ou_c'])
  assert.equal(store.get().boundSessionId, 'sess-legacy')
  assert.equal(store.get().displayThink, false)
  // The absorbed state is persisted BEFORE any mutation: the state file must
  // exist the moment ready() settles, or the takeover is invisible on disk.
  assert.equal(existsSync(path), true, 'absorbed state must be persisted immediately')
  const onDisk = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual(onDisk.pairedOperators, ['ou_a', 'ou_b', 'ou_c'])
  assert.equal(onDisk.boundSessionId, 'sess-legacy')
  // One info line names the source document and every absorbed key.
  assert.equal(logger.lines.info.length, 1)
  assert.match(logger.lines.info[0], /absorbed legacy settings state \(settings\.yaml\.imported\)/)
  assert.match(logger.lines.info[0], /pairedOperators=3/)
  assert.match(logger.lines.info[0], /boundSessionId=yes/)
  assert.match(logger.lines.info[0], /displayThink=no/)
  assert.deepEqual(logger.lines.warn, [])
})

test('a folded (line-wrapped) legacy scalar is reported as skipped in a warning line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  // The yaml writer folds long payloads at 80 columns; the opening quote never
  // closes on its line, so pairedOperators degrades to [] (not a half-read).
  await writeFile(join(dir, 'settings.yaml.imported'), [
    'dsh-feishu:',
    '  boundSessionId: sess-fold',
    "  pairedOperators: '[\"ou_xxxxxxxxxxxxxxxxxxxxxxxxxx",
    `    ${' '.repeat(17)}yyy\"]'`,
    ].join('\n'))
  const logger = spyLogger()
  const store = new StateStore({ inject() {} }, { path, logger })
  await store.ready()
  assert.equal(store.get().boundSessionId, 'sess-fold') // the readable key still lands
  assert.deepEqual(store.getPairedOperators(), [])
  assert.equal(existsSync(path), true) // partial absorption still persists
  // The skip is not silent: the operator must learn which key was lost.
  assert.equal(logger.lines.warn.length, 1)
  assert.match(logger.lines.warn[0], /not absorbed from settings\.yaml\.imported/)
  assert.match(logger.lines.warn[0], /pairedOperators/)
  assert.match(logger.lines.warn[0], /re-pairing may be required/)
})

test('an empty-shell legacy section (everything folded) logs a warning and writes NO state file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  await writeFile(join(dir, 'settings.yaml.imported'), [
    'dsh-feishu:',
    "  pairedOperators: '[\"ou_xxxxxxxxxxxxxxxxxxxxxxxxxx",
    `    ${' '.repeat(17)}yyy\"]'`,
    ].join('\n'))
  const logger = spyLogger()
  const store = new StateStore({ inject() {} }, { path, logger })
  await store.ready()
  assert.deepEqual(store.getPairedOperators(), [])
  assert.equal(store.get().boundSessionId, undefined)
  // Nothing was absorbed → nothing persisted (defaults stay off-disk).
  assert.equal(existsSync(path), false, 'an empty shell must not create a state file')
  // …but the loss is announced: one line naming the document AND the
  // degenerated key, so the operator knows a re-pair is needed.
  assert.equal(logger.lines.warn.length, 1)
  assert.match(logger.lines.warn[0], /carried no readable state/)
  assert.match(logger.lines.warn[0], /settings\.yaml\.imported/)
  assert.match(logger.lines.warn[0], /pairedOperators/)
  assert.match(logger.lines.warn[0], /re-pairing may be required/)
})

test('a fresh install (no legacy document) stays silent and writes nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  const logger = spyLogger()
  const store = new StateStore({ inject() {} }, { path, logger })
  await store.ready()
  assert.deepEqual(store.getPairedOperators(), [])
  assert.equal(existsSync(path), false)
  assert.deepEqual(logger.lines.info, [])
  assert.deepEqual(logger.lines.warn, [])
})

test('without an injected logger the store still picks the plugin context logger up', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  await writeFile(join(dir, 'settings.yaml.imported'), [
    'dsh-feishu:',
    '  boundSessionId: sess-ctx',
    ].join('\n'))
  const logger = spyLogger()
  // index.ts passes only the cordis context — the constructor must find
  // ctx.logger structurally (and a bare `{ inject }` test ctx stays silent).
  const store = new StateStore({ inject() {}, logger }, { path })
  await store.ready()
  assert.equal(store.get().boundSessionId, 'sess-ctx')
  assert.equal(logger.lines.info.length, 1)
  assert.match(logger.lines.info[0], /absorbed legacy settings state/)
})

// ------------------------------------------------------------ mutedSessions --

test('muteSession/unmuteSession round-trip in memory and on disk (dedup, no-op remove)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  const store = new StateStore({ inject() {} }, { path })
  await store.ready()
  assert.deepEqual(store.get().mutedSessions, [])

  await store.muteSession('sess-aaaa')
  await store.muteSession('sess-bbbb')
  await store.muteSession('sess-aaaa') // dedup — no second entry
  assert.deepEqual(store.get().mutedSessions, ['sess-aaaa', 'sess-bbbb'])
  let onDisk = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual(onDisk.mutedSessions, ['sess-aaaa', 'sess-bbbb'])

  await store.unmuteSession('sess-aaaa')
  assert.deepEqual(store.getMutedSessions(), ['sess-bbbb'])
  onDisk = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual(onDisk.mutedSessions, ['sess-bbbb'])

  // Absent id and blank ids are no-ops (never write a garbage list).
  await store.unmuteSession('sess-absent')
  await store.muteSession('   ')
  assert.deepEqual(store.get().mutedSessions, ['sess-bbbb'])
})

test('a muted list survives a reload, and a corrupt list decodes defensively without throwing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  // A hand-mangled list: bad JSON string, junk entries and blanks — every
  // bad item is DROPPED, the good ones survive; non-array shapes degrade to [].
  for (const [raw, expected] of [
    ['"not json at all', []],
    ['{"no":"array"}', []],
    ['[42, null, "", "  ", "sess-good", {}]', ['sess-good']],
    ['["a","b"]', ['a', 'b']],
  ]) {
    await writeFile(path, `${JSON.stringify({ version: 1, mutedSessions: raw })}\n`, 'utf8')
    const store = new StateStore({ inject() {} }, { path })
    await store.ready()
    assert.deepEqual(store.get().mutedSessions, expected, `raw=${raw}`)
  }
})

test('mutedSessions decoding: NATIVE non-array JSON values degrade to [] and a real dirty array keeps only clean strings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  // The stored value itself is null / a number / an object — not a
  // string-encoded JSON document and not an array. No parse attempt, no
  // throw: every shape degrades to the empty list.
  for (const [raw, expected] of [
    [null, []],
    [123, []],
    [{ session: 'sess-x' }, []],
    [[42, null, '', '   ', 'sess-good', {}, ['nested']], ['sess-good']],
  ]) {
    await writeFile(path, `${JSON.stringify({ version: 1, mutedSessions: raw })}\n`, 'utf8')
    const store = new StateStore({ inject() {} }, { path })
    await store.ready()
    assert.deepEqual(store.get().mutedSessions, expected, `raw=${JSON.stringify(raw)}`)
  }
  // Control: a clean native array round-trips untouched.
  await writeFile(path, `${JSON.stringify({ version: 1, mutedSessions: ['a', 'b'] })}\n`, 'utf8')
  const store = new StateStore({ inject() {} }, { path })
  await store.ready()
  assert.deepEqual(store.get().mutedSessions, ['a', 'b'])
})

test('mutedSessions decoding trims whitespace entries and dedupes — /unmute can actually remove a padded residue', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  await writeFile(path, `${JSON.stringify({ version: 1, mutedSessions: ['  sess-a  ', 'sess-a', '\tsess-b\n', '   ', 'sess-b'] })}\n`, 'utf8')
  const store = new StateStore({ inject() {} }, { path })
  await store.ready()
  // Trimmed, deduped, blanks dropped — in first-appearance order.
  assert.deepEqual(store.get().mutedSessions, ['sess-a', 'sess-b'])

  // Regression: a whitespace-padded residue must be removable by /unmute's
  // bare id (unmuteSession trims its argument; the decoded list must match).
  await store.unmuteSession('sess-a')
  assert.deepEqual(store.get().mutedSessions, ['sess-b'])
  const onDisk = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual(onDisk.mutedSessions, ['sess-b'])
})

// --------------------------------------------------------------- askSilent --

test('askSilent defaults to false, round-trips update+persist, and an absent key decodes to false', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-state-'))
  const path = join(dir, 'dsh-feishu-state.json')
  const store = new StateStore({ inject() {} }, { path })
  await store.ready()
  assert.equal(store.get().askSilent, false, 'the default is cards ON (not silent)')

  await store.update({ askSilent: true })
  assert.equal(store.get().askSilent, true)
  const onDisk = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(onDisk.askSilent, true, 'the persisted payload carries askSilent')

  // The explicit true survives a restart (reload from the same file).
  const reloaded = new StateStore({ inject() {} }, { path })
  await reloaded.ready()
  assert.equal(reloaded.get().askSilent, true)

  // A pre-askSilent state file (key absent) decodes to the default false
  // without throwing — absent-means-default, like displayThink.
  const legacyPath = join(dir, 'legacy-state.json')
  await writeFile(legacyPath, `${JSON.stringify({ version: 1, boundSessionId: 'sess-x' })}\n`, 'utf8')
  const legacyStore = new StateStore({ inject() {} }, { path: legacyPath })
  await legacyStore.ready()
  assert.equal(legacyStore.get().askSilent, false)
  assert.equal(legacyStore.get().boundSessionId, 'sess-x')
})

// -------------------------------------------------------------- stateScope --

test('resolveStatePath: shared scope always resolves under the dsh home', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-feishu-home-'))
  // profileContext.dir is present on purpose: shared must ignore it.
  const ctx = {
    inject() {},
    profileContext: { home, dir: join(home, 'profiles', 'web') },
  }
  assert.equal(resolveStatePath(ctx, 'shared'), join(home, STATE_FILENAME))
})

test('resolveStatePath: isolated scope resolves under profileContext.dir', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-feishu-home-'))
  const profileDir = join(home, 'profiles', 'web')
  const ctx = { inject() {}, profileContext: { home, dir: profileDir } }
  assert.equal(resolveStatePath(ctx, 'isolated'), join(profileDir, STATE_FILENAME))
  assert.notEqual(resolveStatePath(ctx, 'isolated'), resolveStatePath(ctx, 'shared'))
})

test('resolveStatePath: isolated without a usable profileContext.dir degrades to the shared path', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-feishu-home-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    // No profileContext at all → shared home path (never the real ~/.dsh).
    const bare = { inject() {} }
    assert.equal(resolveStatePath(bare, 'isolated'), join(home, STATE_FILENAME))
    assert.equal(resolveStatePath(bare, 'isolated'), resolveStatePath(bare, 'shared'))
    // profileContext present but an empty dir degrades the same way.
    const emptyDir = { inject() {}, profileContext: { home, dir: '' } }
    assert.equal(resolveStatePath(emptyDir, 'isolated'), join(home, STATE_FILENAME))
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

test('StateStore(stateScope: isolated) uses the profile path and never absorbs legacy or shared state', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-feishu-home-'))
  const profileDir = join(home, 'profiles', 'web')
  await mkdir(profileDir, { recursive: true })
  // A legacy document in BOTH directories must not leak into the isolated store.
  await writeFile(join(home, 'settings.yaml.imported'), [
    'dsh-feishu:',
    '  boundSessionId: sess-shared-legacy',
  ].join('\n'))
  await writeFile(join(profileDir, 'settings.yaml.imported'), [
    'dsh-feishu:',
    '  boundSessionId: sess-profile-legacy',
  ].join('\n'))
  const logger = spyLogger()
  const ctx = { inject() {}, profileContext: { home, dir: profileDir }, logger }
  const store = new StateStore(ctx, { stateScope: 'isolated' })
  await store.ready()
  assert.equal(store.get().boundSessionId, undefined, 'an isolated store starts empty')
  assert.deepEqual(logger.lines.info, [])
  assert.deepEqual(logger.lines.warn, [])
  assert.equal(existsSync(join(profileDir, STATE_FILENAME)), false)

  // Writes land in the profile dir, not the shared home.
  await store.update({ boundSessionId: 'sess-profile' })
  const onDisk = JSON.parse(await readFile(join(profileDir, STATE_FILENAME), 'utf8'))
  assert.equal(onDisk.boundSessionId, 'sess-profile')
  assert.equal(existsSync(join(home, STATE_FILENAME)), false, 'the shared state file is untouched')
})

test('StateStore(stateScope: shared) uses the dsh home path and still absorbs legacy state', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-feishu-home-'))
  const profileDir = join(home, 'profiles', 'web')
  await mkdir(profileDir, { recursive: true })
  await writeFile(join(home, 'settings.yaml.imported'), [
    'dsh-feishu:',
    '  boundSessionId: sess-shared-legacy',
  ].join('\n'))
  const ctx = { inject() {}, profileContext: { home, dir: profileDir } }
  const store = new StateStore(ctx, { stateScope: 'shared' })
  await store.ready()
  assert.equal(store.get().boundSessionId, 'sess-shared-legacy')
  assert.equal(existsSync(join(home, STATE_FILENAME)), true)
  assert.equal(existsSync(join(profileDir, STATE_FILENAME)), false)
})
