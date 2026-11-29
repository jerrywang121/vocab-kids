import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createRenderer, effectScope, nextTick, ssrContextKey } from 'vue'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

let server, App, useGoogleSync, useSettingsStore

before(async () => {
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: 'unrelated-app-dependencies',
      enforce: 'pre',
      load(id) {
        if (id.endsWith('/composables/useAppUpdate.js')) {
          return `import { ref } from 'vue'; export function useAppUpdate() { return { needRefresh: ref(false), dismissed: ref(false) } }`
        }
        if (id.endsWith('/components/AppHeader.vue') || id.endsWith('/components/UpdateBanner.vue')) {
          return '<template><div /></template>'
        }
      },
    }, vue()],
  })
  ;({ default: App } = await server.ssrLoadModule('/src/App.vue'))
  ;({ useGoogleSync } = await server.ssrLoadModule('/src/composables/useGoogleSync.js'))
  ;({ useSettingsStore } = await server.ssrLoadModule('/src/stores/useSettingsStore.js'))
  // Vite's SSR loader compiles the template for SSR; keep the real setup/mount lifecycle.
  App.render = () => null
})

after(async () => { await server?.close() })

const renderer = createRenderer({
  createElement: type => ({ type, children: [] }),
  createText: text => ({ text }),
  createComment: text => ({ text }),
  setText: (node, text) => { node.text = text },
  setElementText: (node, text) => { node.text = text },
  parentNode: node => node.parent,
  nextSibling: () => null,
  insert(node, parent) { node.parent = parent; parent.children.push(node) },
  remove() {},
  patchProp() {},
})

async function settle() {
  await nextTick()
  await new Promise(resolve => setImmediate(resolve))
  await nextTick()
}

function setup(t, options = {}) {
  const alerts = []
  const requests = []
  const timers = []
  const navigator = { onLine: options.online !== false }
  const listeners = new Map()
  const oldGlobals = Object.fromEntries(['window', 'document', 'navigator', 'google'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const mq = { matches: false, addEventListener() {}, removeEventListener() {} }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    matchMedia: () => mq,
    alert: message => alerts.push(message),
    addEventListener: (event, callback) => listeners.set(event, callback),
    removeEventListener: (event, callback) => { if (listeners.get(event) === callback) listeners.delete(event) },
  } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { body: { classList: { add() {}, remove() {}, toggle() {} } } } })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator })
  let authRequests = 0
  if (options.google) {
    globalThis.google = { accounts: { oauth2: { initTokenClient() { authRequests++; throw new Error('Unexpected authentication') } } } }
  } else delete globalThis.google
  t.after(() => {
    for (const [key, descriptor] of Object.entries(oldGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })

  const realSetTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 2000 || delay === 5000) { const timer = { callback, delay }; timers.push(timer); return timer }
    return realSetTimeout(callback, delay, ...args)
  })
  const realClearTimeout = globalThis.clearTimeout
  t.mock.method(globalThis, 'clearTimeout', timer => { if (!timer?.callback) realClearTimeout(timer) })
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init })
    if (options.fetch) return options.fetch(url, init, navigator)
    if (init.method === 'PATCH') return { ok: true, json: async () => ({ id: 'backup-id' }) }
    return { ok: true, json: async () => ({ exportedAt: options.remoteTime ?? '2024-01-01T00:00:00.000Z' }) }
  })

  const saved = new Map([
    ['vocab-settings', JSON.stringify({
      googleDriveEnabled: options.enabled !== false,
      googleDriveFileId: 'backup-id',
      googleAccessToken: 'cached-token',
      googleTokenExpiresAt: options.expired ? Date.now() - 1000 : Date.now() + 60_000,
      lastSyncAt: '2024-01-01T00:00:00.000Z',
    })],
    ['vocab-cards', JSON.stringify({ cards: [{ id: 'card-1', word: 'hydrated' }] })],
  ])
  const pinia = createPinia().use(createPersistedState({ storage: {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  } }))
  setActivePinia(pinia)
  const app = renderer.createApp(App)
  app.use(pinia)
  app.provide(ssrContextKey, { modules: new Set() })
  app.mount({ children: [] })
  const scope = effectScope()
  const sync = scope.run(() => useGoogleSync())
  t.after(() => { scope.stop(); app.unmount() })
  return { alerts, requests, timers, navigator, sync, settings: useSettingsStore(), authRequests: () => authRequests, emitOffline: () => listeners.get('offline')?.() }
}

async function finishStartup(fixture) {
  for (const timer of fixture.timers.filter(timer => timer.delay === 2000)) timer.callback()
  await settle()
}

