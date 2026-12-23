import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildResumeRows,
  isResumableSessionHeader,
  loadSessionLastUpdates,
  pickResumeRow,
  previewOfEvents,
  readPersistedSession,
  titleOfEvents,
} from '../lib/resume-table.js'

function header(id, createdAt, overrides = {}) {
  return { version: 1, id, createdAt, delegationDepth: 0, ...overrides }
}

function userEvent(text, kind = 'user') {
  return { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text }], source: { kind } } }
}

function assistantEvent(text) {
  return { type: 'assistant/message', seq: 2, time: 2, data: { message: { content: [{ type: 'text', text }] } } }
}

function persistence(headers, eventsById = new Map()) {
  return {
    async list() { return headers },
    async inspect(id) {
      const events = eventsById.get(String(id))
      if (events === undefined) throw new Error('missing')
      return { meta: headers.find(h => String(h.id) === String(id)), events }
    },
  }
}

test('root-session filter uses VALUE tests on delegationDepth', () => {
  assert.equal(isResumableSessionHeader(header('a', 1)), true)
  // jsonl restore materialises delegationDepth: 0 — presence must not exclude.
  assert.equal(isResumableSessionHeader({ ...header('b', 1), delegationDepth: 0 }), true)
  assert.equal(isResumableSessionHeader({ ...header('c', 1), delegationDepth: undefined }), true)
  assert.equal(isResumableSessionHeader(header('d', 1, { origin: 'subagent', delegationDepth: 1 })), false)
  assert.equal(isResumableSessionHeader(header('e', 1, { delegationDepth: 2 })), false)
})

test('rows fall back to createdAt ordering when no last-update map is given', async () => {
  const headers = [
    header('old', 100),
    header('newest', 300),
    header('middle', 200),
    header('sub', 400, { origin: 'subagent', delegationDepth: 1 }),
  ]
  const rows = await buildResumeRows(persistence(headers), undefined, 2)
  assert.deepEqual(rows.map(r => r.sessionId), ['newest', 'middle'])
  assert.deepEqual(rows.map(r => r.index), [1, 2])
})

test('a session created earlier but updated later sorts first (mtime map)', async () => {
  const headers = [header('old-but-active', 100), header('new-but-stale', 300)]
  const lastUpdates = new Map([['old-but-active', 900], ['new-but-stale', 300]])
  const rows = await buildResumeRows(persistence(headers), lastUpdates)
  assert.deepEqual(rows.map(r => r.sessionId), ['old-but-active', 'new-but-stale'])
  // The displayed time column carries the same last-update value used for sorting.
  assert.equal(rows[0].lastTime, 900)
})

test('sessions missing from the last-update map fall back to createdAt', async () => {
  const headers = [header('mapped', 100), header('unmapped-old', 50), header('unmapped-new', 200)]
  const lastUpdates = new Map([['mapped', 150]])
  const rows = await buildResumeRows(persistence(headers), lastUpdates)
  // unmapped-new (createdAt 200) beats mapped (lastTime 150); unmapped-old trails.
  assert.deepEqual(rows.map(r => r.sessionId), ['unmapped-new', 'mapped', 'unmapped-old'])
  assert.deepEqual(rows.map(r => r.index), [1, 2, 3])
})

test('an mtime-provided lastTime is not overwritten by the inspect event tail', async () => {
  const headers = [header('rich', 100, { cwd: '/home/me/repo' })]
  const events = new Map([['rich', [userEvent('hello'), { type: 'turn/end', seq: 9, time: 123456, data: {} }]]])
  const lastUpdates = new Map([['rich', 999]])
  const rows = await buildResumeRows(persistence(headers, events), lastUpdates)
  assert.equal(rows[0].lastTime, 999)
})

