import { Download, Loader2, RefreshCw, Sparkles, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAppUpdateContext } from '../context/AppUpdateContext'
import { dismissUpdateBanner, isUpdateBannerDismissed } from '../hooks/useAppUpdateCheck'

function formatInstallStatus(phase: string, percent: number | null): string {
  if (phase === 'resolving') return '准备下载…'
  if (phase === 'downloading') {
    return percent != null ? `下载中 ${percent}%` : '下载中…'
  }
  if (phase === 'installing') return '正在安装，即将重启…'
  return '更新中…'
}

interface HeaderVersionControlsProps {
  onOpenSettings?: () => void
}

export function HeaderVersionControls({ onOpenSettings }: HeaderVersionControlsProps) {
  const { checking, result, hasUpdate, isUpdating, installState, runCheck, downloadUpdate, isDesktop } =
    useAppUpdateContext()

  if (isUpdating && result) {
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 sm:gap-3">
        <div className="inline-flex items-center gap-2 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm font-medium text-sky-900 shadow-sm">
          <Loader2 size={16} className="animate-spin" />
          <span>
            自动更新 v{result.latestVersion} · {formatInstallStatus(installState.phase, installState.percent)}
          </span>
        </div>
        <span className="rounded-full bg-sky-50 px-3 py-1 text-sm font-medium text-sky-800 ring-1 ring-sky-200">
          流程版 v{__APP_VERSION__}
        </span>
      </div>
    )
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 sm:gap-3">
      {hasUpdate && result ? (
        <button
          type="button"
          onClick={() => void downloadUpdate()}
          className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 shadow-sm transition hover:bg-amber-100"
          title={`安装新版本 v${result.latestVersion}`}
        >
          <Download size={16} />
          <span className="hidden sm:inline">安装 v{result.latestVersion}</span>
          <span className="sm:hidden">有新版本</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void runCheck()}
          disabled={checking || !isDesktop}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-600 shadow-sm transition hover:bg-slate-50 disabled:opacity-60"
          title="检查软件更新"
        >
          <RefreshCw size={14} className={checking ? 'animate-spin' : ''} />
          {checking ? '检查中' : '检查更新'}
        </button>
      )}

      <button
        type="button"
        onClick={hasUpdate ? () => void downloadUpdate() : onOpenSettings}
        className={`relative rounded-full px-3 py-1 text-sm font-medium ring-1 transition ${
          hasUpdate
            ? 'bg-amber-50 text-amber-800 ring-amber-200 hover:bg-amber-100'
            : 'bg-indigo-50 text-indigo-700 ring-indigo-100 hover:bg-indigo-100'
        }`}
        title={hasUpdate ? `发现新版本 v${result?.latestVersion}` : `当前版本 v${__APP_VERSION__}`}
      >
        {hasUpdate && result ? (
          <>
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 animate-pulse rounded-full bg-amber-500 ring-2 ring-white" />
            新版本 v{result.latestVersion}
          </>
        ) : (
          <>流程版 v{__APP_VERSION__}</>
        )}
      </button>
    </div>
  )
}

interface HeaderUpdateBannerProps {
  onOpenSettings?: () => void
}

export function HeaderUpdateBanner({ onOpenSettings }: HeaderUpdateBannerProps) {
  const { result, hasUpdate, isUpdating, installState, downloadUpdate } = useAppUpdateContext()
  const [bannerVisible, setBannerVisible] = useState(false)

  useEffect(() => {
    if (!hasUpdate || !result?.latestVersion || isUpdating) {
      if (!isUpdating) setBannerVisible(false)
      return
    }
    setBannerVisible(!isUpdateBannerDismissed(result.latestVersion))
  }, [hasUpdate, isUpdating, result?.latestVersion])

  if (isUpdating && result) {
    return (
      <div className="border-t border-sky-200 bg-gradient-to-r from-sky-50 via-blue-50/80 to-sky-50 px-6 py-2.5">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-3 text-sm text-sky-950">
          <Loader2 size={18} className="shrink-0 animate-spin text-sky-600" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              正在自动更新到 v{result.latestVersion}
              <span className="ml-2 font-normal text-sky-800/90">
                {formatInstallStatus(installState.phase, installState.percent)}
              </span>
            </p>
            <p className="mt-0.5 text-sky-900/85">
              无需手动操作；安装完成后将自动打开新版本。若弹出 UAC 权限提示，请点击「是」。
            </p>
          </div>
          {installState.phase === 'downloading' && installState.percent != null ? (
            <div className="h-2 w-40 overflow-hidden rounded-full bg-sky-200">
              <div
                className="h-full rounded-full bg-sky-600 transition-all duration-300"
                style={{ width: `${installState.percent}%` }}
              />
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  if (!bannerVisible || !hasUpdate || !result) return null

  return (
    <div className="border-t border-amber-200 bg-gradient-to-r from-amber-50 via-orange-50/80 to-amber-50 px-6 py-2.5">
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2 text-sm text-amber-950">
          <Sparkles size={18} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="min-w-0">
            <p className="font-medium">
              发现新版本 v{result.latestVersion}
              <span className="ml-2 font-normal text-amber-800/90">（当前 v{result.currentVersion}）</span>
            </p>
            {result.releaseNotes ? (
              <p className="mt-0.5 line-clamp-2 text-amber-900/85">{result.releaseNotes}</p>
            ) : (
              <p className="mt-0.5 text-amber-900/85">将自动下载并安装，无需手动操作。</p>
            )}
            {installState.phase === 'error' && installState.error ? (
              <p className="mt-1 text-red-700">{installState.error}</p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => void downloadUpdate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700"
          >
            <Download size={15} />
            立即安装
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm text-amber-900 hover:bg-amber-50"
          >
            更新详情
          </button>
          <button
            type="button"
            onClick={() => {
              dismissUpdateBanner(result.latestVersion)
              setBannerVisible(false)
            }}
            className="rounded p-1 text-amber-700 hover:bg-amber-100"
            aria-label="关闭提示"
          >
            <X size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}
