import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createRenderer, effectScope, nextTick, ssrContextKey } from 'vue'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'

let server, App, useGoogleSync, useSettingsStore, useCardsStore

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
  ;({ useCardsStore } = await server.ssrLoadModule('/src/stores/useCardsStore.js'))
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
      googleDriveFileId: options.fileId === undefined ? 'backup-id' : options.fileId,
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
  return { alerts, requests, timers, navigator, sync, settings: useSettingsStore(), cards: useCardsStore(), authRequests: () => authRequests, emitOffline: () => listeners.get('offline')?.() }
}

async function finishStartup(fixture) {
  for (const timer of fixture.timers.filter(timer => timer.delay === 2000)) timer.callback()
  await settle()
}

function authorizeAs(token) {
  globalThis.google = { accounts: { oauth2: {
    revoke() {},
    initTokenClient: ({ callback }) => ({
      requestAccessToken: () => callback({ access_token: token, expires_in: 3600 }),
    }),
  } } }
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
  assert.equal(f.sync.syncError.value, null)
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
  assert.equal(f.sync.syncError.value, null)
})

test('startup upload failure after disconnect does not leave a Settings error', async t => {
  const f = setup(t, { fetch: async (_url, init, navigator) => {
    if (init.method === 'PATCH') { navigator.onLine = false; throw new Error('Upload lost') }
    return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
  } })
  await finishStartup(f)
  assert.equal(f.requests.length, 2)
  assert.equal(f.alerts.length, 0)
  assert.equal(f.sync.syncError.value, null)
})

test('silencing an offline startup failure preserves a concurrent manual error', async t => {
  let rejectStartup
  let downloads = 0
  const f = setup(t, { fetch: async () => {
    if (++downloads === 1) return new Promise((_resolve, reject) => { rejectStartup = reject })
    return { ok: false }
  } })
  await f.sync.sync({ force: true })
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  f.navigator.onLine = false
  f.emitOffline()
  rejectStartup(new Error('Startup network lost'))
  await settle()
  assert.equal(f.alerts.length, 0)
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
})

test('a disconnect and reconnect during startup cannot silently suspend auto-sync on a newer backup', async t => {
  let releaseStartup
  let downloads = 0
  const remote = { exportedAt: '2025-01-01T00:00:00.000Z' }
  const f = setup(t, { fetch: async () => {
    if (++downloads === 1) return new Promise(resolve => { releaseStartup = () => resolve({ ok: true, json: async () => remote }) })
    return { ok: true, json: async () => remote }
  } })
  f.sync.autoSync.value = true
  f.navigator.onLine = false
  f.emitOffline()
  f.navigator.onLine = true
  releaseStartup()
  await settle()
  assert.equal(f.alerts.length, 0)
  assert.equal(f.sync.syncError.value, null)
  assert.equal(f.sync.autoSync.value, true)
  assert.equal(f.requests.length, 1)

  f.cards.cards.push({ id: 'later-edit', word: 'edited' })
  await nextTick()
  for (const timer of f.timers.filter(timer => timer.delay === 5000)) timer.callback()
  await settle()
  assert.equal(f.sync.autoSync.value, false)
  assert.match(f.sync.syncError.value ?? '', /Newer data/i)
  assert.equal(f.requests.every(request => !request.init.method), true)
})

test('startup does not create a backup after losing connectivity during discovery', async t => {
  let releaseSearch
  const f = setup(t, { fileId: null, fetch: async (url, init) => {
    if (init.method === 'POST') return { ok: true, json: async () => ({ id: 'new-backup' }) }
    if (url.includes('/drive/v3/files?q=')) return new Promise(resolve => { releaseSearch = () => resolve({ ok: true, json: async () => ({ files: [] }) }) })
    throw new Error('Unexpected request')
  } })
  f.navigator.onLine = false
  f.emitOffline()
  f.navigator.onLine = true
  releaseSearch()
  await settle()
  assert.equal(f.requests.length, 1)
  assert.equal(f.settings.googleDriveFileId, null)
  assert.equal(f.alerts.length, 0)
})