test('equal mtime and createdAt ties break by id localeCompare (descending)', async () => {
  const headers = [header('s-b', 100), header('s-a', 100), header('s-c', 100), header('s-d', 100)]
  // Same last-update value for every session — the first comparator tier is a
  // full tie, so the deterministic order must come from the id tie-break.
  const lastUpdates = new Map([['s-a', 500], ['s-b', 500], ['s-c', 500], ['s-d', 500]])
  const rows = await buildResumeRows(persistence(headers), lastUpdates)
  // localeCompare desc: 's-d' > 's-c' > 's-b' > 's-a'
  assert.deepEqual(rows.map(r => r.sessionId), ['s-d', 's-c', 's-b', 's-a'])
  assert.deepEqual(rows.map(r => r.index), [1, 2, 3, 4])
})

test('preview prefers the first direct human prompt and skips injected noise', () => {
  const events = [
    userEvent('workspace instructions', 'agent-instructions'),
    userEvent('tool output', 'tool'),
    userEvent('real question'),
    assistantEvent('answer'),
  ]
  assert.equal(previewOfEvents(events), 'real question')
  // Falls back to non-injected user text, then assistant text.
  assert.equal(previewOfEvents([userEvent('goal prompt', 'cron'), assistantEvent('a')]), 'goal prompt')
  assert.equal(previewOfEvents([assistantEvent('only answer')]), 'only answer')
  assert.equal(previewOfEvents([]), undefined)
})

test('inspect enriches preview and lastTime; failures degrade to a fallback', async () => {
  const headers = [header('rich', 100, { cwd: '/home/me/repo' }), header('broken', 50, { cwd: '/tmp' })]
  const events = new Map([
    ['rich', [userEvent('hello world this is the first prompt'), { type: 'turn/end', seq: 9, time: 123456, data: {} }]],
  ])
  const rows = await buildResumeRows(persistence(headers, events))
  const rich = rows.find(r => r.sessionId === 'rich')
  assert.equal(rich.preview, 'hello world this is the first prompt')
  assert.equal(rich.lastTime, 123456)
  assert.equal(rich.dir, 'repo')
  const broken = rows.find(r => r.sessionId === 'broken')
  assert.match(broken.preview, /^tmp · broken$/) // cwd basename + short id fallback
  assert.equal(broken.lastTime, undefined)
})

test('pickResumeRow bounds-checks the index', () => {
  const rows = [
    { index: 1, sessionId: 'a', dir: 'x', createdAt: 1, lastTime: 1, preview: 'p' },
    { index: 2, sessionId: 'b', dir: 'x', createdAt: 1, lastTime: 1, preview: 'q' },
  ]
  assert.equal(pickResumeRow(rows, 1).sessionId, 'a')
  assert.equal(pickResumeRow(rows, 2).sessionId, 'b')
  assert.equal(pickResumeRow(rows, 0), undefined)
  assert.equal(pickResumeRow(rows, 3), undefined)
  assert.equal(pickResumeRow(rows, 1.5), undefined)
})

// ------------------------------------------------ scratch-session filtering --

test('scratch sessions (no conversational events) are dropped; the next candidate fills in', async () => {
  const headers = [
    header('scratch-1', 5000), // TUI boot scratch, freshest mtime
    header('real-a', 4000),
    header('scratch-2', 3000),
    header('real-b', 2000),
  ]
  const events = new Map([
    // The startup-resume scratch shape: bootstrap + a command/run, no messages.
    ['scratch-1', [{ type: 'permission/preset', seq: 0, time: 5000, data: {} }, { type: 'command/run', seq: 1, time: 5001, data: { name: 'resume' } }]],
    ['real-a', [userEvent('fix the login bug')]],
    ['scratch-2', []],
    ['real-b', [userEvent('second session')]],
  ])
  const rows = await buildResumeRows(persistence(headers, events))
  assert.deepEqual(rows.map(r => r.sessionId), ['real-a', 'real-b'])
  // Indices stay contiguous after the drops.
  assert.deepEqual(rows.map(r => r.index), [1, 2])
  assert.equal(rows[0].preview, 'fix the login bug')
})

test('an inspect FAILURE keeps the row — unknown is not scratch', async () => {
  const headers = [header('unknown', 100), header('real', 50)]
  const events = new Map([['real', [userEvent('x')]]]) // 'unknown' inspect throws
  const rows = await buildResumeRows(persistence(headers, events))
  assert.deepEqual(rows.map(r => r.sessionId), ['unknown', 'real'])
  assert.equal(rows[0].preview, '? · unknown') // fallback label (no cwd), row kept
})

