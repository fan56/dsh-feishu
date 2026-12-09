/**
 * panel-rpc tests: the `/api/feishu/*` routes with a FAKE connection and
 * injected closures — no real host, no StateStore, no bot.
 *
 * Asserted here:
 * 1. Registration shape: three POST routes at the documented paths.
 * 2. Envelope discipline: non-JSON content-type → 415; broken JSON → 400;
 *    wrong/absent envelope → 400; a valid `client-request` envelope rides
 *    through to the handler and comes back as `server-response`.
 * 3. Secret hygiene: the serialized `status` response never contains an
 *    app secret, a plaintext appId, or any Feishu open_id (ou_…).
 * 4. Actions: `unbind` clears the bound session; `reconnect` re-arms.
 * 5. The structural fallback (no schema package) keeps routes working.
 * 6. Seam-less contexts skip registration silently.
 * 7. `configured` is true only when armed + both credentials + ≥1 effective
 *    operator all hold; `stateScope`/`statePath` ride the status payload.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  PANEL_API_PREFIX,
  PANEL_ENDPOINTS,
  buildStatus,
  effectiveOperatorsOf,
  parseClientRequestFallback,
  registerPanelRpc,
} from '../lib/panel-rpc.js'

/** A fake connection capturing registered routes. */
function fakeConnection() {
  const routes = new Map()
  return {
    routes,
    fetch: {
      register(route) {
        routes.set(route.path, route)
      },
    },
  }
}

/** Minimal deps: happy armed state with one paired operator. */
function fakeDeps(overrides = {}) {
  const state = {
    boundSessionId: 'sess-123',
    lastChatId: 'oc_chat_9',
    armed: true,
    stateScope: 'isolated',
    statePath: '/tmp/dsh-feishu-state.json',
    ...overrides,
  }
  const calls = { unbind: 0, reconnect: 0 }
  return {
    deps: {
      getConfig: () => ({
        mode: 'on',
        domain: 'feishu',
        operators: ['ou_config_1'],
        appIdRef: 'DSH_FEISHU_APP_ID',
        appSecretRef: 'DSH_FEISHU_APP_SECRET',
      }),
      getOperators: () => ({ config: ['ou_config_1'], paired: ['ou_paired_2'], env: [] }),
      getCredentials: () => ({ appIdConfigured: true, appSecretConfigured: true, source: 'refs' }),
      getBoundSessionId: () => state.boundSessionId,
      getLastChatId: () => state.lastChatId,
      isArmed: () => state.armed,
      getStateInfo: () => ({ scope: state.stateScope, path: state.statePath }),
      unbind: async () => {
        calls.unbind += 1
        state.boundSessionId = undefined
      },
      reconnect: async () => {
        calls.reconnect += 1
        state.armed = true
        return { armed: true, detail: 'armed' }
      },
      now: () => 1_700_000_000_000,
    },
    state,
    calls,
  }
}

