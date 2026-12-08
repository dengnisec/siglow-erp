import { useEffect, useRef, useState } from 'react'
import { Database, FolderOpen, Upload } from 'lucide-react'
import { NUTSTORE_SYNC_ENABLED } from '../config/features'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'
import { useWorkbench } from '../store/WorkbenchContext'
import { formatBackupStats } from '../lib/databaseBackup'
import { Btn } from './DataCard'
import { DataRefreshButton } from './DataRefreshButton'

export function DatabaseBackupPanel() {
  const { importDatabaseBackup } = useWorkbench()
  const { isSuperAdmin } = useWorkbenchRole()
  const [dataPath, setDataPath] = useState<string | null>(null)
  const [syncFolderPath, setSyncFolderPath] = useState<string | null>(null)
  const [busy, setBusy] = useState<'import' | 'folder' | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void window.desktop?.getDataPath().then(setDataPath).catch(() => setDataPath(null))
    if (!NUTSTORE_SYNC_ENABLED) return
    void window.desktop?.sync
      ?.getSettings()
      .then((settings) => setSyncFolderPath(settings.folderPath?.trim() || null))
      .catch(() => setSyncFolderPath(null))
  }, [])

  const handleChooseSyncFolder = async () => {
    const sync = window.desktop?.sync
    if (!sync?.chooseFolder || !sync.saveSettings) {
      window.alert('当前环境不支持配置坚果云目录，请使用桌面版安装包。')
      return
    }

    setBusy('folder')
    try {
      const folder = await sync.chooseFolder()
      if (!folder) return
      const settings = await sync.saveSettings({ folderPath: folder })
      const nextPath = settings.folderPath?.trim() || null
      setSyncFolderPath(nextPath)
      window.alert(nextPath ? `坚果云目录已保存：\n\n${nextPath}` : '未保存同步目录。')
    } catch (error) {
      window.alert(error instanceof Error ? error.message : '保存坚果云目录失败')
    } finally {
      setBusy(null)
    }
  }

  const handleImport = async (file: File) => {
    if (!isSuperAdmin) {
      window.alert('只有终极管理员可以导入备份。')
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    const warning = '合并导入：云端已有记录保留，备份中的同 ID 记录会覆盖。不会清空整张表。'

    if (!window.confirm(`合并导入\n\n${warning}\n\n确定导入「${file.name}」吗？`)) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }

    setBusy('import')
    try {
      const summary = await importDatabaseBackup(file, 'merge')
      window.alert(
        `合并导入完成。\n\n来源：${summary.exportedAt.slice(0, 19).replace('T', ' ')}\n${formatBackupStats(summary.stats)}`,
      )
    } catch (error) {
      window.alert(error instanceof Error ? error.message : '导入失败，请检查备份文件')
    } finally {
      setBusy(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm leading-relaxed text-emerald-950">
        <div className="mb-1 flex items-center gap-2 font-medium">
          <Database size={16} />
          云端数据
        </div>
        <p>
          业务数据保存在 Supabase，登录后的修改会实时同步给其他在线同事。「刷新数据」重新读取云端。「导出备份」只生成 JSON
          文件，不再作为同事之间的同步方式。
          {NUTSTORE_SYNC_ENABLED
            ? ' 已打开坚果云同步包过渡开关。'
            : ' 产品图片仍保存在本机共享图片文件夹。'}
        </p>
      </div>

      <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-4 py-3 text-sm leading-relaxed text-sky-950">
        <p>
          本机目录在「文档 → PI流程工作台」。图片默认在该目录的「图片」文件夹。每次导出还会在数据目录的
          <code className="text-xs"> sync\backups </code>
          保留最近 30 份 JSON。
        </p>
        {dataPath && (
          <p className="mt-2 break-all text-sky-900">
            当前数据目录：<code className="rounded bg-white/80 px-1.5 py-0.5 text-xs">{dataPath}</code>
          </p>
        )}
        {NUTSTORE_SYNC_ENABLED && syncFolderPath && (
          <p className="mt-2 break-all text-sky-900">
            坚果云目录：<code className="rounded bg-white/80 px-1.5 py-0.5 text-xs">{syncFolderPath}</code>
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-3">
        {NUTSTORE_SYNC_ENABLED && window.desktop?.sync && (
          <Btn variant="primary" onClick={() => void handleChooseSyncFolder()} disabled={busy != null}>
            <span className="inline-flex items-center gap-2">
              <FolderOpen size={16} />
              {busy === 'folder' ? '保存中…' : syncFolderPath ? '更改坚果云目录' : '选择坚果云同步目录'}
            </span>
          </Btn>
        )}

        <DataRefreshButton variant="inline" />

        {isSuperAdmin ? (
          <Btn
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy != null}
          >
            <span className="inline-flex items-center gap-2">
              <Upload size={16} />
              {busy === 'import' ? '导入中...' : '管理员合并导入 JSON'}
            </span>
          </Btn>
        ) : null}

        {window.desktop && (
          <Btn
            variant="secondary"
            onClick={() => void window.desktop?.openDataFolder()}
            disabled={busy != null}
          >
            <span className="inline-flex items-center gap-2">
              <FolderOpen size={16} />
              打开数据文件夹
            </span>
          </Btn>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void handleImport(file)
        }}
      />

      <p className="text-sm text-slate-500">
        把旧的「PI工作台同步包」或完整备份 JSON 交给管理员导入。导入在服务器上按记录合并，失败不会清空云端表。整库替换请用一次性迁移脚本。
      </p>
    </div>
  )
}