test('startup sync uses the hydrated cached token and data without GIS or authentication', async t => {
  const f = setup(t)
  await finishStartup(f)
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[0].init.headers.Authorization, 'Bearer cached-token')
  assert.equal(f.requests[1].init.method, 'PATCH')
  const payload = JSON.parse(await f.requests[1].init.body.get('file').text())
  assert.equal(payload.cards[0].word, 'hydrated')
  assert.equal(f.alerts.length, 0)
  assert.equal(f.authRequests(), 0)
})

test('expired startup token shows the Sync Now reminder without prompting', async t => {
  const f = setup(t, { expired: true, google: true })
  await finishStartup(f)
  assert.equal(f.requests.length, 0)
  assert.equal(f.authRequests(), 0)
  assert.equal(f.alerts.length, 1)
  assert.match(f.alerts[0], /expired/i)
  assert.match(f.alerts[0], /Settings.*Backup\s*&\s*Sync.*Sync Now/i)
})

test('startup API failure displays the cause and Sync Now reminder', async t => {
  const f = setup(t, { fetch: async () => ({ ok: false }) })
  await finishStartup(f)
  assert.equal(f.requests.length, 1)
  assert.equal(f.alerts.length, 1)
  assert.match(f.alerts[0], /Failed to download backup/i)
  assert.match(f.alerts[0], /Settings.*Backup\s*&\s*Sync.*Sync Now/i)
})

test('startup protects newer remote data and tells the user to sync manually', async t => {
  const f = setup(t, { remoteTime: '2025-01-01T00:00:00.000Z', google: true })
  await finishStartup(f)
  assert.equal(f.requests.length, 1)
  assert.equal(f.authRequests(), 0)
  assert.equal(f.settings.lastSyncAt, '2024-01-01T00:00:00.000Z')
  assert.equal(f.alerts.length, 1)
  assert.match(f.alerts[0], /Newer data[\s\S]*Sync Now/i)
  assert.equal(f.sync.autoSync.value, false)
})

test('offline startup silently skips sync even with an expired token', async t => {
  const f = setup(t, { online: false, expired: true, google: true })
  await finishStartup(f)
  assert.equal(f.requests.length, 0)
  assert.equal(f.alerts.length, 0)
  assert.equal(f.authRequests(), 0)
})

test('losing connectivity during startup fails silently', async t => {
  const f = setup(t, { fetch: async (_url, _init, navigator) => { navigator.onLine = false; throw new Error('Network lost') } })
  await finishStartup(f)
  assert.equal(f.requests.length, 1)
  assert.equal(f.alerts.length, 0)
})

test('startup does nothing when Drive is not configured', async t => {
  const f = setup(t, { enabled: false, google: true })
  await finishStartup(f)
  assert.equal(f.requests.length, 0)
  assert.equal(f.alerts.length, 0)
  assert.equal(f.authRequests(), 0)
})

test('a later sync error does not trigger a startup popup', async t => {
  let fail = false
  const f = setup(t, { fetch: async (_url, init) => {
    if (fail) return { ok: false }
    return { ok: true, json: async () => init.method === 'PATCH' ? { id: 'backup-id' } : { exportedAt: '2024-01-01T00:00:00.000Z' } }
  } })
  await finishStartup(f)
  assert.equal(f.requests.length, 2)
  fail = true
  await f.sync.sync()
  await settle()
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  assert.equal(f.alerts.length, 0)
})

test('a concurrent later sync failure is not mistaken for a successful startup failure', async t => {
  let releaseUpload
  let downloads = 0
  const f = setup(t, { fetch: async (_url, init) => {
    if (init.method === 'PATCH') return new Promise(resolve => { releaseUpload = () => resolve({ ok: true, json: async () => ({ id: 'backup-id' }) }) })
    if (++downloads === 2) return { ok: false }
    return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
  } })
  await finishStartup(f)
  assert.equal(typeof releaseUpload, 'function')
  await f.sync.sync()
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  releaseUpload()
  await settle()
  assert.equal(f.alerts.length, 0)
})

test('a token expiring during startup download produces a reminder without uploading', async t => {
  let f
  f = setup(t, { fetch: async () => {
    await Promise.resolve()
    f.settings.updateSettings({ googleTokenExpiresAt: Date.now() - 1 })
    return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
  } })
  await finishStartup(f)
  assert.equal(f.requests.length, 1)
  assert.equal(f.alerts.length, 1)
  assert.match(f.alerts[0], /expired.*Sync Now/i)
})

test('a brief offline transition during an in-flight startup failure stays silent after reconnecting', async t => {
  let failDownload
  const f = setup(t, { fetch: async () => new Promise((_resolve, reject) => { failDownload = () => reject(new Error('Network lost')) }) })
  await finishStartup(f)
  assert.equal(typeof failDownload, 'function')
  f.navigator.onLine = false
  f.emitOffline()
  f.navigator.onLine = true
  failDownload()
  await settle()
  assert.equal(f.alerts.length, 0)
})
