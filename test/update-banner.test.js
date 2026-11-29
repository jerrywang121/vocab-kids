import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createSSRApp, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import vue from '@vitejs/plugin-vue'
import { createServer } from 'vite'

let server
let App

before(async () => {
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    define: { __APP_VERSION__: JSON.stringify('1.0.0') },
    plugins: [{
      name: 'test-app-dependencies',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!importer?.endsWith('/src/App.vue')) return null
        if (id === './composables/useAppUpdate') return '\0test-update'
        if (id === './composables/useGoogleSync') return '\0test-sync'
        if (id === './stores/useSettingsStore') return '\0test-settings'
        if (id === './components/AppHeader.vue') return '\0test-header'
      },
      load(id) {
        if (id === '\0test-update') return 'export const useAppUpdate = () => globalThis.__testUpdate'
        if (id === '\0test-sync') return 'export const useGoogleSync = () => ({ connect() {} })'
        if (id === '\0test-settings') return "import { ref } from 'vue'; export const useSettingsStore = () => ({ colorScheme: ref('scheme-blue'), theme: ref('light'), googleDriveEnabled: ref(false) })"
        if (id === '\0test-header') return 'export default { render: () => null }'
      },
    }, vue()],
  })
  ;({ default: App } = await server.ssrLoadModule('/src/App.vue'))
})

after(async () => {
  await server?.close()
})

async function renderBanner(t, version) {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  globalThis.window = { matchMedia: () => ({ matches: false }) }
  globalThis.document = { body: { classList: { add() {}, remove() {}, toggle() {} } } }
  globalThis.__testUpdate = {
    needRefresh: ref(true), dismissed: ref(false), updateVersion: ref(version),
    applyUpdate() {}, dismissUpdate() {},
  }
  t.after(() => {
    globalThis.window = originalWindow
    globalThis.document = originalDocument
    delete globalThis.__testUpdate
  })
  const app = createSSRApp(App)
  app.component('RouterView', { render: () => null })
  return renderToString(app)
}

test('the update banner renders the waiting release version rather than the installed version', async t => {
  const html = await renderBanner(t, '2.1.0')
  assert.match(html, /New version available!/)
  assert.match(html, /v2\.1\.0/)
  assert.doesNotMatch(html, /v1\.0\.0/)
})

test('the update banner omits the version when it is unavailable', async t => {
  const html = await renderBanner(t, '')
  assert.match(html, /New version available!/)
  assert.doesNotMatch(html, /update-version/)
})