test('a backup created during an offline transition keeps its file ID without resuming discovery', async t => {
  let releaseUpload
  const f = setup(t, { fileId: null, fetch: async (url, init) => {
    if (init.method === 'POST') return new Promise(resolve => { releaseUpload = () => resolve({ ok: true, json: async () => ({ id: 'created-backup' }) }) })
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [] }) }
    throw new Error('Unexpected request')
  } })
  await settle()
  assert.equal(typeof releaseUpload, 'function')
  f.navigator.onLine = false
  f.emitOffline()
  f.navigator.onLine = true
  releaseUpload()
  await settle()
  assert.equal(f.settings.googleDriveFileId, 'created-backup')
  assert.equal(f.requests.length, 2)
  assert.equal(f.alerts.length, 0)
})

test('a stale startup download cannot upload into a newly connected account', async t => {
  let releaseOldDownload, releaseNewDownload
  const f = setup(t, { fetch: async (url, init) => {
    const auth = init.headers.Authorization
    if (init.method === 'PATCH') return { ok: true, json: async () => ({ id: 'new-backup' }) }
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [{ id: 'new-backup', name: 'vocab-kids-backup.json' }] }) }
    if (auth === 'Bearer cached-token') return new Promise(resolve => { releaseOldDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return new Promise(resolve => { releaseNewDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2025-01-01T00:00:00.000Z' }) }) })
  } })
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  const connecting = f.sync.connect({ force: true })
  await settle()
  assert.equal(typeof releaseNewDownload, 'function')
  releaseOldDownload()
  await settle()
  const uploadsBeforeNewDownload = f.requests.filter(request => request.init.method === 'PATCH')
  releaseNewDownload()
  await connecting
  await settle()
  assert.equal(uploadsBeforeNewDownload.length, 0)
  assert.equal(f.sync.syncConflict.value?.remoteTime, '2025-01-01T00:00:00.000Z')
  assert.equal(f.alerts.length, 0)
})

test('a stale startup completion cannot mark the new account sync idle', async t => {
  let releaseOldDownload, releaseNewDownload
  const f = setup(t, { fetch: async (url, init) => {
    if (init.method === 'PATCH') return { ok: true, json: async () => ({ id: 'new-backup' }) }
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [{ id: 'new-backup', name: 'vocab-kids-backup.json' }] }) }
    if (init.headers.Authorization === 'Bearer cached-token') return new Promise(resolve => { releaseOldDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return new Promise(resolve => { releaseNewDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2025-01-01T00:00:00.000Z' }) }) })
  } })
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  const connecting = f.sync.connect({ force: true })
  await settle()
  releaseOldDownload()
  await settle()
  const syncingDuringNewDownload = f.sync.isSyncing.value
  releaseNewDownload()
  await connecting
  assert.equal(syncingDuringNewDownload, true)
})

test('an immediate reconnect is not cleared by the preceding disconnect', async t => {
  let releaseOldDownload
  const f = setup(t, { fetch: async () => new Promise(resolve => {
    releaseOldDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) })
  }) })
  const disconnecting = f.sync.disconnect()
  authorizeAs('new-account-token')
  await f.sync.connect({ force: true, skipSync: true })
  await disconnecting
  releaseOldDownload()
  await settle()
  assert.equal(f.settings.googleDriveEnabled, true)
  assert.equal(f.settings.googleAccessToken, 'new-account-token')
  assert.equal(f.settings.googleDriveFileId, null)
  assert.equal(f.settings.lastSyncAt, null)
})

test('a startup backup creation completing after disconnect cannot restore old metadata', async t => {
  let releaseOldUpload
  const f = setup(t, { fileId: null, fetch: async (url, init) => {
    if (init.method === 'POST') return new Promise(resolve => { releaseOldUpload = () => resolve({ ok: true, json: async () => ({ id: 'old-backup' }) }) })
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [] }) }
    throw new Error('Unexpected request')
  } })
  await settle()
  assert.equal(typeof releaseOldUpload, 'function')
  await f.sync.disconnect()
  releaseOldUpload()
  await settle()
  assert.equal(f.settings.googleDriveEnabled, false)
  assert.equal(f.settings.googleDriveFileId, null)
  assert.equal(f.settings.lastSyncAt, null)
  assert.equal(f.alerts.length, 0)
})

