import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  bridgeSdkLogger,
  createConnectionTracker,
  FeishuApiError,
  LarkClient,
  mergeConnectionStatus,
  requestFeishu,
} from '../lib/lark-client.js'

test('warn matching "no <event> handler" downgrades to debug', () => {
  const entries = []
  const logger = bridgeSdkLogger((level, message) => entries.push([level, message]))
  logger.warn('no im.message.message_read_v1 handler')
  logger.warn('  no im.message.reaction.created_v1 handle ')
  assert.deepEqual(entries, [
    ['debug', 'no im.message.message_read_v1 handler'],
    ['debug', '  no im.message.reaction.created_v1 handle '],
  ])
})

test('warn called with the LoggerProxy array shape still matches and downgrades', () => {
  // The SDK's LoggerProxy forwards its collected args as ONE ARRAY — the
  // flatten step must unwrap that layer or every match fails behind a
  // JSON `["…"]` wrapper.
  const entries = []
  const logger = bridgeSdkLogger((level, message) => entries.push([level, message]))
  logger.warn(['no im.message.message_read_v1 handler'])
  logger.warn(['no im.message.reaction.created_v1 handle'])
  // Real warnings in the same shape pass through at warn severity.
  logger.warn(['websocket connection lost, reconnecting'])
  assert.deepEqual(entries, [
    ['debug', 'no im.message.message_read_v1 handler'],
    ['debug', 'no im.message.reaction.created_v1 handle'],
    ['warn', 'websocket connection lost, reconnecting'],
  ])
})

test('real SDK warnings and errors keep their severity and content', () => {
  const entries = []
  const logger = bridgeSdkLogger((level, message) => entries.push([level, message]))
  logger.warn('websocket connection lost, reconnecting')
  logger.error('send message failed:', { code: 99991663 })
  logger.info('token refreshed')
  assert.deepEqual(entries, [
    ['warn', 'websocket connection lost, reconnecting'],
    ['error', 'send message failed: {"code":99991663}'],
    ['debug', 'token refreshed'],
  ])
})

test('no-handler downgrade is case-insensitive and rejects near misses', () => {
  const levels = []
  const logger = bridgeSdkLogger(level => levels.push(level))
  logger.warn('NO im.message.message_read_v1 HANDLER')
  logger.warn('no handler for event') // not the dispatcher's notice format
  assert.deepEqual(levels, ['debug', 'warn'])
})

// ------------------------------------------------- requestFeishu (P1 wrapper) --

/** Instant fake timer recording the requested backoff delays. */
function fakeSleep() {
  const delays = []
  return {
    delays,
    sleep: async ms => { delays.push(ms) },
  }
}

test('requestFeishu throws FeishuApiError on a fulfilled non-zero-code body', async () => {
  const { delays, sleep } = fakeSleep()
  await assert.rejects(
    requestFeishu(async () => ({ code: 99991663, msg: 'forbidden', data: {} }), { sleep }),
    error => {
      assert.ok(error instanceof FeishuApiError)
      assert.equal(error.feishuCode, 99991663)
      assert.equal(error.msg, 'forbidden')
      assert.match(error.message, /code=99991663/)
      return true
    },
  )
  // A plain business error is not rate-limited — no retry attempted.
  assert.deepEqual(delays, [])
})

test('requestFeishu passes a zero-code response through untouched', async () => {
  const result = await requestFeishu(async () => ({ code: 0, data: { message_id: 'om_1' } }))
  assert.deepEqual(result, { code: 0, data: { message_id: 'om_1' } })
})

test('requestFeishu retries HTTP 429 with backoff and then succeeds', async () => {
  const { delays, sleep } = fakeSleep()
  let calls = 0
  const result = await requestFeishu(async () => {
    calls++
    if (calls === 1) throw Object.assign(new Error('rate limited'), { response: { status: 429 } })
    return { code: 0, data: { ok: true } }
  }, { sleep })
  assert.deepEqual(result, { code: 0, data: { ok: true } })
  assert.equal(calls, 2)
  assert.deepEqual(delays, [500]) // exponential backoff base
})

test('requestFeishu retries a fulfilled rate-limit code body (11232)', async () => {
  const { delays, sleep } = fakeSleep()
  let calls = 0
  const result = await requestFeishu(async () => {
    calls++
    if (calls === 1) return { code: 11232, msg: 'too many requests' }
    return { code: 0, data: {} }
  }, { sleep })
  assert.equal(calls, 2)
  assert.deepEqual(delays, [500])
  assert.deepEqual(result, { code: 0, data: {} })
})

