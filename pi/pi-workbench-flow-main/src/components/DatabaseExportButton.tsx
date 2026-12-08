import { useEffect, useState } from 'react'
import { HardDriveDownload } from 'lucide-react'
import { NUTSTORE_SYNC_ENABLED } from '../config/features'
import { useWorkbench } from '../store/WorkbenchContext'
import { formatBackupStats } from '../lib/databaseBackup'
import { useSyncPackageUpdates } from '../hooks/useSyncPackageUpdates'

interface DatabaseExportButtonProps {
  className?: string
  variant?: 'header' | 'inline'
}

export function DatabaseExportButton({ className, variant = 'header' }: DatabaseExportButtonProps) {
  const { exportDatabaseBackup } = useWorkbench()
  const { checkForUpdates } = useSyncPackageUpdates()
  const [exporting, setExporting] = useState(false)
  const [syncFolderPath, setSyncFolderPath] = useState<string | null>(null)

  useEffect(() => {
    if (!NUTSTORE_SYNC_ENABLED) return
    void window.desktop?.sync
      ?.getSettings()
      .then((settings) => setSyncFolderPath(settings.folderPath?.trim() || null))
      .catch(() => setSyncFolderPath(null))
  }, [])

  const handleExport = async () => {
    setExporting(true)
    try {
      const summary = await exportDatabaseBackup()
      if (NUTSTORE_SYNC_ENABLED) await checkForUpdates()
      const location = summary.savedPath
        ? NUTSTORE_SYNC_ENABLED && syncFolderPath
          ? `坚果云同步目录：\n${summary.savedPath}`
          : `备份位置：\n${summary.savedPath}`
        : '已保存到浏览器下载目录。'
      const localBackup = summary.localBackupPath
        ? `\n\n本机副本：\n${summary.localBackupPath}`
        : ''
      window.alert(
        `JSON 备份已导出。日常数据在 Supabase，此文件只作备份。\n\n${location}${localBackup}\n\n${formatBackupStats(summary.stats)}`,
      )
    } catch (error) {
      window.alert(error instanceof Error ? error.message : '导出失败，请稍后重试')
    } finally {
      setExporting(false)
    }
  }

  const baseClass =
    variant === 'header'
      ? 'inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60'
      : 'inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-800 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60'

  return (
    <button
      type="button"
      className={`${baseClass}${className ? ` ${className}` : ''}`}
      disabled={exporting}
      title={
        NUTSTORE_SYNC_ENABLED && syncFolderPath
          ? `导出同步包到坚果云：${syncFolderPath}`
          : '导出 JSON 备份'
      }
      onClick={() => void handleExport()}
    >
      <HardDriveDownload size={16} />
      {exporting ? '导出中…' : '导出备份'}
    </button>
  )
}
