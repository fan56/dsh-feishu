import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MessageChannel } from 'node:worker_threads'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import { SessionBinder } from '../lib/binder.js'
import { sessionLogRoot } from '../lib/resume-table.js'
import { projectKeyFor } from '../lib/session-dir.js'

function makeRegistry() {
  const calls = { resume: [], resumeRecords: [], create: 0 }
  const agentsById = new Map()
  const handles = []
  return {
    calls,
    handles,
    agentsById,
    addLive(id) {
      agentsById.set(id, {
        id,
        session: { id },
        status: 'idle',
        followup: [],
        followupMsg: null,
      })
    },
    agents: {
      get(id) { return agentsById.get(String(id)) },
      async resume(options) {
        calls.resume.push(String(options.resumeSessionId))
        calls.resumeRecords.push(options)
        const agent = {
          id: String(options.resumeSessionId),
          session: { id: String(options.resumeSessionId) },
          status: 'idle',
          disposed: false,
          followups: [],
          followup(message) { this.followups.push(message) },
        }
        const handle = {
          agent,
          dispose: async () => { agent.disposed = true },
        }
        handles.push(handle)
        return handle
      },
      async create(options) {
        calls.create += 1
        calls.createMeta = options.meta
        calls.createOptions = options
        if (calls.createShouldFail) throw new Error('boom')
        const agent = {
          id: String(options.sessionId),
          session: { id: String(options.sessionId) },
          status: 'idle',
          disposed: false,
        }
        const handle = {
          agent,
          dispose: async () => { agent.disposed = true },
        }
        handles.push(handle)
        return handle
      },
      // create() is ONLY for the binder's explicit createNew (the /new flow);
      // the bind paths must never reach it — the tests below assert that by
      // checking calls.create stays 0 through attach/resume.
    },
  }
}

test('bind attaches to a live agent without resuming', async () => {
  const registry = makeRegistry()
  registry.addLive('sess-live')
  const binder = new SessionBinder({ agents: registry.agents })
  const result = await binder.bind('sess-live')
  assert.equal(result.mode, 'attached')
  assert.equal(result.sessionId, 'sess-live')
  assert.deepEqual(registry.calls.resume, [])
  assert.equal(binder.getAgent().id, 'sess-live')
})

test('bind resumes a persisted (not live) session once and owns the handle', async () => {
  const registry = makeRegistry()
  const binder = new SessionBinder({ agents: registry.agents })
  const result = await binder.bind('sess-cold')
  assert.equal(result.mode, 'resumed')
  assert.deepEqual(registry.calls.resume, ['sess-cold'])
  // Rebinding the same id must not resume again.
  const again = await binder.bind('sess-cold')
  assert.equal(again.mode, 'resumed')
  assert.deepEqual(registry.calls.resume, ['sess-cold'])
})

test('rebinding keeps the previously owned handle alive (adoptable); attach keeps foreign agents alive', async () => {
  const registry = makeRegistry()
  const binder = new SessionBinder({ agents: registry.agents })
  await binder.bind('a')
  const firstHandle = registry.handles[0]
  await binder.bind('b')
  // Never disposed: another surface may have adopted the live agent —
  // disposing on rebind killed it out from under them (live report).
  assert.equal(firstHandle.agent.disposed, false)

  // The session goes live under a foreign owner — attach to theirs; OUR
  // stale resume handle for the same id is dropped, theirs is untouched.
  registry.addLive('b')
  const result = await binder.bind('b')
  assert.equal(result.mode, 'attached')
  assert.equal(result.agent.disposed, undefined) // the foreign agent is untouched
  assert.equal(binder.getAgent(), result.agent)
})

test('rebinding our own still-live handle keeps ownership (no self-dispose)', async () => {
  const registry = makeRegistry()
  const binder = new SessionBinder({ agents: registry.agents })
  await binder.bind('a')
  // Our resumed agent is still registered — get(id) returns exactly it.
  registry.agentsById.set('a', registry.handles[0].agent)
  const result = await binder.bind('a')
  assert.equal(result.mode, 'resumed')
  assert.equal(registry.handles[0].agent.disposed, false)
  assert.deepEqual(registry.calls.resume, ['a'])
})

test('detach drops the binding and keeps our handle alive (adoptable)', async () => {
  const registry = makeRegistry()
  const binder = new SessionBinder({ agents: registry.agents })
  await binder.bind('a')
  await binder.detach()
  assert.equal(binder.getSessionId(), undefined)
  assert.equal(binder.getAgent(), undefined)
  // The agent stays live in the registry — another surface may adopt it.
  assert.equal(registry.handles[0].agent.disposed, false)
})

test('getAgent re-probes the registry after our reference went stale', async () => {
  const registry = makeRegistry()
  const binder = new SessionBinder({ agents: registry.agents })
  await binder.bind('a')
  // The TUI resumed the same id into its own handle — the registry now
  // serves a different agent object; the binder must follow.
  registry.addLive('a')
  const agent = binder.getAgent()
  assert.equal(agent.id, 'a')
  assert.notEqual(agent, registry.handles[0].agent)
})

test('concurrent binds serialize without leaking handles', async () => {
  const registry = makeRegistry()
  const binder = new SessionBinder({ agents: registry.agents })
  const [first, second] = await Promise.all([binder.bind('x'), binder.bind('y')])
  // The second bind wins the final binding; the first's handle stays live
  // (never disposed — adoptable by other surfaces).
  assert.ok(['x', 'y'].includes(first.sessionId))
  assert.ok(['x', 'y'].includes(second.sessionId))
  const disposed = registry.handles.filter(h => h.agent.disposed).length
  assert.equal(disposed, 0)
  assert.equal(binder.getSessionId(), 'y')
})

