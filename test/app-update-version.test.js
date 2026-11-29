import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createRenderer, nextTick, ref } from 'vue'
import { createServer } from 'vite'

let server
let useAppUpdate

before(async () => {
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: 'test-pwa-registration',
      resolveId(id) { return id === 'virtual:pwa-register/vue' ? '\0test-pwa-register' : null },
      load(id) { return id === '\0test-pwa-register' ? 'export const useRegisterSW = options => globalThis.__testRegisterSW(options)' : null },
    }],
  })
  ;({ useAppUpdate } = await server.ssrLoadModule('/src/composables/useAppUpdate.js'))
})

after(async () => {
  await server?.close()
})

function setup(t) {
  let callbacks
  let reloadRequested
  const needRefresh = ref(false)
  globalThis.__testRegisterSW = options => {
    callbacks = options
    return { needRefresh, offlineReady: ref(false), updateServiceWorker: async reload => { reloadRequested = reload } }
  }
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  globalThis.window = new EventTarget()
  globalThis.document = new EventTarget()
  const renderer = createRenderer({
    createComment: () => ({}),
    insert: () => {},
    remove: () => {},
  })
  let update
  const app = renderer.createApp({ setup() { update = useAppUpdate(); return () => null } })
  app.mount({})
  t.after(() => {
    app.unmount()
    window.dispatchEvent(new Event('beforeunload'))
    globalThis.window = originalWindow
    globalThis.document = originalDocument
    delete globalThis.__testRegisterSW
  })
  return {
    update,
    register: registration => callbacks.onRegistered(registration),
    notify: () => { needRefresh.value = true; callbacks.onNeedRefresh?.() },
    reloadRequested: () => reloadRequested,
  }
}

const flushMessages = () => new Promise(resolve => setTimeout(resolve, 20))

test('update notification shows the waiting worker version, not the installed version', async t => {
  const { update, register, notify } = setup(t)
  const waiting = { postMessage: (message, [port]) => {
    if (message.type === 'GET_VERSION') port.postMessage('2.1.0')
  } }
  register({ waiting, update: async () => {} })
  notify()
  await flushMessages()
  await nextTick()
  assert.equal(update.updateVersion?.value, '2.1.0')
})

test('a waiting update reported before registration still gets its version', async t => {
  const { update, register, notify } = setup(t)
  notify()
  register({ waiting: { postMessage: (message, [port]) => port.postMessage('3.0.0') }, update: async () => {} })
  await flushMessages()
  assert.equal(update.updateVersion?.value, '3.0.0')
})

test('an unavailable waiting worker leaves the version blank', async t => {
  const { update, register, notify } = setup(t)
  register({ waiting: null, update: async () => {} })
  notify()
  await nextTick()
  assert.equal(update.updateVersion?.value, '')
})

test('an unresponsive waiting worker clears the old update version', async t => {
  const { update, register, notify } = setup(t)
  const registration = {
    waiting: { postMessage: (message, [port]) => port.postMessage('2.1.0') },
    update: async () => {},
  }
  register(registration)
  notify()
  await flushMessages()
  assert.equal(update.updateVersion?.value, '2.1.0')

  registration.waiting = { postMessage: () => {} }
  notify()
  assert.equal(update.updateVersion?.value, '')
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal(update.updateVersion?.value, '')
})

test('a late response from a replaced worker cannot overwrite the new version', async t => {
  const { update, register, notify } = setup(t)
  let oldPort
  const registration = {
    waiting: { postMessage: (message, [port]) => { oldPort = port } },
    update: async () => {},
  }
  register(registration)
  notify()
  registration.waiting = { postMessage: (message, [port]) => port.postMessage('3.0.0') }
  notify()
  await flushMessages()
  oldPort.postMessage('2.0.0')
  await flushMessages()
  assert.equal(update.updateVersion?.value, '3.0.0')
})

test('invalid worker responses do not appear as version labels', async t => {
  const { update, register, notify } = setup(t)
  register({ waiting: { postMessage: (message, [port]) => port.postMessage({ version: '2.0.0' }) }, update: async () => {} })
  notify()
  await flushMessages()
  assert.equal(update.updateVersion?.value, '')
})

test('update and dismiss actions retain their existing behavior', async t => {
  const { update, reloadRequested } = setup(t)
  update.dismissUpdate()
  assert.equal(update.dismissed.value, true)
  await update.applyUpdate()
  assert.equal(reloadRequested(), true)
})