test('requestFeishu gives up after the retry budget under sustained limiting', async () => {
  const { delays, sleep } = fakeSleep()
  let calls = 0
  await assert.rejects(
    requestFeishu(async () => {
      calls++
      throw Object.assign(new Error('rate limited'), { response: { status: 429, data: { code: 230020 } } })
    }, { sleep }),
    // The original transport-shaped error propagates, not a wrapped one.
    error => error.message === 'rate limited',
  )
  assert.equal(calls, 3) // initial attempt + maxRetries=2
  assert.deepEqual(delays, [500, 1000]) // exponential schedule
})

test('requestFeishu does not retry non-rate-limit errors', async () => {
  const { delays, sleep } = fakeSleep()
  let calls = 0
  await assert.rejects(
    requestFeishu(async () => {
      calls++
      throw new Error('socket hang up')
    }, { sleep }),
    /socket hang up/,
  )
  assert.equal(calls, 1)
  assert.deepEqual(delays, [])
})

// ------------------------------------------------------- LarkClient.patchCard --

test('patchCard returns false when Feishu fulfills with a business error body', async () => {
  const errors = []
  const client = new LarkClient({
    appId: 'cli_test',
    appSecret: 'secret',
    domain: 'feishu',
    onError: (what, error) => errors.push([what, error]),
    sleep: async () => {},
  })
  // Test seam: replace the SDK transport method with one that FULFILLS an
  // error envelope — the historical bug was patchCard returning true here,
  // silently lying to finalizeTurn's fallback resend chain.
  ;(client.client.im.message).patch = async () => ({ code: 99991663, msg: 'forbidden' })
  const card = { config: { wide_screen_mode: true }, elements: [] }
  const ok = await client.patchCard('om_1', card)
  assert.equal(ok, false)
  assert.equal(errors.length, 1)
  assert.equal(errors[0][0], 'patch-card')
  assert.ok(errors[0][1] instanceof FeishuApiError)
  assert.equal(errors[0][1].feishuCode, 99991663)
})

test('patchCard returns true on a zero-code success body', async () => {
  const errors = []
  const client = new LarkClient({
    appId: 'cli_test',
    appSecret: 'secret',
    domain: 'feishu',
    onError: (what, error) => errors.push([what, error]),
    sleep: async () => {},
  })
  ;(client.client.im.message).patch = async () => ({ code: 0 })
  const card = { config: { wide_screen_mode: true }, elements: [] }
  assert.equal(await client.patchCard('om_1', card), true)
  assert.deepEqual(errors, [])
})

// --------------------------------------------------- connection chip / panel --

test('createConnectionTracker follows onReady / onReconnecting / onError', () => {
  let clock = 1_000
  const tracker = createConnectionTracker(() => clock)
  assert.deepEqual(tracker.snapshot(), { state: 'unknown', reconnectAttempts: 0, since: 1_000 })

  clock = 1_100
  tracker.onReady()
  assert.equal(tracker.status.state, 'connected')
  assert.equal(tracker.status.lastConnectTime, 1_100)
  assert.equal(tracker.status.since, 1_100)
  assert.equal(tracker.status.lastError, undefined)
  assert.equal(tracker.status.reconnectAttempts, 0)

  clock = 1_200
  tracker.onReconnecting()
  assert.equal(tracker.status.state, 'reconnecting')
  assert.equal(tracker.status.since, 1_200)

  clock = 1_300
  tracker.onError(new Error('ws connect failed'))
  assert.equal(tracker.status.state, 'failed')
  assert.equal(tracker.status.lastError, 'ws connect failed')
  assert.equal(tracker.status.since, 1_300)

  clock = 1_400
  tracker.onReconnected()
  assert.equal(tracker.status.state, 'connected')
  assert.equal(tracker.status.lastError, undefined)
  assert.equal(tracker.status.lastConnectTime, 1_400)

  // A WS-level error is recorded without inventing a lifecycle transition.
  clock = 1_500
  tracker.recordError('socket hiccup')
  assert.equal(tracker.status.state, 'connected')
  assert.equal(tracker.status.lastError, 'socket hiccup')

  const copy = tracker.snapshot()
  copy.state = 'failed'
  assert.equal(tracker.status.state, 'connected', 'snapshot is a defensive copy')
})