// ------------------------------------------------------ /new create arm --

test('createNew mints a fresh root session the binder owns', async () => {
  const reg = makeRegistry()
  const binder = new SessionBinder({ agents: reg.agents })
  const result = await binder.createNew('/Users/x/github')
  assert.equal(result.mode, 'created')
  assert.match(result.sessionId, /^[0-9a-f-]{36}$/) // a fresh UUID identity
  assert.equal(result.agent.session.id, result.sessionId)
  // The binder owns the handle — detach disposes it.
  const handle = reg.handles.find(h => String(h.agent.session.id) === result.sessionId)
  assert.ok(handle !== undefined)
  await binder.detach()
  assert.equal(binder.getSessionId(), undefined)
})

test('createNew forwards the inherited agent route into agents.create', async () => {
  const reg = makeRegistry()
  const binder = new SessionBinder({ agents: reg.agents })
  await binder.createNew('/tmp/work', { provider: 'zhipu', model: 'glm-4.7' })
  assert.deepEqual(reg.calls.createOptions.agentOptions, { provider: 'zhipu', model: 'glm-4.7' })
  // No route → no agentOptions key at all.
  await binder.createNew('/tmp/work')
  assert.equal(reg.calls.createOptions.agentOptions, undefined)
})

test('createNew inherits cwd into meta and keeps the previous handle alive', async () => {
  const reg = makeRegistry()
  const binder = new SessionBinder({ agents: reg.agents })
  const first = await binder.bind('old-1')
  assert.equal(first.mode, 'resumed')
  const created = await binder.createNew('/tmp/work')
  assert.equal(created.mode, 'created')
  assert.equal(binder.getSessionId(), created.sessionId)
  assert.equal(reg.calls.createMeta.cwd, '/tmp/work')
  // Handles stay live (adoptable) — nothing is ever disposed on rebind.
  assert.equal(reg.handles.filter(h => h.agent.disposed).length, 0)
})

// -------------------------------------------------- workspace attach (#8) --
// The sidebar groups sessions by workspace.sessionIds, NOT by session cwd.
// A /new session must be registered on its workspace entity after creation;
// every lookup/attach failure degrades to an ungrouped-but-working session.

function makeWorkspaceRegistry({ cwd = '/tmp/work', failAttach = false } = {}) {
  const calls = { resolveByPath: [], attachSession: [], list: 0 }
  const entity = {
    path: cwd,
    async attachSession(sessionId) {
      calls.attachSession.push(sessionId)
      if (failAttach) throw new Error('workspace attach exploded')
    },
  }
  return {
    cwd,
    calls,
    entity,
    async resolveByPath(path) {
      calls.resolveByPath.push(path)
      return path === cwd ? entity : undefined
    },
    list() {
      calls.list++
      return [entity]
    },
  }
}

function makeAttachContext({ registry, workspaceRegistry, logger } = {}) {
  return {
    agents: registry.agents,
    logger: logger ?? { warnings: [], warn(...args) { this.warnings.push(args.join(' ')) } },
    get(key) {
      if (key === 'workspaceRegistry') return workspaceRegistry
      return undefined
    },
  }
}

test('createNew attaches the fresh session to its workspace by the new session id', async () => {
  const reg = makeRegistry()
  const ws = makeWorkspaceRegistry()
  const binder = new SessionBinder(makeAttachContext({ registry: reg, workspaceRegistry: ws }))
  const created = await binder.createNew(ws.cwd)
  assert.equal(created.mode, 'created')
  assert.deepEqual(ws.calls.resolveByPath, [ws.cwd])
  assert.deepEqual(ws.calls.attachSession, [created.sessionId], 'attach got the freshly created id')
  assert.equal(binder.getSessionId(), created.sessionId)
})

test('a failed workspace attach only warns — the session stays bound and is never detached', async () => {
  const reg = makeRegistry()
  const ws = makeWorkspaceRegistry({ failAttach: true })
  const ctx = makeAttachContext({ registry: reg, workspaceRegistry: ws })
  const binder = new SessionBinder(ctx)
  const created = await binder.createNew(ws.cwd)
  assert.equal(created.mode, 'created')
  assert.deepEqual(ws.calls.attachSession, [created.sessionId])
  assert.equal(binder.getSessionId(), created.sessionId, 'attach failure must not detach')
  assert.notEqual(binder.getAgent(), undefined, 'the caller can still drive the session')
  // The old `disposed === false` assertion was vacuous: releaseOwned never
  // disposes. The binding-id assertion above is the one with detection power.
  assert.ok(ctx.logger.warnings.some(w => w.includes('attach')), 'the attach failure is logged')
})

test('createNew survives a workspace entity without attachSession, and warns once about the drift', async () => {
  const reg = makeRegistry()
  const ws = makeWorkspaceRegistry()
  delete ws.entity.attachSession
  const ctx = makeAttachContext({ registry: reg, workspaceRegistry: ws })
  const binder = new SessionBinder(ctx)
  const created = await binder.createNew(ws.cwd)
  assert.equal(created.mode, 'created')
  assert.deepEqual(ws.calls.resolveByPath, [ws.cwd])
  assert.equal(binder.getSessionId(), created.sessionId)
  assert.ok(ctx.logger.warnings.some(w => w.includes('no attachSession')), 'the drift is observable')
})

test('createNew survives an absent workspaceRegistry service (legacy profile)', async () => {
  const reg = makeRegistry()
  // A real ctx.get simply yields undefined for an uninjected service — that
  // is the branch under test, not a ctx with no `get` at all (a TypeError).
  const ctx = makeAttachContext({ registry: reg, workspaceRegistry: undefined })
  const binder = new SessionBinder(ctx)
  const created = await binder.createNew('/tmp/work')
  assert.equal(created.mode, 'created')
  assert.equal(binder.getSessionId(), created.sessionId)
  assert.equal(ctx.logger.warnings.length, 0, 'an absent service is not drift')
})

