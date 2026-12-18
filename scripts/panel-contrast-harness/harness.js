/*
 * Host-like render harness for a plugin's classic client artifact.
 *
 * Before running, edit TARGET below:
 *   - slot names, locale namespace, rpc prefix
 *   - the status fixture (replace the placeholder!)
 *   - optional settings snapshot / credential refs
 * Everything else (loader, ctx stubs, mount paths) can stay as-is for dsh.
 */
(function () {
  const getChunk = window.__getChunk
  const pluginDef = window.__pluginDef

  /* ── TARGET: replace with the target plugin's values ─────────────── */
  const TARGET = {
    // ctx.locale.register(<localeNs>, { zh, en }) in the plugin artifact.
    localeNs: 'dshFeishuPanel',
    // Slot names the plugin registers. Mount('main') vs mount('row') pick these.
    mainSlot: 'main',
    rowSlot: 'plugins.row.config',
    // RPC method prefix the plugin prepends to endpoints, e.g. 'feishu/'.
    rpcPrefix: 'feishu/',
    // props.view value for the full page (summary views are not mounted here).
    pageView: 'page',
    // Return the `value` inside the host {ok, value} envelope for each endpoint
    // suffix (the part after rpcPrefix).
    rpcFixtures: {
      // TODO: replace with the target plugin's status fixture — the exact shape
      // `actions.rpc('status')` returns in the target repo.
      status: () => {
        const now = Date.now()
        return {
          armed: true, mode: 'on', domain: 'feishu', pairingMode: false, configured: true,
          operators: { config: ['ou_7a1c2d3e4f5a6b7c8d9e0f12'], paired: ['ou_9a8b7c6d5e4f3a2b1c0d9e8f'], env: [], effective: ['ou_7a1c2d3e4f5a6b7c8d9e0f12', 'ou_9a8b7c6d5e4f3a2b1c0d9e8f'] },
          credentials: { appIdConfigured: true, appSecretConfigured: true, appIdRef: 'DSH_FEISHU_APP_ID', appSecretRef: 'DSH_FEISHU_APP_SECRET', source: 'credential-service' },
          stateScope: 'shared', statePath: '/home/example/.dsh/profiles/web/feishu-state.json',
          boundSessionId: 'sess_7f3a9c2e', lastChatId: 'oc_9b2e4c6d8f0a', ts: now - 42000, version: '0.28.0',
          connection: { state: 'connected', reconnectAttempts: 2, lastConnectTime: now - 3600000, nextConnectTime: undefined, lastError: undefined, since: now - 3600000 },
        }
      },
      // Optional: upgrade check/run (delete if the plugin has no upgrade flow).
      upgrade: (payload) => (payload && payload.action === 'run'
        ? { ok: true, version: payload.target }
        : { current: '0.28.0', latest: '0.29.0', updateAvailable: true }),
      // Optional: identity/config write (delete if unused).
      'config/write': (payload) => ({
        ok: true, key: payload && payload.key, value: payload && payload.value,
      }),
    },
    // Settings snapshot for plugins that read ctx.configForms. Return null to
    // disable (rowProps then omits `form`). Replace with the target snapshot shape:
    // { value: { /* volatile fields */ }, status: 'ready', revision: 7, writable: true }
    snapshot: () => ({
      value: {
        statusIntervalMs: 5000, bodySegmentChars: 3500, resumeListStyle: 'auto', btwContextMessages: 6,
        backgroundPush: 'off', roundButtons: 'off', toolDetail: 'off', askRace: true,
        askRouterTakeover: false, foreignAskAnswer: false, askTimeoutMs: 3600000, navbarEntry: 'auto',
        mode: 'on', domain: 'feishu', stateScope: 'shared',
        operators: ['ou_7a1c2d3e4f5a6b7c8d9e0f12'],
        appIdRef: 'DSH_FEISHU_APP_ID', appSecretRef: 'DSH_FEISHU_APP_SECRET', appId: '', appSecret: '',
      },
      status: 'ready', revision: 7, writable: true,
    }),
    // Set true if the plugin calls ctx.remote.credentials.describe/set/unset.
    useCredentials: true,
    // Refs passed to describe(); replace with the target credential ref names.
    credentialRefs: ['DSH_FEISHU_APP_ID', 'DSH_FEISHU_APP_SECRET'],
  }
  /* ── end TARGET ──────────────────────────────────────────────────── */

  const snapshotInit = TARGET.snapshot()
  const listeners = new Set()
  const formSource = snapshotInit === null ? null : {
    getSnapshot: () => snapshotInit,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    mutate: async (ops, revision) => {
      if (revision !== snapshotInit.revision) return false
      for (const op of ops) if (op.op === 'set') snapshotInit.value[op.path[0]] = op.value
      snapshotInit.revision += 1
      for (const listener of listeners) listener(snapshotInit)
      return true
    },
  }

  function boot() {
    const React = getChunk('client.react.js')
    const ReactDOMClient = getChunk('client.react-dom-client.js')
    const plugin = pluginDef.factory((id) => {
      if (id === 'react') return React
      throw new Error('plugin required unexpected module: ' + id)
    })
    const dicts = {}
    const registrations = {}
    const rpcLog = []
    const rpc = async (endpoint, payload) => {
      rpcLog.push([endpoint, payload])
      const fixture = TARGET.rpcFixtures[endpoint]
      if (typeof fixture === 'function') return JSON.parse(JSON.stringify(fixture(payload) ?? { ok: true }))
      return { ok: true }
    }
    const credentials = {
      describe: async (refs) => {
        const list = Array.isArray(refs) ? refs : TARGET.credentialRefs
        const value = {}
        for (const ref of list) value[ref] = { configured: true, writable: true }
        return { ok: true, value }
      },
      set: async () => ({ ok: true }),
      unset: async () => ({ ok: true }),
    }
    const ctx = {
      locale: {
        register: (ns, dict) => { dicts[ns] = dict; return () => {} },
        bind: (ns) => (key, args) => {
          const dict = (dicts[ns] && dicts[ns].zh) || {}
          let out = String(dict[key] !== undefined ? dict[key] : key)
          for (const [k, v] of Object.entries(args || {})) out = out.replaceAll(`{${k}}`, String(v))
          return out
        },
      },
      effect: (setup) => { const cleanup = setup(); return () => { if (typeof cleanup === 'function') cleanup() } },
      slots: {
        inject: (slot, factory) => factory(),
        register: (options, component) => {
          registrations[options.name] = { options, component }
          return component
        },
      },
      remote: TARGET.useCredentials ? { credentials } : {},
      connection: {
        rpc: {
          call: async (api, method, payload) => {
            const endpoint = TARGET.rpcPrefix !== '' && method.startsWith(TARGET.rpcPrefix)
              ? method.slice(TARGET.rpcPrefix.length)
              : method
            return { ok: true, value: await rpc(endpoint, payload) }
          },
        },
      },
      configForms: formSource === null ? undefined : { get: () => formSource },
    }
    plugin.apply(ctx)
    const t = ctx.locale.bind(TARGET.localeNs)
    const mainOptions = registrations[TARGET.mainSlot].options
    const rowOptions = registrations[TARGET.rowSlot].options
    const propsFrom = (options) => (typeof options.inject === 'function' ? options.inject() : {})
    const mainProps = () => Object.assign({}, propsFrom(mainOptions), { t, view: TARGET.pageView })
    const rowProps = () => Object.assign({}, propsFrom(rowOptions), {
      t, view: TARGET.pageView,
      ...(formSource === null ? {} : {
        form: { state: snapshotInit, mutate: (ops, revision) => formSource.mutate(ops, revision) },
      }),
    })

    let root = null
    function mount(path, theme) {
      document.body.toggleAttribute('data-ds-dark-theme', theme === 'dark')
      // macOS frame clearance; remove this line to test the non-darwin path.
      document.documentElement.setAttribute('data-platform', 'darwin')
      if (root !== null) { root.unmount(); root = null }
      const app = document.getElementById('app')
      if (path === 'main') {
        app.innerHTML = '<div class="frame"><div class="sidebarCol">' +
          '<div class="side-item">会话</div><div class="side-item">插件</div>' +
          '<div class="side-item active">插件面板</div><div class="side-item">设置</div>' +
          '</div><div class="centerCol"><div class="mainPanel" id="slot"></div></div></div>'
      } else {
        // Host Plugins row path: host draws the row header; the row scrolls in .rowScroll.
        app.innerHTML = '<div class="frame" data-row-mode="true"><div class="centerCol"><div class="rowScroll"><div class="rowInner">' +
          '<div class="host-row-head"><div class="host-crumb">插件 / 已安装</div>' +
          '<h1 class="host-row-title">飞书机器人</h1>' +
          '<p class="host-row-desc">@aiwayds/dsh-feishu · 飞书 / Lark 机器人桥接</p></div>' +
          '<div id="slot"></div></div></div></div></div>'
      }
      const hostSlot = document.getElementById('slot')
      root = ReactDOMClient.createRoot(hostSlot)
      const component = path === 'main'
        ? registrations[TARGET.mainSlot].component
        : registrations[TARGET.rowSlot].component
      root.render(React.createElement(component, path === 'main' ? mainProps() : rowProps()))
    }
    window.__harness = { mount, registrations, rpcLog, TARGET }
    return { React, ReactDOMClient, keys: Object.keys(ReactDOMClient), reactVersion: React.version }
  }
  try {
    window.__bootInfo = boot()
  } catch (error) {
    window.__bootError = String(error && error.stack || error)
    console.error(error)
  }
})()
