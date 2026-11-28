import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import { createServer } from 'vite'

let server
let useGoogleSync
let useSettingsStore
let useCardsStore

before(async () => {
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  })
  ;({ useGoogleSync } = await server.ssrLoadModule('/src/composables/useGoogleSync.js'))
  ;({ useSettingsStore } = await server.ssrLoadModule('/src/stores/useSettingsStore.js'))
  ;({ useCardsStore } = await server.ssrLoadModule('/src/stores/useCardsStore.js'))
})

after(async () => {
  await server?.close()
})

function setup(t, expiresAt, { advanceAfterDownload, advanceAfterSearch, fileId = 'backup-id' } = {}) {
  let now = 1_000
  t.mock.method(Date, 'now', () => now)
  const scheduled = []
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay !== 5000) return realSetTimeout(callback, delay, ...args)
    scheduled.push(callback)
    return { syncTimer: true }
  })
  t.mock.method(globalThis, 'clearTimeout', timer => {
    if (!timer?.syncTimer) realClearTimeout(timer)
  })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    if (options.headers.Authorization === 'Bearer old-token' && now >= expiresAt) {
      return { ok: false, statusText: 'Unauthorized', json: async () => ({ error: { message: 'Expired token' } }) }
    }
    if (url.includes('/drive/v3/files?q=')) {
      if (advanceAfterSearch !== undefined) now = advanceAfterSearch
      return { ok: true, json: async () => ({ files: [] }) }
    }
    if (options.method === 'PATCH') return { ok: true, json: async () => ({ id: 'backup-id' }) }
    if (advanceAfterDownload !== undefined) now = advanceAfterDownload
    return { ok: true, json: async () => ({ exportedAt: '2024-01-01T00:00:00.000Z' }) }
  })

  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const originalGoogle = Object.getOwnPropertyDescriptor(globalThis, 'google')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } })
  t.after(() => {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
    if (originalGoogle) Object.defineProperty(globalThis, 'google', originalGoogle)
    else delete globalThis.google
  })

  setActivePinia(createPinia())
  const settings = useSettingsStore()
  settings.updateSettings({
    googleDriveEnabled: true,
    googleAccessToken: 'old-token',
    googleTokenExpiresAt: expiresAt,
    googleDriveFileId: fileId,
    lastSyncAt: '2024-01-01T00:00:00.000Z',
  })
  const cards = useCardsStore()
  const scope = effectScope()
  const sync = scope.run(() => useGoogleSync())
  sync.syncError.value = null
  sync.syncConflict.value = null
  sync.autoSync.value = true
  t.after(() => scope.stop())

  return { settings, cards, sync, scheduled, requests, setNow: value => { now = value } }
}

test('a change after reloading with an expired token shows a reconnect message', async t => {
  const { cards, sync, scheduled } = setup(t, 500)

  cards.cards.push({ id: 'card-1', word: 'hello' })
  await nextTick()

  assert.match(sync.syncError.value ?? '', /expired.*Sync Now/i)
  assert.equal(scheduled.length, 0)
})

test('startup connection reports an expired token without requesting authentication', async t => {
  const { sync } = setup(t, 500)
  globalThis.google = {}

  await sync.connect()

  assert.match(sync.syncError.value ?? '', /expired.*Sync Now/i)
})

test('a token that expires while the app is open does not silently schedule a sync', async t => {
  const { cards, sync, scheduled, setNow } = setup(t, 2_000)
  assert.equal(sync.accessToken.value, 'old-token')
  setNow(3_000)
  assert.equal(sync.accessToken.value, null)

  cards.cards.push({ id: 'card-1', word: 'hello' })
  await nextTick()

  assert.match(sync.syncError.value ?? '', /expired.*Sync Now/i)
  assert.equal(scheduled.length, 0)
})

test('a change with a valid token still uploads automatically after the debounce', async t => {
  const { settings, cards, sync, scheduled, requests } = setup(t, 2_000)
  cards.cards.push({ id: 'card-1', word: 'hello' })
  await nextTick()
  assert.equal(scheduled.length, 1)

  scheduled[0]()
  await new Promise(resolve => setImmediate(resolve))

  assert.notEqual(settings.lastSyncAt, '2024-01-01T00:00:00.000Z')
  assert.equal(sync.syncError.value, null)
  assert.equal(requests[1].options.headers.Authorization, 'Bearer old-token')
})

test('a token that expires during the debounce shows a reconnect message', async t => {
  const { cards, sync, scheduled, requests, setNow } = setup(t, 2_000)
  cards.cards.push({ id: 'card-1', word: 'hello' })
  await nextTick()
  assert.equal(scheduled.length, 1)

  setNow(3_000)
  scheduled[0]()
  await new Promise(resolve => setImmediate(resolve))

  assert.match(sync.syncError.value ?? '', /expired.*Sync Now/i)
  assert.equal(requests.length, 0)
})

test('a token that expires after the download does not silently skip the upload', async t => {
  const { settings, sync, requests } = setup(t, 2_000, { advanceAfterDownload: 3_000 })

  await sync.sync()

  assert.match(sync.syncError.value ?? '', /expired.*Sync Now/i)
  assert.equal(settings.lastSyncAt, '2024-01-01T00:00:00.000Z')
  assert.equal(requests.length, 1)
})

test('a token that expires while searching for a backup preserves the reconnect message', async t => {
  const { sync, requests } = setup(t, 2_000, { fileId: null, advanceAfterSearch: 3_000 })

  await sync.sync()

  assert.match(sync.syncError.value ?? '', /expired.*Sync Now/i)
  assert.equal(requests.length, 1)
})

test('Sync Now renews an expired token and uploads the local data', async t => {
  const { settings, cards, sync, requests } = setup(t, 500)
  cards.cards.push({ id: 'card-1', word: 'hello' })
  await nextTick()
  assert.match(sync.syncError.value ?? '', /expired.*Sync Now/i)

  globalThis.google = {
    accounts: { oauth2: { initTokenClient: ({ callback }) => ({
      requestAccessToken: () => callback({ access_token: 'new-token', expires_in: 3600 }),
    }) } },
  }
  await sync.sync({ force: true })

  assert.equal(settings.googleAccessToken, 'new-token')
  assert.notEqual(settings.lastSyncAt, '2024-01-01T00:00:00.000Z')
  assert.equal(sync.syncError.value, null)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].options.headers.Authorization, 'Bearer new-token')
  const uploaded = JSON.parse(await requests[1].options.body.get('file').text())
  assert.equal(uploaded.cards[0].word, 'hello')
})