test('createNew survives resolveByPath rejecting (missing cwd)', async () => {
  const reg = makeRegistry()
  const ws = makeWorkspaceRegistry()
  ws.resolveByPath = async path => {
    ws.calls.resolveByPath.push(path)
    throw new Error('cwd does not resolve')
  }
  const binder = new SessionBinder(makeAttachContext({ registry: reg, workspaceRegistry: ws }))
  const created = await binder.createNew(ws.cwd)
  assert.equal(created.mode, 'created')
  assert.deepEqual(ws.calls.attachSession, [])
  assert.equal(binder.getSessionId(), created.sessionId)
})

test('createNew survives drifted registries (no callable resolveByPath) — warns once, never uses list()', async () => {
  // Both methods absent: the drift warn fires (once per process).
  const reg = makeRegistry()
  const ctx = makeAttachContext({ registry: reg, workspaceRegistry: {} })
  const binder = new SessionBinder(ctx)
  const created = await binder.createNew('/tmp/work')
  assert.equal(created.mode, 'created')
  assert.equal(binder.getSessionId(), created.sessionId)
  assert.ok(ctx.logger.warnings.some(w => w.includes('registry API drift')), 'the drift is observable')

  // A list-only shim: still no attach — the real list() yields canonical
  // paths, so a raw-cwd match would silently miss (and is not a fallback).
  const reg2 = makeRegistry()
  const ws = makeWorkspaceRegistry()
  const shim = { list: () => [ws.entity] }
  const binder2 = new SessionBinder(makeAttachContext({ registry: reg2, workspaceRegistry: shim }))
  const created2 = await binder2.createNew(ws.cwd)
  assert.equal(created2.mode, 'created')
  assert.deepEqual(ws.calls.attachSession, [], 'no resolveByPath — no attach, no throw')
  assert.equal(binder2.getSessionId(), created2.sessionId)
})

test('createNew attaches the fresh id after a previous bind, not the stale bound id', async () => {
  const reg = makeRegistry()
  const ws = makeWorkspaceRegistry()
  const binder = new SessionBinder(makeAttachContext({ registry: reg, workspaceRegistry: ws }))
  await binder.bind('old-session')
  assert.equal(binder.getSessionId(), 'old-session')
  const created = await binder.createNew(ws.cwd)
  assert.equal(created.mode, 'created')
  assert.notEqual(created.sessionId, 'old-session')
  assert.deepEqual(ws.calls.attachSession, [created.sessionId], 'attach received the NEW id, not the old one')
  assert.equal(binder.getSessionId(), created.sessionId)
})

test('createNew treats an unowned cwd as a silent no-op (no warn)', async () => {
  const reg = makeRegistry()
  const ws = makeWorkspaceRegistry()
  ws.resolveByPath = async () => undefined
  const ctx = makeAttachContext({ registry: reg, workspaceRegistry: ws })
  const binder = new SessionBinder(ctx)
  const created = await binder.createNew('/tmp/unowned')
  assert.equal(created.mode, 'created')
  assert.equal(ctx.logger.warnings.length, 0, 'a path not owned by any workspace is legal')
})

test('createNew returns even when attach hangs; the background attach still completes', async () => {
  const reg = makeRegistry()
  const calls = { attached: 0 }
  const registry = {
    async resolveByPath() {
      return {
        async attachSession() {
          await new Promise(resolve => setTimeout(resolve, 30))
          calls.attached++
        },
      }
    },
  }
  const ctx = makeAttachContext({ registry: reg, workspaceRegistry: registry })
  const binder = new SessionBinder(ctx, { attachTimeoutMs: 5 })
  const created = await binder.createNew('/tmp/work')
  assert.equal(created.mode, 'created')
  assert.equal(binder.getSessionId(), created.sessionId)
  assert.equal(calls.attached, 0, 'createNew did not wait for the slow attach')
  assert.ok(ctx.logger.warnings.some(w => w.includes('timed out')), 'the timeout is warned')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(calls.attached, 1, 'the background attach still runs to completion')
})

// ---------------------------------------------------------------------------
// Cold-arm ownership refusal: the HOST's kernel write lease (0.1.5) refuses a
// cold resume of a session another process drives — the binder surfaces the
// error as-is and the bot degrades to a read-only watch. The registry double
// simulates the host refusal; no filesystem arbitration happens below.

function makeGuardContext({ headers = [], registry }) {
  return {
    agents: registry.agents,
    get(key) {
      if (key !== 'sessionPersistence') return undefined
      return { list: async () => headers }
    },
  }
}

test('cold resume surfaces the host ownership refusal; no handle is kept', async () => {
  const reg = makeRegistry()
  reg.agents.resume = async () => {
    throw new SessionAlreadyOwnedError('sess-owned')
  }
  const binder = new SessionBinder(makeGuardContext({ registry: reg }))
  await assert.rejects(() => binder.bind('sess-owned'), SessionAlreadyOwnedError)
  assert.equal(reg.handles.length, 0, 'a refused resume leaves no handle behind')
})

test('a refused resume does not strand the previous binding', async () => {
  const reg = makeRegistry()
  const binder = new SessionBinder(makeGuardContext({ registry: reg }))
  const first = await binder.bind('old-1')
  assert.equal(first.mode, 'resumed')
  reg.agents.resume = async () => {
    throw new SessionAlreadyOwnedError('sess-owned')
  }
  await assert.rejects(() => binder.bind('sess-owned'), SessionAlreadyOwnedError)
  // The previous binding still answers — the bot keeps driving it.
  assert.equal(binder.getSessionId(), 'old-1')
  assert.notEqual(binder.getAgent(), undefined)
})