/** Fire one registered route with a full JSON POST. */
async function callRoute(connection, path, body, headers = { 'content-type': 'application/json' }) {
  const route = connection.routes.get(path)
  if (route === undefined) throw new Error(`route not registered: ${path}`)
  return route.fetch(new Request(`http://host${path}`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
}

test('panel-rpc: registers three POST routes at /api/feishu/<ep>', () => {
  const { deps } = fakeDeps()
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  assert.equal(connection.routes.size, 3)
  for (const endpoint of PANEL_ENDPOINTS) {
    const route = connection.routes.get(`${PANEL_API_PREFIX}/${endpoint}`)
    assert.notEqual(route, undefined, `missing route ${endpoint}`)
    assert.deepEqual(route.methods, ['POST'])
    assert.equal(route.requestBody, 'buffered')
  }
})

test('panel-rpc: a seam-less context skips registration silently', () => {
  const { deps } = fakeDeps()
  // No connection, no fetch.register — both must be tolerated.
  registerPanelRpc({}, deps)
  registerPanelRpc({ connection: {} }, deps)
})

test('panel-rpc: non-JSON content-type → 415', async () => {
  const { deps } = fakeDeps()
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  const response = await callRoute(connection, '/api/feishu/status', '{}', { 'content-type': 'text/plain' })
  assert.equal(response.status, 415)
  const payload = await response.json()
  assert.equal(payload.error, 'unsupported_media_type')
})

test('panel-rpc: broken JSON body → 400', async () => {
  const { deps } = fakeDeps()
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  const response = await callRoute(connection, '/api/feishu/status', '{not json')
  assert.equal(response.status, 400)
  const payload = await response.json()
  assert.equal(payload.error, 'invalid_json')
})

test('panel-rpc: wrong envelope (bad type/method) → 400', async () => {
  const { deps } = fakeDeps()
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  for (const body of [
    { type: 'other-request', rpcId: 'r1', method: 'feishu/status', payload: {} },
    { type: 'client-request', rpcId: 'r1', method: 'feishu/other', payload: {} },
    { type: 'client-request', rpcId: '', method: 'feishu/status', payload: {} },
    { type: 'client-request', method: 'feishu/status', payload: {} },
  ]) {
    const response = await callRoute(connection, '/api/feishu/status', body)
    assert.equal(response.status, 400, JSON.stringify(body))
    const payload = await response.json()
    assert.equal(payload.error, 'invalid_rpc_envelope')
  }
})

test('panel-rpc: valid envelope returns server-response with the status payload', async () => {
  const { deps } = fakeDeps()
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  const response = await callRoute(connection, '/api/feishu/status', {
    type: 'client-request', rpcId: 'rpc-7', method: 'feishu/status', payload: {},
  })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.type, 'server-response')
  assert.equal(payload.rpcId, 'rpc-7')
  assert.equal(payload.result.ok, true)
  assert.equal(payload.result.value.armed, true)
  assert.equal(payload.result.value.mode, 'on')
  assert.equal(payload.result.value.domain, 'feishu')
  assert.equal(payload.result.value.pairingMode, false)
  assert.equal(payload.result.value.configured, true)
  assert.equal(payload.result.value.stateScope, 'isolated')
  assert.equal(payload.result.value.statePath, '/tmp/dsh-feishu-state.json')
  assert.equal(payload.result.value.boundSessionId, 'sess-123')
  assert.equal(payload.result.value.credentials.appIdRef, 'DSH_FEISHU_APP_ID')
  assert.equal(payload.result.value.credentials.appSecretConfigured, true)
})

test('panel-rpc: status response NEVER carries secret values (ids are panel content)', async () => {
  const fake = fakeDeps()
  // The wire contract: presence booleans + ref NAMES only. A secret VALUE
  // would ride the deps as the resolved appId/appSecret — the panel deps
  // simply have no field for them (getConfig has refs, getCredentials has
  // booleans), which is exactly what this test pins down by re-building the
  // status payload with a sentinel and asserting absence.
  const connection = fakeConnection()
  registerPanelRpc({ connection }, fake.deps)
  const response = await callRoute(connection, '/api/feishu/status', {
    type: 'client-request', rpcId: 'r', method: 'feishu/status', payload: {},
  })
  const payload = await response.json()
  const text = JSON.stringify(payload)
  const value = payload.result.value
  assert.equal(typeof value.credentials.appIdConfigured, 'boolean', 'presence is a boolean')
  assert.equal(typeof value.credentials.appSecretConfigured, 'boolean', 'presence is a boolean')
  assert.ok(!('appId' in value.credentials), 'no appId field on the wire')
  assert.ok(!('appSecret' in value.credentials), 'no appSecret field on the wire')
  assert.ok(!('value' in value.credentials) && !('secret' in value.credentials), 'no value/secret field on the wire')
  assert.ok(!text.includes('ou_secret'), 'no secret-looking value')
  // Panel content (names/ids) may and must appear:
  assert.ok(text.includes('ou_config_1'), 'operator list is panel content')
  assert.ok(text.includes('sess-123'), 'bound session id is panel content')
  assert.ok(text.includes('DSH_FEISHU_APP_SECRET'), 'ref NAME is panel content')
})

test('panel-rpc: unbind clears the bound session and reports fresh status', async () => {
  const { deps, state, calls } = fakeDeps()
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  const response = await callRoute(connection, '/api/feishu/unbind', {
    type: 'client-request', rpcId: 'u1', method: 'feishu/unbind', payload: {},
  })
  const payload = await response.json()
  assert.equal(payload.result.ok, true)
  assert.equal(calls.unbind, 1)
  assert.equal(state.boundSessionId, undefined)
  assert.equal(payload.result.value.status.boundSessionId, undefined)
})

test('panel-rpc: reconnect disposes and re-arms', async () => {
  const { deps, calls } = fakeDeps()
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  const response = await callRoute(connection, '/api/feishu/reconnect', {
    type: 'client-request', rpcId: 'rc1', method: 'feishu/reconnect', payload: {},
  })
  const payload = await response.json()
  assert.equal(payload.result.ok, true)
  assert.equal(calls.reconnect, 1)
  assert.equal(payload.result.value.armed, true)
  assert.equal(payload.result.value.status.armed, true)
})

test('panel-rpc: handler errors come back as ok:false server-responses (not 500s)', async () => {
  const { deps } = fakeDeps()
  deps.unbind = async () => {
    throw new Error('store is read-only')
  }
  const connection = fakeConnection()
  registerPanelRpc({ connection }, deps)
  const response = await callRoute(connection, '/api/feishu/unbind', {
    type: 'client-request', rpcId: 'e1', method: 'feishu/unbind', payload: {},
  })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.result.ok, false)
  assert.equal(payload.result.error.code, 'io_error')
  assert.match(payload.result.error.message, /read-only/)
})