test('a late old-account creation cannot contaminate a reconnection in progress', async t => {
  let releaseOldUpload, releaseNewSearch
  const f = setup(t, { fileId: null, fetch: async (url, init) => {
    if (init.method === 'POST') return new Promise(resolve => { releaseOldUpload = () => resolve({ ok: true, json: async () => ({ id: 'old-backup' }) }) })
    if (url.includes('/drive/v3/files?q=') && init.headers.Authorization === 'Bearer cached-token') return { ok: true, json: async () => ({ files: [] }) }
    if (url.includes('/drive/v3/files?q=')) return new Promise(resolve => { releaseNewSearch = () => resolve({ ok: true, json: async () => ({ files: [{ id: 'new-backup', name: 'vocab-kids-backup.json' }] }) }) })
    return { ok: true, json: async () => ({ exportedAt: '2025-01-01T00:00:00.000Z' }) }
  } })
  await settle()
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  const connecting = f.sync.connect({ force: true })
  await settle()
  releaseOldUpload()
  await settle()
  const fileIdDuringSearch = f.settings.googleDriveFileId
  const timeDuringSearch = f.settings.lastSyncAt
  releaseNewSearch()
  await connecting
  assert.equal(fileIdDuringSearch, null)
  assert.equal(timeDuringSearch, null)
  assert.equal(f.settings.googleDriveFileId, 'new-backup')
  assert.equal(f.sync.syncConflict.value?.remoteTime, '2025-01-01T00:00:00.000Z')
})

test('a late old-account upload failure cannot alert in a new connection', async t => {
  let rejectOldUpload
  const f = setup(t, { fileId: null, fetch: async (url, init) => {
    if (init.method === 'POST') return new Promise((_resolve, reject) => { rejectOldUpload = reject })
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [] }) }
    throw new Error('Unexpected request')
  } })
  await settle()
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  await f.sync.connect({ force: true, skipSync: true })
  rejectOldUpload(new Error('Old upload failed'))
  await settle()
  assert.equal(f.settings.googleDriveEnabled, true)
  assert.equal(f.sync.syncError.value, null)
  assert.equal(f.alerts.length, 0)
  assert.equal(f.settings.googleDriveFileId, null)
  assert.equal(f.settings.lastSyncAt, null)
})

test('a stale startup download error cannot alert or replace the new connection state', async t => {
  let rejectOldDownload, releaseNewDownload
  const f = setup(t, { fetch: async (url, init) => {
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [{ id: 'new-backup', name: 'vocab-kids-backup.json' }] }) }
    if (init.headers.Authorization === 'Bearer cached-token') return new Promise((_resolve, reject) => { rejectOldDownload = reject })
    return new Promise(resolve => { releaseNewDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2025-01-01T00:00:00.000Z' }) }) })
  } })
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  const connecting = f.sync.connect({ force: true })
  await settle()
  rejectOldDownload(new Error('Old account failed'))
  await settle()
  const oldError = f.sync.syncError.value
  const oldAlerts = [...f.alerts]
  releaseNewDownload()
  await connecting
  assert.equal(oldError, null)
  assert.deepEqual(oldAlerts, [])
  assert.equal(f.sync.syncConflict.value?.remoteTime, '2025-01-01T00:00:00.000Z')
})

test('an authorization response started before disconnect cannot replace the reconnected account', async t => {
  let resolveOldAuth
  const f = setup(t, { expired: true })
  globalThis.google = { accounts: { oauth2: {
    revoke() {},
    initTokenClient: ({ callback }) => ({ requestAccessToken: () => { resolveOldAuth = () => callback({ access_token: 'old-account-token', expires_in: 3600 }) } }),
  } } }
  const oldConnect = f.sync.connect({ force: true, skipSync: true })
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  await f.sync.connect({ force: true, skipSync: true })
  resolveOldAuth()
  await oldConnect
  assert.equal(f.settings.googleAccessToken, 'new-account-token')
  assert.equal(f.settings.googleDriveEnabled, true)
})