// ------------------------------------------------- dsh 0.1.5-rc.1 seam --
// 0.1.5 wrapped every list() entry in a {header, revision, sizeBytes}
// snapshot and replaced inspect() with open(id, 'read') + a read-handle
// drain. Against the bare-header reading every field came back undefined
// and every picker row rendered `#N · ? · undefine · NaN-NaN-NaN NaN:NaN`
// (String(undefined).slice(0,8) + new Date(undefined)) — these tests pin
// the snapshot vocabulary.

function snapshotPersistence(headers, eventsById = new Map(), { batchSize = 2 } = {}) {
  return {
    async list() { return headers.map(h => ({ header: h, revision: { c: 1n }, sizeBytes: 1 })) },
    async open(id, access) {
      assert.equal(access, 'read', 'cold reads must request read access')
      const meta = headers.find(h => String(h.id) === String(id))
      const events = eventsById.get(String(id))
      if (meta === undefined || events === undefined) throw new Error('missing')
      let closed = false
      return {
        header: meta,
        async read(offset) {
          if (closed) throw new Error('read after close')
          return { events: events.slice(offset, offset + batchSize) }
        },
        async close() { closed = true },
      }
    },
  }
}

test('0.1.5 snapshot list + open-drain rows carry real metadata', async () => {
  const headers = [header('snap', 100, { cwd: '/home/me/repo' })]
  const events = new Map([['snap', [userEvent('hello world'), { type: 'turn/end', seq: 9, time: 123456, data: {} }]]])
  const rows = await buildResumeRows(snapshotPersistence(headers, events))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].sessionId, 'snap')
  assert.equal(rows[0].dir, 'repo')
  assert.equal(rows[0].preview, 'hello world')
  assert.equal(rows[0].lastTime, 123456)
})

test('snapshot rows keep the legacy ordering and scratch-filtering semantics', async () => {
  const headers = [
    header('snap-scratch', 5000),
    header('snap-real', 4000, { cwd: '/tmp/proj' }),
  ]
  const events = new Map([
    ['snap-scratch', [{ type: 'command/run', seq: 1, time: 5001, data: { name: 'resume' } }]],
    ['snap-real', [userEvent('real work')]],
  ])
  const rows = await buildResumeRows(snapshotPersistence(headers, events))
  assert.deepEqual(rows.map(r => r.sessionId), ['snap-real'])
})

test('readPersistedSession drains a batched handle fully and closes it', async () => {
  const events = [userEvent('a'), userEvent('b'), userEvent('c'), userEvent('d'), userEvent('e')]
  const opened = []
  const persistence = {
    async open(id, access) {
      opened.push({ id, access })
      let closed = false
      return {
        header: header('drain', 1),
        async read(offset) {
          if (closed) throw new Error('read after close')
          return { events: events.slice(offset, offset + 2) }
        },
        async close() { closed = true },
      }
    },
  }
  const { meta, events: drained } = await readPersistedSession(persistence, 'drain')
  assert.deepEqual(opened, [{ id: 'drain', access: 'read' }])
  assert.equal(meta.id, 'drain')
  assert.equal(drained.length, 5)
})

test('readPersistedSession falls back to legacy inspect when open is absent', async () => {
  const legacy = persistence([header('legacy', 1)], new Map([['legacy', [userEvent('x')]]]))
  const { events } = await readPersistedSession(legacy, 'legacy')
  assert.equal(events.length, 1)
})

test('readPersistedSession refuses a seam exposing neither open nor inspect', async () => {
  const bare = { async list() { return [] } }
  await assert.rejects(() => readPersistedSession(bare, 'x'), /neither open\(\) nor inspect\(\)/)
})

// ------------------------------------- session/title & active-first sorting --

function titleEvent(title, seq = 3, time = 3) {
  return { type: 'session/title', seq, time, data: { title } }
}