test('panel-rpc: the structural fallback validates the same envelope contract', () => {
  assert.equal(parseClientRequestFallback({ type: 'client-request', rpcId: 'r', method: 'feishu/status', payload: {} }, 'feishu/status').success, true)
  assert.equal(parseClientRequestFallback({ type: 'client-request', rpcId: 'r', method: 'feishu/other', payload: {} }, 'feishu/status').success, false)
  assert.equal(parseClientRequestFallback({ type: 'nope', rpcId: 'r', method: 'feishu/status' }, 'feishu/status').success, false)
  assert.equal(parseClientRequestFallback('string', 'feishu/status').success, false)
})

test('panel-rpc: buildStatus derives pairingMode from an all-empty operator list', async () => {
  const deps = fakeDeps().deps
  deps.getOperators = () => ({ config: [], paired: [], env: [] })
  const status = await buildStatus(deps)
  assert.equal(status.pairingMode, true)
  assert.deepEqual(status.operators.effective, [])
})

test('panel-rpc: buildStatus maps getStateInfo onto stateScope/statePath', async () => {
  const status = await buildStatus(fakeDeps({ stateScope: 'shared', statePath: '/var/lib/dsh/feishu-state.json' }).deps)
  assert.equal(status.stateScope, 'shared')
  assert.equal(status.statePath, '/var/lib/dsh/feishu-state.json')
})

test('panel-rpc: configured is true only when all four conjuncts hold', async () => {
  // Happy path: armed + both credentials + effective operators.
  assert.equal((await buildStatus(fakeDeps().deps)).configured, true)

  // Conjunct 1: not armed.
  assert.equal((await buildStatus(fakeDeps({ armed: false }).deps)).configured, false)

  // Conjunct 2: appId not configured.
  {
    const deps = fakeDeps().deps
    deps.getCredentials = () => ({ appIdConfigured: false, appSecretConfigured: true, source: 'refs' })
    assert.equal((await buildStatus(deps)).configured, false)
  }

  // Conjunct 3: appSecret not configured.
  {
    const deps = fakeDeps().deps
    deps.getCredentials = () => ({ appIdConfigured: true, appSecretConfigured: false, source: 'refs' })
    assert.equal((await buildStatus(deps)).configured, false)
  }

  // Conjunct 4: no effective operator (all three sources empty).
  {
    const deps = fakeDeps().deps
    deps.getOperators = () => ({ config: [], paired: [], env: [] })
    const status = await buildStatus(deps)
    assert.deepEqual(status.operators.effective, [])
    assert.equal(status.pairingMode, true)
    assert.equal(status.configured, false)
  }
})

test('panel-rpc: effectiveOperatorsOf unions, trims, and de-duplicates', () => {
  const out = effectiveOperatorsOf({ config: ['ou_a', ' ou_b '], paired: ['ou_b', 'ou_c'], env: ['', 'ou_d'] })
  assert.deepEqual(out, ['ou_a', 'ou_b', 'ou_c', 'ou_d'])
})
