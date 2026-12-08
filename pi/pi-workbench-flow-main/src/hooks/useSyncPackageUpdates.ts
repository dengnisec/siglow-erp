import { useCallback, useEffect, useState } from 'react'
import { NUTSTORE_SYNC_ENABLED } from '../config/features'

export function useSyncPackageUpdates() {
  const [pendingCount, setPendingCount] = useState(0)
  const [syncFolderPath, setSyncFolderPath] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  const checkForUpdates = useCallback(async () => {
    if (!NUTSTORE_SYNC_ENABLED) {
      setPendingCount(0)
      setSyncFolderPath(null)
      return 0
    }
    const sync = window.desktop?.sync
    if (!sync?.scanPackages) {
      setPendingCount(0)
      setSyncFolderPath(null)
      return 0
    }

    setChecking(true)
    try {
      const settings = await sync.getSettings()
      const folderPath = settings.folderPath?.trim() || null
      setSyncFolderPath(folderPath)
      if (!folderPath) {
        setPendingCount(0)
        return 0
      }
      const scan = await sync.scanPackages()
      setPendingCount(scan.pendingCount)
      return scan.pendingCount
    } catch {
      setPendingCount(0)
      return 0
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    if (!NUTSTORE_SYNC_ENABLED) return
    void checkForUpdates()
    const sync = window.desktop?.sync
    if (!sync?.onUpdateAvailable) return

    const unsubscribe = sync.onUpdateAvailable((update) => {
      if (typeof update.pendingCount === 'number') {
        setPendingCount(update.pendingCount)
        return
      }
      void checkForUpdates()
    })

    const timer = window.setInterval(() => {
      void checkForUpdates()
    }, 30_000)

    return () => {
      unsubscribe()
      window.clearInterval(timer)
    }
  }, [checkForUpdates])

  return { pendingCount, syncFolderPath, checking, checkForUpdates }
}
