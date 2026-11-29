<script setup>
import { ref, watch, computed, onMounted, onUnmounted } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from './stores/useSettingsStore'
import { useGoogleSync } from './composables/useGoogleSync'
import { useAppUpdate } from './composables/useAppUpdate'
import AppHeader from './components/AppHeader.vue'
import UpdateBanner from './components/UpdateBanner.vue'

const settings = useSettingsStore()
const { colorScheme, theme, googleDriveEnabled } = storeToRefs(settings)
const { sync, syncError } = useGoogleSync()
const schemes = ['scheme-pink', 'scheme-blue', 'scheme-green', 'scheme-purple', 'scheme-orange']

// Track OS dark-mode preference so 'auto' reacts to changes
const osDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
const mq = window.matchMedia('(prefers-color-scheme: dark)')
const onMqChange = (e) => { osDark.value = e.matches }
onMounted(async () => {
  mq.addEventListener('change', onMqChange)

  if (!googleDriveEnabled.value || !navigator.onLine) return

  // Keep this notification tied to the startup attempt, not the shared error ref.
  let wentOffline = false
  const onOffline = () => { wentOffline = true }
  const isStartupOnline = () => !wentOffline && navigator.onLine
  window.addEventListener('offline', onOffline)
  try {
    const error = await sync({
      shouldContinue: isStartupOnline,
      shouldReportError: () => isStartupOnline() && !syncError.value,
    })
    if (error && !wentOffline && navigator.onLine && googleDriveEnabled.value) {
      window.alert(`${error}\n\nGo to Settings → Backup & Sync → Sync Now.`)
    }
  } finally {
    window.removeEventListener('offline', onOffline)
  }
})
onUnmounted(() => mq.removeEventListener('change', onMqChange))

const isDark = computed(() =>
  theme.value === 'dark' || (theme.value === 'auto' && osDark.value)
)

// Apply colour scheme class to body
watch(colorScheme, (val) => {
  document.body.classList.remove(...schemes)
  document.body.classList.add(val)
}, { immediate: true })

// Apply / remove .dark class on body
watch(isDark, (val) => {
  document.body.classList.toggle('dark', val)
}, { immediate: true })

// PWA update notification
const { needRefresh, dismissed, updateVersion, applyUpdate, dismissUpdate } = useAppUpdate()
</script>

<template>
  <AppHeader />
  <UpdateBanner
    v-if="needRefresh && !dismissed"
    :version="updateVersion"
    @update="applyUpdate"
    @dismiss="dismissUpdate"
  />
  <RouterView />
</template>
