import type { PIImportDuplicateReport } from '../lib/piImportDuplicates'
import { formatPIImportDuplicateSummary } from '../lib/piImportDuplicates'
import { Btn } from './DataCard'

interface PIImportDuplicatePanelProps {
  report: PIImportDuplicateReport | null
  editableHint?: boolean
  onMergeDuplicates?: () => void
}

export function PIImportDuplicatePanel({
  report,
  editableHint = true,
  onMergeDuplicates,
}: PIImportDuplicatePanelProps) {
  if (!report?.hasDuplicates) return null

  const summary = formatPIImportDuplicateSummary(report, 12)
  const multiGroup = report.groups.length > 1

  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="font-medium">发现重复的 SKU 或 EAN</p>
        {onMergeDuplicates ? (
          <Btn variant="secondary" onClick={onMergeDuplicates}>
            合并重复行（数量相加）
          </Btn>
        ) : null}
      </div>
      <pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-relaxed">{summary}</pre>
      {multiGroup && (
        <p className="mt-2 text-xs text-amber-800">各 Sheet / PI 内部分别检测，不同 PI 之间的相同 SKU 不视为重复。</p>
      )}
      {editableHint && (
        <p className="mt-2 text-xs text-amber-800">
          若多行实为同一商品，可点击「合并重复行」把数量相加；也可在下方表格中直接修改 SKU 或 EAN。
        </p>
      )}
    </div>
  )
}
