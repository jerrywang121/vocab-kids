/**
 * Composable for PWA update detection.
 *
 * Uses vite-plugin-pwa's `useRegisterSW` to detect when a new service worker
 * is waiting to activate.  Exposes:
 *   - `needRefresh`   – reactive boolean; true when an update is ready to install
 *   - `dismissed`     – reactive boolean; true when the user clicked "Later"
 *   - `updateVersion` – version reported by the waiting worker, or empty if unknown
 *   - `applyUpdate()` – activates the waiting SW and reloads the page
 *   - `dismissUpdate()` – hides the banner for this session
 *
 * Periodic checks: once per hour while the tab is open.
 * Visibility checks: re-triggers an update check whenever the tab becomes visible
 * again (e.g. returning from background), so long-lived tabs don't stay stale.
 */

import { ref, onMounted, onUnmounted } from 'vue'
import { useRegisterSW } from 'virtual:pwa-register/vue'

export function useAppUpdate() {
  const dismissed = ref(false)
  const updateVersion = ref('')
  let swRegistration = null
  let versionRequest = 0

  // Query the waiting worker itself, not the version embedded in the current page.
  async function readUpdateVersion() {
    const request = ++versionRequest
    const worker = swRegistration?.waiting
    updateVersion.value = ''
    if (!worker || typeof MessageChannel === 'undefined') return

    const version = await new Promise(resolve => {
      const channel = new MessageChannel()
      const finish = value => {
        clearTimeout(timeout)
        channel.port1.close()
        channel.port2.close()
        resolve(typeof value === 'string' ? value.trim() : '')
      }
      const timeout = setTimeout(() => finish(''), 1000)
      channel.port1.onmessage = event => finish(event.data)
      channel.port1.onmessageerror = () => finish('')
      try {
        worker.postMessage({ type: 'GET_VERSION' }, [channel.port2])
      } catch {
        finish('')
      }
    })
    if (request === versionRequest && swRegistration?.waiting === worker) {
      updateVersion.value = version
    }
  }

  const { needRefresh, updateServiceWorker, registrationError, offlineReady } = useRegisterSW({
    onRegistered(registration) {
      if (!registration) return
      swRegistration = registration
      if (needRefresh.value) readUpdateVersion()

      // Check for updates every 60 minutes while the tab is running.
      const intervalId = setInterval(() => {
        registration.update().catch(() => {})
      }, 60 * 60 * 1000)

      // Clean up on page unload.
      window.addEventListener('beforeunload', () => clearInterval(intervalId), { once: true })
    },
    onNeedRefresh() {
      readUpdateVersion()
    },
    onRegisterError(error) {
      console.warn('[useAppUpdate] SW registration error:', error)
    },
  })

  // Re-check for updates when the tab regains visibility (e.g. returning from background).
  // Also re-show the banner if a new update arrived while the user had dismissed it.
  function onVisibilityChange() {
    if (document.visibilityState !== 'visible') return
    if (needRefresh.value) {
      // Update was waiting while we were hidden — re-show banner if user had dismissed.
      dismissed.value = false
    } else if (swRegistration) {
      // Actively poll the server for a new SW when the tab comes back into focus.
      swRegistration.update().catch(() => {})
    }
  }

  onMounted(() => document.addEventListener('visibilitychange', onVisibilityChange))
  onUnmounted(() => document.removeEventListener('visibilitychange', onVisibilityChange))

  async function applyUpdate() {
    await updateServiceWorker(true)
  }

  function dismissUpdate() {
    dismissed.value = true
  }

  return { needRefresh, dismissed, updateVersion, offlineReady, registrationError, applyUpdate, dismissUpdate }
}