// ---------------------------------------------------------------------------
// Read-only remote view: cold-refused sessions degrade to a persisted-log
// watcher on the phone side; decoder injected — no real disk below the env.

test('watchRemote backfills durable rows and detach clears the view', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  try {
    const reg = makeRegistry()
    const log = [
      '{"type":"session","id":"sess-view"}',
      '{"type":"user/message","seq":0,"data":{}}',
      '{"type":"reasoning-chunks","seq0":1,"time0":1,"data":{"dt":[],"texts":["s"]}}',
      '{"type":"assistant/message","seq":2,"data":{}}',
      '{"type":"turn/end","seq":3,"data":{}}',
    ].join('\n')
    const binder = new SessionBinder(
      makeGuardContext({ headers: [{ id: 'sess-view', cwd: '/proj/v' }], registry: reg }),
      { viewerOptions: { intervalMs: 60_000, decode: async () => log } },
    )
    const seen = []
    await binder.watchRemote('sess-view', events => seen.push(...events.map(e => `${e.type}:${e.seq}`)))
    assert.deepEqual(seen, ['user/message:0', 'assistant/message:2', 'turn/end:3'],
      'streaming deltas and identity rows skipped; final reply present')
    assert.equal(binder.isReadOnlyView(), true)
    await binder.detach()
    assert.equal(binder.isReadOnlyView(), false)
  } finally {
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('a successful bind exits the read-only remote view', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  const log = [
    '{"type":"session","id":"sess-view"}',
    '{"type":"turn/end","seq":3,"data":{}}',
  ].join('\n')
  const binder = new SessionBinder(
    makeGuardContext({ headers: [{ id: 'sess-view', cwd: '/proj/v' }], registry: reg }),
    { viewerOptions: { intervalMs: 60_000, decode: async () => log } },
  )
  try {
    await binder.watchRemote('sess-view', () => {})
    assert.equal(binder.isReadOnlyView(), true)
    // Takeover arm: resuming the watched session itself must lift the view —
    // otherwise every later drive is refused with 只读旁观 forever.
    await binder.bind('sess-view')
    assert.equal(binder.isReadOnlyView(), false, 'resuming the watched session exits the view')
    // Switch arm: an active watch must not poison a different session either.
    await binder.watchRemote('sess-view', () => {})
    assert.equal(binder.isReadOnlyView(), true)
    await binder.bind('sess-other')
    assert.equal(binder.isReadOnlyView(), false, 'resuming another session exits the view')
    assert.equal(binder.getSessionId(), 'sess-other')
  } finally {
    // The unfixed binder leaves the tail's ref'd timer alive — without this
    // cleanup the test PROCESS would hang instead of failing the assertion.
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('createNew exits the read-only remote view', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  const log = [
    '{"type":"session","id":"sess-view"}',
    '{"type":"turn/end","seq":3,"data":{}}',
  ].join('\n')
  const binder = new SessionBinder(
    makeGuardContext({ headers: [{ id: 'sess-view', cwd: '/proj/v' }], registry: reg }),
    { viewerOptions: { intervalMs: 60_000, decode: async () => log } },
  )
  try {
    await binder.watchRemote('sess-view', () => {})
    assert.equal(binder.isReadOnlyView(), true)
    const created = await binder.createNew('/tmp/work')
    assert.equal(binder.isReadOnlyView(), false, 'a fresh /new session must not inherit the view')
    assert.equal(binder.getSessionId(), created.sessionId)
  } finally {
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Queue-and-take-over: typed-while-spectating follow-ups drain into the
// session the moment a bind wins the lease — via the promote poll (hook) or
// an explicit /resume takeover. Restores the 3c39cda contract whose wiring
// the host-lease refactor orphaned.

const VIEW_LOG = [
  '{"type":"session","id":"sess-view"}',
  '{"type":"turn/end","seq":3,"data":{}}',
].join('\n')

function makeViewBinder(reg, promoteIntervalMs) {
  return new SessionBinder(
    makeGuardContext({ headers: [{ id: 'sess-view', cwd: '/proj/v' }], registry: reg }),
    { viewerOptions: { intervalMs: 60_000, promoteIntervalMs, decode: async () => VIEW_LOG } },
  )
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Counts ref'd Timeout resources only — coupled to the design choice of NOT
// unref'ing the tail/promote timers (an unref'd timer would not show up).
const timeoutCount = () => process.getActiveResourcesInfo().filter(t => t === 'Timeout').length

function withDeadline(promise, ms, what) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)
    }),
  ])
}

/** Manual gate: the parked side signals `entered` and waits for `release()`. */
function makeGate() {
  let arrive
  let open
  const entered = new Promise(resolve => { arrive = resolve })
  const gate = new Promise(resolve => { open = resolve })
  return {
    entered,
    arrive: () => arrive(),
    wait: gate,
    release: () => open(),
  }
}

/** Context whose sessionPersistence.list() / decode doubles can be gated by call number. */
function makeGatedContext({ registry, headers = [{ id: 'sess-view', cwd: '/proj/v' }], gateListAt, listGate, gateDecodeAt, decodeGate, log = VIEW_LOG }) {
  const calls = { list: 0, decode: 0 }
  const decode = async () => {
    calls.decode += 1
    if (calls.decode === gateDecodeAt) {
      decodeGate.arrive()
      await decodeGate.wait
    }
    return log
  }
  const ctx = {
    agents: registry.agents,
    get(key) {
      if (key !== 'sessionPersistence') return undefined
      return {
        list: async () => {
          calls.list += 1
          if (calls.list === gateListAt) {
            listGate.arrive()
            await listGate.wait
          }
          return headers
        },
      }
    },
  }
  return { ctx, calls, decode }
}

test('a won promote invokes the hook; the queue drains into the fresh agent', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  const realResume = reg.agents.resume
  const binder = makeViewBinder(reg, 10)
  try {
    reg.agents.resume = async () => { throw new SessionAlreadyOwnedError('sess-view') }
    const seen = []
    await binder.watchRemote('sess-view', events => seen.push(...events.map(e => e.type)))
    assert.equal(binder.isReadOnlyView(), true)
    const hooks = []
    binder.setOnPromotable(async () => { hooks.push(binder.getSessionId()) })
    binder.queueRemoteFollowup('first')
    binder.queueRemoteFollowup('second')
    assert.equal(binder.outboxSize(), 2, 'queueing armed the promote poll')
    // The owner releases: the poll's bind probe now wins.
    reg.agents.resume = realResume
    await sleep(150)
    assert.equal(hooks.length, 1, 'the registered takeover hook fired exactly once')
    assert.equal(hooks[0], 'sess-view', 'the hook ran after the bind — the session is ours')
    assert.equal(binder.isReadOnlyView(), false)
    assert.equal(binder.getSessionId(), 'sess-view')
    assert.equal(binder.outboxSize(), 2, 'draining is the hook\'s job (bot side), the binder only hands over')
    binder.drainOutboxIntoAgent()
    const agent = binder.getAgent()
    assert.equal(agent.followups.length, 2, 'both queued follow-ups reached the fresh agent')
    assert.equal(binder.outboxSize(), 0)
  } finally {
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('a lost promote keeps watching through the ORIGINAL view callback', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  const binder = makeViewBinder(reg, 10)
  try {
    reg.agents.resume = async () => { throw new SessionAlreadyOwnedError('sess-view') }
    const seen = []
    await binder.watchRemote('sess-view', events => seen.push(...events.map(e => e.type)))
    const baseline = seen.length
    const hooks = []
    binder.setOnPromotable(async () => { hooks.push(1) })
    binder.queueRemoteFollowup('x')
    await sleep(150)
    assert.equal(hooks.length, 0, 'the bind never won against the live owner')
    // The re-watch lands asynchronously after the failed probe, so sample
    // until the view is back (1s budget) instead of asserting on one tick.
    const deadline = Date.now() + 1000
    while (!binder.isReadOnlyView() && Date.now() < deadline) await sleep(5)
    assert.equal(binder.isReadOnlyView(), true, 'back to spectating, not a dead view')
    assert.ok(seen.length > baseline, 'the re-watch reuses the original onEvents (backfill reflows)')
  } finally {
    // detach also stops the retry poll — its ref'd timer would hang the
    // test PROCESS after the (always-failing) assertions.
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('an explicit resume of the watched session reports the takeover and keeps the queue', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  // 60s promote interval: the poll must not win the race this test drives.
  const binder = makeViewBinder(reg, 60_000)
  try {
    await binder.watchRemote('sess-view', () => {})
    binder.queueRemoteFollowup('a')
    const result = await binder.bind('sess-view')
    assert.equal(result.tookOverWatch, true)
    assert.equal(binder.isReadOnlyView(), false)
    assert.equal(binder.outboxSize(), 1, 'the explicit takeover leaves the drain to the caller')
    binder.drainOutboxIntoAgent()
    assert.equal(binder.getAgent().followups.length, 1)
  } finally {
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('resuming a DIFFERENT session drops the queue as stale', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  const binder = makeViewBinder(reg, 60_000)
  try {
    await binder.watchRemote('sess-view', () => {})
    binder.queueRemoteFollowup('a')
    binder.queueRemoteFollowup('b')
    const result = await binder.bind('sess-other')
    assert.equal(result.tookOverWatch, undefined)
    assert.equal(result.droppedQueued, 2)
    assert.equal(binder.outboxSize(), 0)
    assert.equal(binder.isReadOnlyView(), false)
    assert.equal(binder.getSessionId(), 'sess-other')
  } finally {
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Teardown racing a watch/retry in flight: detach()/dispose() must wait for
// the in-flight body to observe the invalidation and exit instead of letting
// it re-install timers after the teardown already returned.

test('detach during a promote retry headerCwdOf wait stops the retry and leaves no timers', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const baseline = timeoutCount()
  const reg = makeRegistry()
  let resumeCalls = 0
  reg.agents.resume = async () => {
    resumeCalls += 1
    throw new SessionAlreadyOwnedError('sess-view')
  }
  const listGate = makeGate()
  const gated = makeGatedContext({ registry: reg, gateListAt: 2, listGate })
  const binder = new SessionBinder(gated.ctx, {
    viewerOptions: { intervalMs: 60_000, promoteIntervalMs: 10, decode: gated.decode },
  })
  const hooks = []
  try {
    await binder.watchRemote('sess-view', () => {})
    binder.setOnPromotable(async () => { hooks.push(1) })
    binder.queueRemoteFollowup('x')
    // list() #2 is the retry's headerCwdOf (checkpoint one).
    await withDeadline(listGate.entered, 1000, 'the promote retry list() gate')
    let detached = false
    const detachPromise = binder.detach().then(() => { detached = true })
    await sleep(20)
    assert.equal(detached, false, 'detach waits for the in-flight re-watch body')
    const callsAtDetach = resumeCalls
    listGate.release()
    await detachPromise
    assert.equal(timeoutCount(), baseline, 'no timer survives detach')
    await sleep(60)
    assert.equal(resumeCalls, callsAtDetach, 'the promote retry does not resume again')
    assert.equal(hooks.length, 0, 'the promote hook never ran')
    assert.equal(binder.isReadOnlyView(), false)
    assert.equal(binder.getSessionId(), undefined)
  } finally {
    binder.takeOutbox()
    listGate.release()
    await sleep(20)
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('dispose during a promote retry backfill tick stops the retry and leaves no timers', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const baseline = timeoutCount()
  const reg = makeRegistry()
  let resumeCalls = 0
  reg.agents.resume = async () => {
    resumeCalls += 1
    throw new SessionAlreadyOwnedError('sess-view')
  }
  const decodeGate = makeGate()
  // decode() #2 is the retry's tail.tickOnce() backfill (checkpoint three).
  const gated = makeGatedContext({ registry: reg, gateDecodeAt: 2, decodeGate })
  const binder = new SessionBinder(gated.ctx, {
    viewerOptions: { intervalMs: 60_000, promoteIntervalMs: 10, decode: gated.decode },
  })
  const hooks = []
  let released = false
  try {
    await binder.watchRemote('sess-view', () => {})
    binder.setOnPromotable(async () => { hooks.push(1) })
    binder.queueRemoteFollowup('x')
    await withDeadline(decodeGate.entered, 1000, 'the promote retry decode() gate')
    let disposed = false
    const disposePromise = binder.dispose().then(() => { disposed = true })
    await sleep(20)
    assert.equal(disposed, false, 'dispose waits for the in-flight re-watch body')
    const callsAtDispose = resumeCalls
    decodeGate.release()
    released = true
    await disposePromise
    assert.equal(timeoutCount(), baseline, 'no timer survives dispose')
    await sleep(60)
    assert.equal(resumeCalls, callsAtDispose, 'the promote retry does not resume again')
    assert.equal(hooks.length, 0, 'the promote hook never ran')
    assert.equal(binder.isReadOnlyView(), false)
    assert.equal(binder.getSessionId(), undefined)
  } finally {
    // A test that failed before releasing leaves the body parked on the gate
    // (no timers); releasing it would let the unfixed body start an orphan
    // tail timer nothing can clear.
    if (released) {
      binder.takeOutbox()
      await sleep(20)
      await binder.detach()
    }
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('dispose during a public watchRemote resolves the watch without leaking timers', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const baseline = timeoutCount()
  const reg = makeRegistry()
  const listGate = makeGate()
  // list() #1 is the public watchRemote's headerCwdOf (checkpoint one).
  const gated = makeGatedContext({ registry: reg, gateListAt: 1, listGate })
  const binder = new SessionBinder(gated.ctx, {
    viewerOptions: { intervalMs: 60_000, decode: gated.decode },
  })
  try {
    const watchPromise = binder.watchRemote('sess-view', () => {})
    await withDeadline(listGate.entered, 1000, 'the watchRemote list() gate')
    const disposePromise = binder.dispose()
    await sleep(10)
    listGate.release()
    const outcome = await watchPromise.then(() => 'resolved', error => error)
    assert.equal(outcome, 'resolved', 'an invalidated in-flight watch resolves, it does not reject')
    await disposePromise
    assert.equal(timeoutCount(), baseline, 'no timer survives dispose')
    assert.equal(binder.isReadOnlyView(), false)
  } finally {
    listGate.release()
    await sleep(20)
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('lifecycle ops keep working after detach and concurrent teardown settles', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  const binder = makeViewBinder(reg, 10)
  try {
    await binder.bind('sess-a')
    assert.equal(binder.getSessionId(), 'sess-a')
    await binder.detach()
    assert.equal(binder.getSessionId(), undefined)

    const bound = await binder.bind('sess-a')
    assert.equal(bound.sessionId, 'sess-a')
    assert.equal(binder.getSessionId(), 'sess-a')
    await binder.detach()

    await binder.watchRemote('sess-view', () => {})
    assert.equal(binder.isReadOnlyView(), true)
    await binder.detach()
    assert.equal(binder.isReadOnlyView(), false)

    const created = await binder.createNew('/tmp/work')
    assert.equal(created.mode, 'created')
    assert.equal(binder.getSessionId(), created.sessionId)

    await Promise.all([binder.detach(), binder.detach(), binder.dispose()])
    assert.equal(binder.getSessionId(), undefined)
    assert.equal(binder.isReadOnlyView(), false)
  } finally {
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('bind racing an in-flight promote re-watch ends bound and out of the read-only view', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const reg = makeRegistry()
  const realResume = reg.agents.resume
  reg.agents.resume = async () => { throw new SessionAlreadyOwnedError('sess-view') }
  const listGate = makeGate()
  // list() #2 is the promote retry's headerCwdOf.
  const gated = makeGatedContext({ registry: reg, gateListAt: 2, listGate })
  const binder = new SessionBinder(gated.ctx, {
    viewerOptions: { intervalMs: 60_000, promoteIntervalMs: 10, decode: gated.decode },
  })
  try {
    await binder.watchRemote('sess-view', () => {})
    binder.setOnPromotable(async () => {})
    binder.queueRemoteFollowup('x')
    await withDeadline(listGate.entered, 1000, 'the promote retry re-watch gate')
    // The foreign owner released: an explicit bind can now win.
    reg.agents.resume = realResume
    let bound = false
    const bindPromise = binder.bind('sess-view').then(result => { bound = true; return result })
    await sleep(20)
    assert.equal(bound, false, 'bind waits for the in-flight re-watch body')
    listGate.release()
    const result = await bindPromise
    assert.equal(result.sessionId, 'sess-view')
    assert.equal(binder.getSessionId(), 'sess-view')
    assert.equal(binder.isReadOnlyView(), false, 'the stale re-watch did not resurrect the view')
    assert.notEqual(binder.getAgent(), undefined)
  } finally {
    binder.takeOutbox()
    listGate.release()
    await sleep(20)
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('detach during the promote bind success window skips the hook', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const baseline = timeoutCount()
  const reg = makeRegistry()
  const realResume = reg.agents.resume
  const resumeGate = makeGate()
  reg.agents.resume = async options => {
    resumeGate.arrive()
    await resumeGate.wait
    return realResume(options)
  }
  const binder = makeViewBinder(reg, 10)
  const hooks = []
  try {
    await binder.watchRemote('sess-view', () => {})
    binder.setOnPromotable(async () => { hooks.push(1) })
    binder.queueRemoteFollowup('x')
    await withDeadline(resumeGate.entered, 1000, 'the promote bind resume gate')
    await binder.detach()
    resumeGate.release()
    await sleep(60)
    assert.equal(hooks.length, 0, 'detach invalidated the promote before the hook')
    assert.equal(binder.isReadOnlyView(), false)
    assert.equal(timeoutCount(), baseline, 'no timer survives detach')
  } finally {
    resumeGate.release()
    binder.takeOutbox()
    await sleep(20)
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('dispose during the promote bind success window skips the hook', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const baseline = timeoutCount()
  const reg = makeRegistry()
  const realResume = reg.agents.resume
  const resumeGate = makeGate()
  reg.agents.resume = async options => {
    resumeGate.arrive()
    await resumeGate.wait
    return realResume(options)
  }
  const binder = makeViewBinder(reg, 10)
  const hooks = []
  try {
    await binder.watchRemote('sess-view', () => {})
    binder.setOnPromotable(async () => { hooks.push(1) })
    binder.queueRemoteFollowup('x')
    await withDeadline(resumeGate.entered, 1000, 'the promote bind resume gate')
    await binder.dispose()
    resumeGate.release()
    await sleep(60)
    assert.equal(hooks.length, 0, 'dispose invalidated the promote before the hook')
    assert.equal(binder.isReadOnlyView(), false)
    assert.equal(timeoutCount(), baseline, 'no timer survives dispose')
  } finally {
    resumeGate.release()
    binder.takeOutbox()
    await sleep(20)
    await binder.detach()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('dispose returns within stopWatchTimeoutMs when the watch body never settles', { timeout: 5000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-feishu-view-'))
  process.env.DSH_SESSION_ROOT = root
  const baseline = timeoutCount()
  const reg = makeRegistry()
  const listGate = makeGate()
  // list() #1 is the initial watchRemote's headerCwdOf — never released.
  const gated = makeGatedContext({ registry: reg, gateListAt: 1, listGate })
  const binder = new SessionBinder(gated.ctx, {
    viewerOptions: { intervalMs: 60_000, decode: gated.decode },
    stopWatchTimeoutMs: 50,
  })
  // A pending promise does not keep the event loop alive; without a non-Timeout
  // keepalive the node:test harness would arm its own exit-handler interval
  // during the unref'd wait, polluting the Timeout count asserted below.
  const { port1, port2 } = new MessageChannel()
  port1.on('message', () => {})
  try {
    void binder.watchRemote('sess-view', () => {})
    await withDeadline(listGate.entered, 1000, 'the initial watch list() gate')
    const started = Date.now()
    await binder.dispose()
    const elapsed = Date.now() - started
    assert.ok(elapsed < 2000, `dispose returned in ${elapsed}ms, bounded by the timeout`)
    assert.equal(timeoutCount(), baseline, 'the wait timer is cleared and unref-ed')
    const startedAgain = Date.now()
    await binder.dispose()
    const disposeAgain = Date.now() - startedAgain
    const startedDetach = Date.now()
    await binder.detach()
    const detachElapsed = Date.now() - startedDetach
    assert.ok(disposeAgain < 20, `a later dispose returned in ${disposeAgain}ms without re-waiting the abandoned body`)
    assert.ok(detachElapsed < 20, `a later detach returned in ${detachElapsed}ms without re-waiting the abandoned body`)
    await sleep(80)
    assert.equal(timeoutCount(), baseline, 'no timer remains after the observe window')
    assert.equal(binder.isReadOnlyView(), false)
  } finally {
    port1.close()
    port2.close()
    delete process.env.DSH_SESSION_ROOT
    rmSync(root, { recursive: true, force: true })
  }
})

test('detach during the remote watch stat loop', {
  skip: 'stat is a module-level node:fs/promises import with no injection seam; the checkpoint cannot be gated deterministically without changing production imports',
}, async () => {})

// ---------------------------------------------------------------------------
// Agent-preset composition (issue #2): a bare create/resume composes against
// the empty global layer — web/headless profiles load their tool plugins
// per-agent THROUGH the preset, so the agent publishes with only the `skill`
// tool. /new must join the default preset like the host's own creators do;
// a cold resume must rejoin the session's recorded preset. Every failure
// degrades to the bare composition (tui profiles resolve no presets and load
// tools globally — bare is correct there).

/** Fake factory-setup context: `installModelSelection` only needs `.on`. */
const fakeAgentCtx = { on: () => () => {} }

function makePresetsService({ defaultId = 'standard', failResolve = false, failMount = false } = {}) {
  const calls = { resolve: [], mount: [] }
  return {
    calls,
    async resolve(presetId) {
      calls.resolve.push(presetId)
      if (failResolve) throw new Error('no presets configured')
      return { id: presetId ?? defaultId }
    },
    async mount(agentCtx, presetId) {
      calls.mount.push({ agentCtx, presetId })
      if (failMount) throw new Error('preset exploded')
    },
  }
}

function makePresetContext({ registry, headers = [], presets, observation }) {
  return {
    agents: registry.agents,
    logger: { warnings: [], warn(...args) { this.warnings.push(args.join(' ')) } },
    get(key) {
      if (key === 'agentPresets') return presets
      if (key === 'sessionPersistence') return { list: async () => headers }
      if (key === 'sessionQuery') {
        return { observeSession: async () => observation ?? { projections: { values: {} } } }
      }
      return undefined
    },
  }
}

test('createNew joins the default preset: meta records it, setup mounts it', async () => {
  const reg = makeRegistry()
  const presets = makePresetsService({ defaultId: 'standard' })
  const binder = new SessionBinder(makePresetContext({ registry: reg, presets }))
  const result = await binder.createNew('/tmp/work')
  assert.equal(result.mode, 'created')
  // The DEFAULT preset (resolve called with no id), recorded in meta —
  // this is what keeps /resume and the projections consistent with
  // web-created sessions.
  assert.deepEqual(presets.calls.resolve, [undefined])
  assert.equal(reg.calls.createOptions.meta.agentPreset, 'standard')
  assert.equal(reg.calls.createOptions.meta.cwd, '/tmp/work')
  // The factory setup mounts the SAME preset id onto the agent context.
  await reg.calls.createOptions.setup(fakeAgentCtx)
  assert.deepEqual(presets.calls.mount, [{ agentCtx: fakeAgentCtx, presetId: 'standard' }])
})

test('createNew composes bare when the composition has no presets service (tui profile)', async () => {
  const reg = makeRegistry()
  // Plain {agents} context — no get(), no agentPresets: the tui shape.
  const binder = new SessionBinder({ agents: reg.agents })
  await binder.createNew('/tmp/work')
  assert.equal(reg.calls.createOptions.meta.agentPreset, undefined)
})

test('createNew degrades to bare when the default preset cannot resolve — and warns', async () => {
  const reg = makeRegistry()
  const presets = makePresetsService({ failResolve: true })
  const ctx = makePresetContext({ registry: reg, presets })
  const binder = new SessionBinder(ctx)
  // /new itself must survive: the agent publishes bare (host invariant
  // warning is the backstop), the phone-side flow never dies.
  const result = await binder.createNew('/tmp/work')
  assert.equal(result.mode, 'created')
  assert.equal(reg.calls.createOptions.meta.agentPreset, undefined)
  assert.ok(ctx.logger.warnings.some(w => w.includes('resolve failed')), 'resolve failure is logged')
})

test('preset mount failure degrades to bare — the create still succeeds', async () => {
  const reg = makeRegistry()
  const presets = makePresetsService({ failMount: true })
  const ctx = makePresetContext({ registry: reg, presets })
  const binder = new SessionBinder(ctx)
  const result = await binder.createNew('/tmp/work')
  assert.equal(result.mode, 'created')
  assert.equal(reg.calls.createOptions.meta.agentPreset, 'standard')
  await reg.calls.createOptions.setup(fakeAgentCtx)
  assert.equal(presets.calls.mount.length, 1)
  assert.ok(ctx.logger.warnings.some(w => w.includes('mount failed')), 'mount failure is logged')
})

test('cold resume rejoins the preset recorded in the session projection', async () => {
  const reg = makeRegistry()
  const presets = makePresetsService({ defaultId: 'standard' })
  const binder = new SessionBinder(makePresetContext({
    registry: reg,
    presets,
    // The durable record is the `agent-preset/selected` projection (the
    // presets service appends it on mount) — NOT the meta header.
    observation: { projections: { values: { agentPreset: 'standard' } } },
  }))
  // Fresh process: the session is not live — the cold arm runs.
  const result = await binder.bind('sess-preset')
  assert.equal(result.mode, 'resumed')
  await reg.calls.resumeRecords[0].setup(fakeAgentCtx)
  assert.deepEqual(presets.calls.mount, [{ agentCtx: fakeAgentCtx, presetId: 'standard' }])
})

test('cold resume of a preset-less session stays bare (no setup, no mount)', async () => {
  const reg = makeRegistry()
  const presets = makePresetsService()
  const binder = new SessionBinder(makePresetContext({
    registry: reg,
    presets,
    observation: { projections: { values: {} } },
  }))
  await binder.bind('sess-bare')
  assert.equal(reg.calls.resumeRecords[0].setup, undefined,
    'a session created before the fix has nothing to rejoin')
  assert.equal(presets.calls.mount.length, 0)
})

test('cold resume without a session query at all stays bare (tui profile)', async () => {
  const reg = makeRegistry()
  const binder = new SessionBinder({ agents: reg.agents })
  await binder.bind('sess-cold')
  assert.equal(reg.calls.resumeRecords[0].setup, undefined)
})

// dsh 0.1.5-rc.1 wraps every list() entry in a {header, ...} snapshot; the
// seam must normalize before reading id/cwd or sessionDirOf goes undefined.

test('sessionDirOf resolves through 0.1.5 snapshot list entries', async () => {
  const reg = makeRegistry()
  const headers = [{ header: { id: 'snap-dir', cwd: '/proj/snap' }, revision: { c: 1n }, sizeBytes: 1 }]
  const binder = new SessionBinder(makeGuardContext({ headers, registry: reg }))
  assert.equal(
    await binder.sessionDirOf('snap-dir'),
    join(sessionLogRoot(), projectKeyFor('/proj/snap'), 'snap-dir'),
  )
})

test('sessionDirOf returns undefined when the snapshot header carries no cwd', async () => {
  const reg = makeRegistry()
  const headers = [{ header: { id: 'snap-nocwd' } }]
  const binder = new SessionBinder(makeGuardContext({ headers, registry: reg }))
  assert.equal(await binder.sessionDirOf('snap-nocwd'), undefined)
})
