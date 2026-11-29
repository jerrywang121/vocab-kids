import { ref, watch, customRef } from 'vue'
import { useDecksStore } from '../stores/useDecksStore'
import { useCardsStore } from '../stores/useCardsStore'
import { useProgressStore } from '../stores/useProgressStore'
import { useSettingsStore } from '../stores/useSettingsStore'
import * as drive from '../api/googleDrive'

// Shared state across all instances of the composable
const isSyncing = ref(false)
const syncError = ref(null)
const syncConflict = ref(null) // { remoteData, remoteTime, localTime }
const activeSyncs = new Set()
let autoSyncQueued = false

const autoSync = ref(true)

export function useGoogleSync() {
  const decksStore = useDecksStore()
  const cardsStore = useCardsStore()
  const progressStore = useProgressStore()
  const settings = useSettingsStore()

  // Recheck the expiry on every read; Date.now() is not reactive.
  const accessToken = customRef((track) => ({
    get() {
      track()
      if (settings.googleAccessToken && settings.googleTokenExpiresAt && Date.now() < settings.googleTokenExpiresAt) {
        return settings.googleAccessToken
      }
      return null
    },
    set() {
      // Handled by updateSettings inside connect
    }
  }))

  const expiredTokenMessage = 'Google Drive authorization has expired. Sync paused; select Sync Now to reconnect.'

  /**
   * Initialize sync: Connect and do initial download/merge
   */
  async function connect(options = {}) {
    if (!navigator.onLine) {
      syncError.value = 'You are offline. Please check your internet connection.'
      return
    }

    if (typeof google === 'undefined') {
      syncError.value = 'Google services are not available. This might be due to an ad-blocker or being offline.'
      return
    }

    isSyncing.value = true
    syncError.value = null
    try {
      // If we're already connected and have a valid token, just return it
      if (accessToken.value) {
        return accessToken.value
      }
      // Background sync cannot renew a token without a user gesture.
      if (!options.force) {
        if (settings.googleDriveEnabled) syncError.value = expiredTokenMessage
        return
      }

      // Default to forcing consent if not explicitly suppressed
      const requestOptions = {
        prompt: options.prompt !== undefined ? options.prompt : 'consent'
      }

      const { token, expiresIn } = await drive.requestAccessToken(requestOptions)
      const expiresAt = Date.now() + (expiresIn * 1000)
      
      settings.updateSettings({ 
        googleAccessToken: token, 
        googleTokenExpiresAt: expiresAt,
        googleDriveEnabled: true 
      })
      
      // Find or create backup file
      if (!options.skipSync) {
        await sync(options)
      }

      return token
    } catch (err) {
      syncError.value = err.message
      console.error('Google Sync Error:', err)
      throw err
    } finally {
      isSyncing.value = false
    }
  }

  /**
   * Main sync entry point: Check for conflicts then merge/upload
   * Returns this attempt's error message, if any, in addition to the shared error state.
   */
  function sync(options = {}) {
    const attempt = syncOnce(options)
    activeSyncs.add(attempt)
    attempt.then(() => activeSyncs.delete(attempt), () => activeSyncs.delete(attempt))
    return attempt
  }

  async function syncOnce(options = {}) {
    if (!settings.googleDriveEnabled) return
    if (!navigator.onLine) return
    const canContinue = () => !options.shouldContinue || options.shouldContinue()
    
    let token = accessToken.value
    if (!token) {
      if (!options.force) {
        reportSyncError(expiredTokenMessage, options)
        return expiredTokenMessage
      }
      try {
        token = await connect({ prompt: '', force: true, skipSync: true })
      } catch (err) {
        // connect() reports authentication errors.
        return
      }
    }
    
    if (!token) return

    isSyncing.value = true
    syncError.value = null
    syncConflict.value = null

    try {
      let fileId = settings.googleDriveFileId
      if (!fileId) {
        let file = await drive.findBackupFile(token)
        if (!canContinue()) return
        if (file) {
          fileId = file.id
          settings.updateSettings({ googleDriveFileId: fileId })
        } else {
          // No backup on drive, just upload local
          if (!await upload(options, false)) {
            return navigator.onLine && settings.googleDriveEnabled ? expiredTokenMessage : undefined
          }
          if (!canContinue()) return
          file = await drive.findBackupFile(token)
          if (!canContinue()) return
          if (file) settings.updateSettings({ googleDriveFileId: file.id })
          return
        }
      }

      const remoteData = await drive.fetchDriveData(token, fileId)
      if (!canContinue()) return
      const remoteTime = remoteData.exportedAt ? new Date(remoteData.exportedAt) : new Date(0)
      const localTime  = settings.lastSyncAt ? new Date(settings.lastSyncAt) : new Date(0)

      // Add a small buffer (1s) to avoid micro-second precision issues
      if (remoteTime.getTime() > localTime.getTime() + 1000) {
        // Conflict detected
        if (!options.force){
          // not force sync, e.g. auto sync, just show error message
          const error = "Newer data was found on Google Drive:" + new Date(remoteTime).toLocaleString() + ". Auto-Sync suspended!"
          reportSyncError(error, options)
          autoSync.value = false
          return error
        }
        syncConflict.value = {
          remoteData,
          remoteTime: remoteData.exportedAt,
          localTime: settings.lastSyncAt
        }
      } else {
        // Local is newer or equal, just upload
        const uploaded = await upload(options, false)
        if (!canContinue()) return
        autoSync.value = true
        if (!uploaded) {
          return navigator.onLine && settings.googleDriveEnabled ? expiredTokenMessage : undefined
        }
      }
    } catch (err) {
      reportSyncError(err.message, options)
      console.error('Sync error:', err)
      return err.message || 'Google Drive sync failed.'
    } finally {
      isSyncing.value = false
    }
  }

  /**
   * Handle user choice for sync conflict
   */
  async function resolveConflict(action) {
    if (!syncConflict.value) return
    
    const { remoteData } = syncConflict.value
    syncConflict.value = null // Clear conflict state immediately
    isSyncing.value = true

    try {
      if (action === 'merge') {
        // 1. Merge remote into local
        if (remoteData.decks) {
          for (const deck of remoteData.decks) {
            const exists = decksStore.decks.find(d => d.id === deck.id)
            if (!exists) decksStore.addDeck(deck)
            else decksStore.updateDeck(deck.id, deck)
          }
        }
        if (remoteData.cards) {
          for (const card of remoteData.cards) {
            const exists = cardsStore.cards.find(c => c.id === card.id)
            if (!exists) cardsStore.addCard(card)
            else cardsStore.updateCard(card.id, card)
          }
        }
        if (remoteData.progress) {
          mergeProgress(remoteData.progress)
        }
        // 2. Upload merged state
        await upload()
        autoSync.value = true
      } else if (action === 'overwrite') {
        // Just upload current local state
        await upload()
        autoSync.value = true
      }
      // 'cancel' action just exits as conflict was already cleared
    } catch (err) {
      syncError.value = err.message
    } finally {
      isSyncing.value = false
    }
  }

  function mergeProgress(incoming) {
    for (const p of incoming) {
      const existing = progressStore.progress.find(e => e.cardId === p.cardId)
      if (!existing) {
        progressStore.progress.push(p)
      } else {
        const incomingDate = p.lastCorrectAt ? new Date(p.lastCorrectAt) : null
        const existingDate = existing.lastCorrectAt ? new Date(existing.lastCorrectAt) : null
        if (!existingDate || (incomingDate && incomingDate > existingDate)) {
          Object.assign(existing, p)
        }
      }
    }
  }

  function reportSyncError(message, options = {}) {
    if (!options.shouldReportError || options.shouldReportError()) syncError.value = message
  }

  /**
   * Upload current local state to Drive
   */
  async function upload(options = {}, clearError = true) {
    if (!settings.googleDriveEnabled) return false
    if (!navigator.onLine) return false
    
    let token = accessToken.value
    if (!token) {
      reportSyncError(expiredTokenMessage, options)
      return false
    }

    isSyncing.value = true
    // sync() already cleared its own error at the start; don't erase a newer one.
    if (clearError) syncError.value = null
    try {
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        decks: decksStore.decks,
        cards: cardsStore.cards,
        progress: progressStore.progress,
      }
      
      const result = await drive.uploadDriveData(
        token, 
        settings.googleDriveFileId, 
        payload
      )
      
      if (result.id && !settings.googleDriveFileId) {
        settings.updateSettings({ googleDriveFileId: result.id })
      }
      
      settings.updateSettings({ lastSyncAt: payload.exportedAt })
      return true
    } catch (err) {
      reportSyncError(err.message, options)
      console.error('Upload error:', err)
      throw err 
    } finally {
      isSyncing.value = false
    }
  }

  /**
   * Disconnect Google Drive
   */
  async function disconnect() {
    const token = settings.googleAccessToken
    if (token) {
      try {
        await drive.revokeToken(token)
      } catch (err) {
        console.warn('Failed to revoke token:', err)
      }
    }
    syncError.value = null
    syncConflict.value = null
    settings.updateSettings({ 
      googleDriveEnabled: false, 
      googleDriveFileId: null,
      googleUserEmail: null,
      googleAccessToken: null,
      googleTokenExpiresAt: null
    })
  }

  // ── Auto-Sync Watchers ─────────────────────────────────────────────────────
  let uploadTimeout = null

  async function runScheduledSync() {
    if (autoSyncQueued) return
    autoSyncQueued = true
    try {
      // Wait for earlier attempts before searching for or creating a backup.
      while (activeSyncs.size) await Promise.allSettled([...activeSyncs])
    } finally {
      autoSyncQueued = false
    }
    if (!settings.googleDriveEnabled || syncConflict.value || !autoSync.value) return
    await sync()
  }

  function scheduleUpload() {
    if (!settings.googleDriveEnabled || syncConflict.value || !autoSync.value) return

    if (!accessToken.value) {
      if (uploadTimeout) clearTimeout(uploadTimeout)
      uploadTimeout = null
      syncError.value = expiredTokenMessage
      return
    }

    if (uploadTimeout) clearTimeout(uploadTimeout)
    uploadTimeout = setTimeout(() => {
      if (!settings.googleDriveEnabled || syncConflict.value || !autoSync.value) return
      runScheduledSync().catch(() => {})
    }, 5000) // Debounce 5 seconds for auto-sync
  }

  // Watch for data changes across stores
  watch(() => [decksStore.decks, cardsStore.cards, progressStore.progress], () => {
    scheduleUpload()
  }, { deep: true })

  return {
    accessToken,
    isSyncing,
    syncError,
    syncConflict,
    autoSync,
    connect,
    sync,
    disconnect,
    resolveConflict
  }
}
