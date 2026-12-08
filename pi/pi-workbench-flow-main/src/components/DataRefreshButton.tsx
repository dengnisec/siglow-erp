import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { NUTSTORE_SYNC_ENABLED } from '../config/features'
import { useWorkbench } from '../store/WorkbenchContext'
import { formatBackupStats } from '../lib/databaseBackup'
import { useSyncPackageUpdates } from '../hooks/useSyncPackageUpdates'

interface DataRefreshButtonProps {
  className?: string
  variant?: 'header' | 'inline'
}

export function DataRefreshButton({ className, variant = 'header' }: DataRefreshButtonProps) {
  const { refresh, refreshing, pullSyncPackagesFromNutstore } = useWorkbench()
  const { pendingCount, syncFolderPath, checkForUpdates } = useSyncPackageUpdates()
  const [pulling, setPulling] = useState(false)

  const busy = refreshing || pulling
  const canPullFromNutstore =
    NUTSTORE_SYNC_ENABLED && Boolean(window.desktop?.sync?.scanPackages && syncFolderPath)

  const handleClick = async () => {
    if (canPullFromNutstore) {
      setPulling(true)
      try {
        const result = await pullSyncPackagesFromNutstore()
        await checkForUpdates()
        if (result.imported.length > 0) {
          const item = result.imported[0]
          const skippedNote =
            result.skippedOlderCount > 0
              ? `\n\n已忽略 ${result.skippedOlderCount} 份旧同步包，仅合并最新一份。`
              : ''
          window.alert(
            `已合并同步最新数据：\n\n· ${item.fileName}\n  ${item.exportedAt.slice(0, 19).replace('T', ' ')} · ${formatBackupStats(item.stats)}${skippedNote}`,
          )
        } else if (result.pendingCount > 0) {
          window.alert('检测到同步包，但合并失败或文件无效，请检查坚果云目录中的 JSON 文件。')
        } else {
          window.alert('坚果云目录暂无新同步包，已刷新云端数据。')
        }
      } catch (error) {
        window.alert(error instanceof Error ? error.message : '从坚果云拉取失败，请稍后重试')
      } finally {
        setPulling(false)
      }
      return
    }

    await refresh()
  }

  const baseClass =
    variant === 'header'
      ? 'relative inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60'
      : 'relative inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-800 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60'

  const title = canPullFromNutstore
    ? pendingCount > 0
      ? `坚果云有 ${pendingCount} 个新同步包，点击合并最新一份`
      : `从坚果云目录合并同步最新数据：${syncFolderPath}`
    : '从云端重新加载全部数据'

  const label = busy
    ? canPullFromNutstore
      ? '合并中…'
      : '刷新中…'
    : canPullFromNutstore
      ? pendingCount > 0
        ? `一键合并同步 (${pendingCount})`
        : '一键合并同步'
      : '刷新数据'

  return (
    <button
      type="button"
      className={`${baseClass}${className ? ` ${className}` : ''}`}
      disabled={busy}
      title={title}
      onClick={() => void handleClick()}
    >
      {pendingCount > 0 && variant === 'header' && canPullFromNutstore ? (
        <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" />
      ) : null}
      <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
      {label}
    </button>
  )
}