test('titleOfEvents and previewOfEvents prefer the latest non-empty session/title', () => {
  const events = [
    userEvent('very long raw first user prompt that differs from sidebar'),
    titleEvent('old title', 2, 2),
    assistantEvent('reply'),
    titleEvent('  CS loadtest  ', 4, 4),
    titleEvent('   ', 5, 5), // blank title ignored
  ]
  assert.equal(titleOfEvents(events), 'CS loadtest')
  assert.equal(previewOfEvents(events), 'CS loadtest')
  // Only blank titles → falls back to the first direct user prompt.
  assert.equal(titleOfEvents([userEvent('raw prompt'), titleEvent('   ')]), undefined)
  assert.equal(previewOfEvents([userEvent('raw prompt'), titleEvent('   ')]), 'raw prompt')
})

test('buildResumeRows puts running sessions first even when outside the top limit by mtime', async () => {
  const headers = [
    header('idle-newest', 500),
    header('idle-second', 400),
    header('idle-third', 300),
    header('run-older', 100),
    header('run-newer', 200),
  ]
  const lastUpdates = new Map([
    ['idle-newest', 5000],
    ['idle-second', 4000],
    ['idle-third', 3000],
    ['run-older', 1000],
    ['run-newer', 2000],
  ])
  const events = new Map([
    ['idle-newest', [userEvent('newest idle')]],
    ['idle-second', [userEvent('second idle')]],
    ['idle-third', [userEvent('third idle')]],
    ['run-older', [userEvent('older active')]],
    ['run-newer', [userEvent('newer active'), titleEvent('Active renamed')]],
  ])
  const runningIds = new Set(['run-older', 'run-newer'])
  const rows = await buildResumeRows(persistence(headers, events), lastUpdates, 3, 2, { runningIds })
  assert.deepEqual(rows.map(r => r.sessionId), ['run-newer', 'run-older', 'idle-newest'])
  assert.deepEqual(rows.map(r => r.status), ['running', 'running', 'idle'])
  assert.deepEqual(rows.map(r => r.index), [1, 2, 3])
  assert.equal(rows[0].preview, 'Active renamed')
})

test('running sessions are never dropped by the scratch filter and prefer liveEventsOf', async () => {
  const headers = [
    header('run-empty', 100, { cwd: '/tmp/proj' }),
    header('run-live', 200, { cwd: '/tmp/proj' }),
    header('idle-scratch', 300),
    header('idle-real', 50),
  ]
  const persisted = new Map([
    ['run-empty', []], // not flushed yet — must stay!
    ['run-live', [userEvent('stale disk prompt')]],
    ['idle-scratch', []],
    ['idle-real', [userEvent('real idle')]],
  ])
  const live = new Map([
    ['run-live', [userEvent('stale disk prompt'), titleEvent('Live Sidebar Title')]],
  ])
  const rows = await buildResumeRows(persistence(headers, persisted), undefined, 10, 6, {
    runningIds: new Set(['run-empty', 'run-live']),
    liveEventsOf: id => live.get(id),
  })
  assert.deepEqual(rows.map(r => r.sessionId), ['run-live', 'run-empty', 'idle-real'])
  assert.equal(rows[0].preview, 'Live Sidebar Title')
  assert.equal(rows[0].status, 'running')
  assert.equal(rows[1].preview, 'proj · run-empt')
  assert.equal(rows[1].status, 'running')
  assert.equal(rows[2].status, 'idle')
})

test('loadSessionLastUpdates takes the newest mtime across sibling log files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-mtime-'))
  try {
    const dir = join(root, '--proj--', 'sess-1')
    mkdirSync(dir, { recursive: true })
    const zstd = join(dir, 'session.v3.jsonl.zstd')
    const raw = join(dir, 'session.v3.jsonl')
    writeFileSync(zstd, 'old')
    writeFileSync(raw, 'new')
    utimesSync(zstd, new Date(10_000), new Date(10_000))
    utimesSync(raw, new Date(50_000), new Date(50_000))
    const updates = await loadSessionLastUpdates(root)
    assert.equal(updates.get('sess-1'), 50_000)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