test('mergeConnectionStatus maps SDK fields and falls back to the tracked state', () => {
  const tracked = { state: 'reconnecting', reconnectAttempts: 2, lastError: 'earlier', since: 42 }
  assert.deepEqual(mergeConnectionStatus(undefined, tracked), tracked)
  assert.deepEqual(mergeConnectionStatus(null, tracked), tracked)
  assert.deepEqual(
    mergeConnectionStatus({ state: 'unknown-state', reconnectAttempts: '4', lastConnectTime: NaN }, tracked),
    tracked,
    'unknown/wrong-typed SDK fields never overwrite the tracked state',
  )

  const merged = mergeConnectionStatus({
    state: 'connected', reconnectAttempts: 5, lastConnectTime: 100, nextConnectTime: 200, junk: 'ignored',
  }, tracked)
  assert.equal(merged.state, 'connected')
  assert.equal(merged.reconnectAttempts, 5)
  assert.equal(merged.lastConnectTime, 100)
  assert.equal(merged.nextConnectTime, 200)
  assert.equal(merged.lastError, 'earlier', 'the tracked error survives the SDK merge')
  assert.equal(merged.since, 42)
  assert.ok(!('junk' in merged))
  assert.notEqual(merged, tracked, 'the merge returns a fresh object')
})

/** A fake WS handle plus access to the WS error sink handed to its factory. */
function clientWithHandle(handle) {
  let sink
  const client = new LarkClient({
    appId: 'cli_test',
    appSecret: 'secret',
    domain: 'feishu',
    wsFactory: (_options, _onMessage, onError) => {
      sink = onError
      return handle
    },
  })
  return { client, getSink: () => sink }
}

test('LarkClient.connectionStatus degrades to unknown for a handle with no status API', async () => {
  const { client, getSink } = clientWithHandle({ start: async () => {}, close: () => {} })
  assert.equal(client.connectionStatus().state, 'unknown', 'before start there is no handle')
  await client.start(() => {})
  const status = client.connectionStatus()
  assert.equal(status.state, 'unknown')
  assert.equal(status.reconnectAttempts, 0)
  assert.equal(status.lastError, undefined)
  assert.equal(typeof status.since, 'number')

  getSink()('ws-connect', new Error('socket died'))
  const afterError = client.connectionStatus()
  assert.equal(afterError.state, 'unknown', 'a WS error is recorded, not promoted to a fake state')
  assert.equal(afterError.lastError, 'socket died')
})

test('LarkClient.connectionStatus returns the merged SDK + tracked shape', async () => {
  const { client, getSink } = clientWithHandle({
    start: async () => {},
    close: () => {},
    connectionStatus: () => ({ state: 'connected', reconnectAttempts: 3, lastConnectTime: 111 }),
  })
  await client.start(() => {})
  getSink()('ws-connect', new Error('previous failure'))
  const status = client.connectionStatus()
  assert.equal(status.state, 'connected')
  assert.equal(status.reconnectAttempts, 3)
  assert.equal(status.lastConnectTime, 111)
  assert.equal(status.lastError, 'previous failure', 'the client tracker error is preserved')
  assert.equal(typeof status.since, 'number')
})

test('LarkClient.connectionStatus also accepts a getConnectionStatus-only handle', async () => {
  const { client } = clientWithHandle({
    start: async () => {},
    close: () => {},
    getConnectionStatus: () => ({ state: 'reconnecting', reconnectAttempts: 9 }),
  })
  await client.start(() => {})
  const status = client.connectionStatus()
  assert.equal(status.state, 'reconnecting')
  assert.equal(status.reconnectAttempts, 9)
  assert.deepEqual(Object.keys(status).sort(), ['reconnectAttempts', 'since', 'state'])
})

// ------------------------------------------------------- LarkClient.deleteCard --

test('deleteCard returns true on a zero-code success body and calls im.message.delete with the message path', async () => {
  const errors = []
  const client = new LarkClient({
    appId: 'cli_test', appSecret: 'secret', domain: 'feishu',
    onError: (what, error) => errors.push([what, error]),
    sleep: async () => {},
  })
  let seen
  ;(client.client.im.message).delete = async (payload) => { seen = payload; return { code: 0 } }
  assert.equal(await client.deleteCard('om_ask_1'), true)
  assert.deepEqual(seen, { path: { message_id: 'om_ask_1' } })
  assert.deepEqual(errors, [])
})

test('deleteCard returns false (never throws) on a business error or a thrown SDK fault', async () => {
  const errors = []
  const client = new LarkClient({
    appId: 'cli_test', appSecret: 'secret', domain: 'feishu',
    onError: (what, error) => errors.push([what, error]),
    sleep: async () => {},
  })
  ;(client.client.im.message).delete = async () => ({ code: 230002, msg: 'expired' })
  assert.equal(await client.deleteCard('om_ask_1'), false)
  assert.equal(errors.length, 1)
  assert.equal(errors[0][0], 'delete-card')
  assert.ok(errors[0][1] instanceof FeishuApiError)

  ;(client.client.im.message).delete = async () => { throw new Error('socket hang up') }
  assert.equal(await client.deleteCard('om_ask_2'), false)
  assert.equal(errors.length, 2)
  assert.equal(errors[1][0], 'delete-card')
})
