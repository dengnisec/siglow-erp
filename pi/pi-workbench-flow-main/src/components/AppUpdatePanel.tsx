import { Download, RefreshCw } from 'lucide-react'
import { useOptionalAppUpdateContext } from '../context/AppUpdateContext'
import { useAppUpdateCheck } from '../hooks/useAppUpdateCheck'
import { Btn } from './DataCard'

function formatCheckedAt(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

export function AppUpdatePanel() {
  const shared = useOptionalAppUpdateContext()
  const local = useAppUpdateCheck({ checkOnMount: !shared })
  const { checking, result, hasUpdate, isUpdating, installState, runCheck, downloadUpdate, isDesktop, configured } =
    shared ?? local

  const latestLabel = result?.latestVersion ?? (configured ? '—' : '未配置')
  const statusTone = hasUpdate
    ? 'border-amber-200 bg-amber-50/80 text-amber-950'
    : result?.error || result?.notConfigured
      ? 'border-red-200 bg-red-50/70 text-red-950'
      : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'

  return (
    <div className="space-y-4">
      <div className={`rounded-lg border px-4 py-3 text-sm leading-relaxed ${statusTone}`}>
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <span className="text-slate-600">当前版本</span>
            <div className="text-lg font-semibold tabular-nums">{__APP_VERSION__}</div>
          </div>
          <div>
            <span className="text-slate-600">最新版本</span>
            <div className="text-lg font-semibold tabular-nums">{latestLabel}</div>
          </div>
        </div>
        {result?.publishedAt && (
          <p className="mt-2 text-xs opacity-80">发布日期：{result.publishedAt}</p>
        )}
        {result?.checkedAt && (
          <p className="mt-1 text-xs opacity-70">上次检查：{formatCheckedAt(result.checkedAt)}</p>
        )}
      </div>

      {hasUpdate && result && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <p className="font-medium">发现新版本 {result.latestVersion}</p>
          {isUpdating ? (
            <p className="mt-2 text-amber-900/90">
              正在自动下载并安装…
              {installState.percent != null ? `（${installState.percent}%）` : ''}
              完成后应用会自动重启。
            </p>
          ) : result.releaseNotes ? (
            <p className="mt-2 whitespace-pre-wrap text-amber-900/90">{result.releaseNotes}</p>
          ) : (
            <p className="mt-2 text-amber-900/90">启动后已自动开始下载安装；也可点击下方按钮手动重试。</p>
          )}
          {installState.phase === 'error' && installState.error ? (
            <p className="mt-2 text-red-700">{installState.error}</p>
          ) : null}
        </div>
      )}

      {!hasUpdate && result && !result.error && !result.notConfigured && (
        <p className="text-sm text-slate-600">当前已是最新版本。</p>
      )}

      {result?.error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {result.error}
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <Btn onClick={() => void runCheck()} disabled={checking || !isDesktop}>
          <span className="inline-flex items-center gap-2">
            <RefreshCw size={16} className={checking ? 'animate-spin' : ''} />
            {checking ? '检查中…' : '检查更新'}
          </span>
        </Btn>

        {hasUpdate && result?.downloadUrl && (
          <Btn variant="secondary" onClick={() => void downloadUpdate()} disabled={isUpdating}>
            <span className="inline-flex items-center gap-2">
              <Download size={16} />
              {isUpdating ? '正在安装…' : '立即安装'}
            </span>
          </Btn>
        )}
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-3 text-sm leading-relaxed text-slate-600">
        <p className="font-medium text-slate-700">发版与自动更新（坚果云）</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>
            发版运行 <code className="text-xs">npm run release</code>，会在{' '}
            <code className="text-xs">release/upload/</code> 生成固定文件名的安装包和 version.json。
          </li>
          <li>
            将 <code className="text-xs">PI-Flow-Setup.exe</code> 与{' '}
            <code className="text-xs">version.json</code> 覆盖上传到坚果云即可，分享链接不用改。
          </li>
          <li>
            安装包在坚果云上始终叫{' '}
            <code className="text-xs">PI-Flow-Setup.exe</code>，版本号只写在{' '}
            <code className="text-xs">version.json</code> 里。
          </li>
          <li>启动时如有新版本，将自动下载、安装并打开；升级不会删除业务数据。</li>
        </ol>
        {!configured && (
          <p className="mt-2 text-amber-800">
            当前仍为示例地址，请替换为团队坚果云直链后再发给同事使用。
          </p>
        )}
      </div>
    </div>
  )
}