test('an autosync queued before disconnect does not run against a reconnected account', async t => {
  let releaseOldDownload
  const f = setup(t, { fetch: async (url, init) => {
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [{ id: 'new-backup', name: 'vocab-kids-backup.json' }] }) }
    if (init.headers.Authorization === 'Bearer cached-token') return new Promise(resolve => { releaseOldDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return { ok: true, json: async () => ({ exportedAt: '2025-01-01T00:00:00.000Z' }) }
  } })
  f.sync.autoSync.value = true
  f.cards.cards.push({ id: 'pending-edit', word: 'edited' })
  await nextTick()
  const queued = f.timers.filter(timer => timer.delay === 5000)
  assert.ok(queued.length > 0)
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  await f.sync.connect({ force: true })
  await f.sync.resolveConflict('cancel')
  releaseOldDownload()
  await settle()
  const before = f.requests.length
  for (const timer of queued) timer.callback()
  await settle()
  assert.equal(f.requests.length, before)
  assert.equal(f.sync.syncError.value, null)
})

test('a new connection can auto-sync while an old connection request remains pending', async t => {
  let releaseOldDownload
  const f = setup(t, { fetch: async (url, init) => {
    if (init.headers.Authorization === 'Bearer cached-token') return new Promise(resolve => { releaseOldDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [] }) }
    if (init.method === 'POST' || init.method === 'PATCH') return { ok: true, json: async () => ({ id: 'new-backup' }) }
    return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
  } })
  f.sync.autoSync.value = true
  f.cards.cards.push({ id: 'old-edit', word: 'old' })
  await nextTick()
  for (const timer of f.timers.filter(timer => timer.delay === 5000)) timer.callback()
  await settle()
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  await f.sync.connect({ force: true })
  const timerCount = f.timers.length
  f.cards.cards.push({ id: 'new-edit', word: 'new' })
  await nextTick()
  const newTimers = f.timers.slice(timerCount).filter(timer => timer.delay === 5000)
  assert.ok(newTimers.length > 0)
  for (const timer of newTimers) timer.callback()
  await settle()
  const newAccountPatches = f.requests.filter(request => request.init.method === 'PATCH' && request.init.headers.Authorization === 'Bearer new-account-token')
  releaseOldDownload()
  await settle()
  assert.ok(newAccountPatches.length > 0)
  const payload = JSON.parse(await newAccountPatches[0].init.body.get('file').text())
  assert.equal(payload.cards.some(card => card.word === 'new'), true)
})

test('a new empty account is not left auto-sync suspended by the old account conflict', async t => {
  const f = setup(t, { fetch: async (url, init) => {
    if (init.headers.Authorization === 'Bearer cached-token') return { ok: true, json: async () => ({ exportedAt: '2025-01-01T00:00:00.000Z' }) }
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [] }) }
    if (init.method === 'POST') return { ok: true, json: async () => ({ id: 'new-backup' }) }
    throw new Error('Unexpected request')
  } })
  await settle()
  assert.equal(f.sync.autoSync.value, false)
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  await f.sync.connect({ force: true })
  assert.equal(f.settings.googleDriveFileId, 'new-backup')
  assert.equal(f.sync.autoSync.value, true)
})

test('a pending startup upload failing offline preserves a concurrent manual error', async t => {
  let rejectUpload
  let downloads = 0
  const f = setup(t, { fetch: async (_url, init) => {
    if (init.method === 'PATCH') return new Promise((_resolve, reject) => { rejectUpload = reject })
    if (++downloads === 1) return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
    return { ok: false }
  } })
  await settle()
  await f.sync.sync({ force: true })
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  f.navigator.onLine = false
  f.emitOffline()
  rejectUpload(new Error('Offline upload failed'))
  await settle()
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  assert.equal(f.alerts.length, 0)
})

