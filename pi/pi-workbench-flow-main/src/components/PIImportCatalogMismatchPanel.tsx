import type { PIImportCatalogMismatchReport } from '../lib/piImportCatalogMismatch'
import { formatPIImportCatalogMismatchSummary } from '../lib/piImportCatalogMismatch'

interface PIImportCatalogMismatchPanelProps {
  report: PIImportCatalogMismatchReport | null
}

export function PIImportCatalogMismatchPanel({ report }: PIImportCatalogMismatchPanelProps) {
  if (!report?.hasMismatches) return null

  const summary = formatPIImportCatalogMismatchSummary(report, 10)

  return (
    <div className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-950">
      <p className="font-medium">SKU / EAN 已匹配产品明细，但名称或单价不一致</p>
      <pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-relaxed">{summary}</pre>
      <p className="mt-2 text-xs text-sky-800">
        请核对产品名称与单价；确认导入前会再次提示您确认。
      </p>
    </div>
  )
}
