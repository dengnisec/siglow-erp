import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppUpdateCheckResult } from '../lib/appUpdate'

const DISMISS_KEY_PREFIX = 'pi-flow-update-banner-dismissed:'

export type AppUpdateInstallPhase = 'idle' | 'resolving' | 'downloading' | 'installing' | 'error'

export interface AppUpdateInstallState {
  phase: AppUpdateInstallPhase
  percent: number | null
  error?: string
}

export function isUpdateBannerDismissed(latestVersion: string): boolean {
  try {
    return sessionStorage.getItem(`${DISMISS_KEY_PREFIX}${latestVersion}`) === '1'
  } catch {
    return false
  }
}

export function dismissUpdateBanner(latestVersion: string): void {
  try {
    sessionStorage.setItem(`${DISMISS_KEY_PREFIX}${latestVersion}`, '1')
  } catch {
    /* ignore */
  }
}

interface UseAppUpdateCheckOptions {
  checkOnMount?: boolean
  autoInstallOnUpdate?: boolean
}

export function useAppUpdateCheck(options: UseAppUpdateCheckOptions = {}) {
  const { checkOnMount = false, autoInstallOnUpdate = true } = options
  const isDesktop = Boolean(window.desktop?.isDesktop)
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<AppUpdateCheckResult | null>(null)
  const [installState, setInstallState] = useState<AppUpdateInstallState>({
    phase: 'idle',
    percent: null,
  })
  const autoInstallStarted = useRef(false)

  useEffect(() => {
    if (!window.desktop?.onUpdateInstallProgress) return
    return window.desktop.onUpdateInstallProgress((progress) => {
      if (progress.phase === 'error') {
        setInstallState({
          phase: 'error',
          percent: null,
          error: progress.error ?? '自动更新失败',
        })
        autoInstallStarted.current = false
        return
      }
      setInstallState({
        phase: progress.phase,
        percent: progress.percent ?? null,
      })
    })
  }, [])

  const autoInstallUpdate = useCallback(async (checkResult: AppUpdateCheckResult) => {
    if (
      autoInstallStarted.current ||
      !checkResult.hasUpdate ||
      !checkResult.downloadUrl ||
      !window.desktop?.downloadAndInstallUpdate
    ) {
      return false
    }

    autoInstallStarted.current = true
    setInstallState({ phase: 'resolving', percent: 0 })

    try {
      await window.desktop.downloadAndInstallUpdate({
        latestVersion: checkResult.latestVersion,
      })
      return true
    } catch (error) {
      autoInstallStarted.current = false
      const message = error instanceof Error ? error.message : '自动更新失败'
      setInstallState({
        phase: 'error',
        percent: null,
        error: message,
      })
      return false
    }
  }, [])

  const runCheck = useCallback(async () => {
    if (!window.desktop?.checkAppUpdate) {
      setResult({
        currentVersion: __APP_VERSION__,
        latestVersion: __APP_VERSION__,
        hasUpdate: false,
        checkedAt: new Date().toISOString(),
        error: '请在桌面版中使用软件更新功能（浏览器模式不支持）',
      })
      return null
    }

    setChecking(true)
    try {
      const next = await window.desktop.checkAppUpdate()
      setResult(next)
      if (next.hasUpdate && next.downloadUrl && autoInstallOnUpdate) {
        void autoInstallUpdate(next)
      }
      return next
    } catch (error) {
      const failed: AppUpdateCheckResult = {
        currentVersion: __APP_VERSION__,
        latestVersion: __APP_VERSION__,
        hasUpdate: false,
        checkedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : '检查更新失败',
      }
      setResult(failed)
      return failed
    } finally {
      setChecking(false)
    }
  }, [autoInstallOnUpdate, autoInstallUpdate])

  const downloadUpdate = useCallback(async () => {
    if (!result?.downloadUrl) return false
    if (window.desktop?.downloadAndInstallUpdate) {
      return autoInstallUpdate(result)
    }
    if (!window.desktop?.openDownloadUrl) return false
    try {
      await window.desktop.openDownloadUrl()
      return true
    } catch (error) {
      window.alert(error instanceof Error ? error.message : '无法打开下载链接')
      return false
    }
  }, [autoInstallUpdate, result])

  useEffect(() => {
    if (checkOnMount && isDesktop) {
      void runCheck()
    }
  }, [checkOnMount, isDesktop, runCheck])

  const isUpdating =
    installState.phase === 'resolving' ||
    installState.phase === 'downloading' ||
    installState.phase === 'installing'

  return {
    isDesktop,
    checking,
    result,
    hasUpdate: Boolean(result?.hasUpdate),
    installState,
    isUpdating,
    runCheck,
    downloadUpdate,
    autoInstallUpdate,
    configured: isDesktop,
  }
}