test('a disconnected account cannot supply the timestamp used to sync a newly connected account', async t => {
  let releaseOldDownload
  const f = setup(t, { fetch: async (url, init) => {
    if (init.method === 'PATCH') return { ok: true, json: async () => ({ id: 'new-backup' }) }
    if (url.includes('/drive/v3/files?q=')) return { ok: true, json: async () => ({ files: [{ id: 'new-backup', name: 'vocab-kids-backup.json' }] }) }
    if (init.headers.Authorization === 'Bearer cached-token') return new Promise(resolve => { releaseOldDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return { ok: true, json: async () => ({ exportedAt: '2020-01-01T00:00:00.000Z' }) }
  } })
  await f.sync.disconnect()
  authorizeAs('new-account-token')
  await f.sync.connect({ force: true })
  const newConflict = f.sync.syncConflict.value
  const newUploads = f.requests.filter(request => request.init.method === 'PATCH')
  releaseOldDownload()
  await settle()
  assert.equal(newUploads.length, 0)
  assert.equal(newConflict?.remoteTime, '2020-01-01T00:00:00.000Z')
  assert.equal(f.sync.syncConflict.value?.remoteTime, '2020-01-01T00:00:00.000Z')
})

test('same-account token renewal does not invalidate a pending startup sync', async t => {
  let releaseOldDownload, releaseManualDownload
  const f = setup(t, { fetch: async (_url, init) => {
    if (init.method === 'PATCH') return { ok: true, json: async () => ({ id: 'backup-id' }) }
    if (init.headers.Authorization === 'Bearer cached-token') return new Promise(resolve => { releaseOldDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return new Promise(resolve => { releaseManualDownload = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
  } })
  f.settings.updateSettings({ googleTokenExpiresAt: Date.now() - 1 })
  authorizeAs('renewed-same-account-token')
  const manual = f.sync.sync({ force: true })
  await settle()
  assert.equal(typeof releaseManualDownload, 'function')
  releaseOldDownload()
  await settle()
  const uploaded = f.requests.filter(request => request.init.method === 'PATCH')
  releaseManualDownload()
  await manual
  assert.equal(uploaded.length, 1)
  assert.equal(uploaded[0].init.headers.Authorization, 'Bearer renewed-same-account-token')
  assert.match(uploaded[0].url, /backup-id/)
  assert.equal(f.alerts.length, 0)
})

test('a resumed offline startup cannot erase a concurrent manual sync error', async t => {
  let releaseStartup
  let downloads = 0
  const f = setup(t, { fetch: async (_url, init) => {
    if (init.method === 'PATCH') throw new Error('Startup upload failed')
    if (++downloads === 1) return new Promise(resolve => { releaseStartup = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return { ok: false }
  } })
  await f.sync.sync({ force: true })
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  f.navigator.onLine = false
  f.emitOffline()
  f.navigator.onLine = true
  releaseStartup()
  await settle()
  assert.equal(f.alerts.length, 0)
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  assert.equal(f.requests.filter(request => request.init.method === 'PATCH').length, 0)
})

test('a successful startup upload does not erase a concurrent manual sync error', async t => {
  let releaseStartup
  let downloads = 0
  const f = setup(t, { fetch: async (_url, init) => {
    if (init.method === 'PATCH') return { ok: true, json: async () => ({ id: 'backup-id' }) }
    if (++downloads === 1) return new Promise(resolve => { releaseStartup = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return { ok: false }
  } })
  await f.sync.sync({ force: true })
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  releaseStartup()
  await settle()
  assert.equal(f.requests.filter(request => request.init.method === 'PATCH').length, 1)
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
})

test('an online startup upload failure keeps a concurrent manual error while reporting its own failure', async t => {
  let releaseStartup
  let downloads = 0
  const f = setup(t, { fetch: async (_url, init) => {
    if (init.method === 'PATCH') throw new Error('Startup upload failed')
    if (++downloads === 1) return new Promise(resolve => { releaseStartup = () => resolve({ ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }) })
    return { ok: false }
  } })
  await f.sync.sync({ force: true })
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  releaseStartup()
  await settle()
  assert.match(f.sync.syncError.value ?? '', /Failed to download/i)
  assert.equal(f.alerts.length, 1)
  assert.match(f.alerts[0], /Startup upload failed/)
})

test('a queued automatic sync cannot dismiss a manual conflict after startup detects newer data', async t => {
  let releaseStartup
  let downloads = 0
  const remote = { exportedAt: '2025-01-01T00:00:00.000Z' }
  const f = setup(t, { fetch: async () => {
    if (++downloads === 1) return new Promise(resolve => { releaseStartup = () => resolve({ ok: true, json: async () => remote }) })
    return { ok: true, json: async () => remote }
  } })
  f.sync.autoSync.value = true
  f.cards.cards.push({ id: 'new-card', word: 'edited' })
  await nextTick()
  const queued = f.timers.filter(timer => timer.delay === 5000)
  assert.ok(queued.length > 0)
  releaseStartup()
  await settle()
  assert.equal(f.sync.autoSync.value, false)
  await f.sync.sync({ force: true })
  assert.equal(f.sync.syncConflict.value?.remoteTime, '2025-01-01T00:00:00.000Z')
  for (const timer of queued) timer.callback()
  await settle()
  assert.equal(f.sync.syncConflict.value?.remoteTime, '2025-01-01T00:00:00.000Z')
  assert.equal(f.requests.length, 2)
})

test('an automatic sync waiting for startup stops when startup finds newer remote data', async t => {
  let releaseStartup
  const remote = { exportedAt: '2025-01-01T00:00:00.000Z' }
  const f = setup(t, { fetch: async () => new Promise(resolve => {
    releaseStartup = () => resolve({ ok: true, json: async () => remote })
  }) })
  f.sync.autoSync.value = true
  f.cards.cards.push({ id: 'new-card', word: 'edited' })
  await nextTick()
  for (const timer of f.timers.filter(timer => timer.delay === 5000)) timer.callback()
  await settle()
  assert.equal(f.requests.length, 1)
  releaseStartup()
  await settle()
  assert.equal(f.requests.length, 1)
  assert.equal(f.sync.autoSync.value, false)
  assert.match(f.sync.syncError.value ?? '', /Newer data/i)
})

test('an edit during startup backup discovery cannot create duplicate Drive backups', async t => {
  let releaseStartupSearch
  const uploads = []
  let searches = 0
  const f = setup(t, { fileId: null, fetch: async (url, init) => {
    if (init.method === 'POST') return new Promise(resolve => { uploads.push(resolve) })
    if (url.includes('/drive/v3/files?q=')) {
      if (++searches === 1) return new Promise(resolve => { releaseStartupSearch = () => resolve({ ok: true, json: async () => ({ files: [] }) }) })
      return { ok: true, json: async () => ({ files: [] }) }
    }
    return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
  } })
  f.sync.autoSync.value = true
  f.cards.cards.push({ id: 'new-card', word: 'edited' })
  await nextTick()
  const queued = f.timers.filter(timer => timer.delay === 5000)
  assert.ok(queued.length > 0)
  for (const timer of queued) timer.callback()
  await settle()
  releaseStartupSearch()
  await settle()
  const postCount = f.requests.filter(request => request.init.method === 'POST').length
  for (const resolve of uploads) resolve({ ok: true, json: async () => ({ id: 'created-backup' }) })
  await settle()
  assert.equal(postCount, 1)
  assert.equal(f.requests.filter(request => request.init.method === 'POST').length, 1)
  assert.equal(f.settings.googleDriveFileId, 'created-backup')
})

test('an edit during startup upload is synced afterwards rather than dropped or uploaded concurrently', async t => {
  let releaseStartupUpload
  const uploadedCards = []
  const f = setup(t, { fetch: async (_url, init) => {
    if (init.method === 'PATCH') {
      uploadedCards.push(JSON.parse(await init.body.get('file').text()).cards.map(card => card.word))
      if (uploadedCards.length === 1) return new Promise(resolve => { releaseStartupUpload = () => resolve({ ok: true, json: async () => ({ id: 'backup-id' }) }) })
      return { ok: true, json: async () => ({ id: 'backup-id' }) }
    }
    return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
  } })
  await settle()
  assert.deepEqual(uploadedCards, [['hydrated']])
  f.sync.autoSync.value = true
  f.cards.cards.push({ id: 'new-card', word: 'edited' })
  await nextTick()
  for (const timer of f.timers.filter(timer => timer.delay === 5000)) timer.callback()
  await settle()
  const uploadsBeforeCompletion = uploadedCards.length
  releaseStartupUpload()
  await settle()
  assert.equal(uploadsBeforeCompletion, 1)
  assert.deepEqual(uploadedCards, [['hydrated'], ['hydrated', 'edited']])
})
