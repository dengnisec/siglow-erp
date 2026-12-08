import { Settings2 } from 'lucide-react'
import type { DataSourceType } from '../types'
import type { ExcelImportMode } from '../lib/importModes'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'
import { DemandCard } from './DemandCard'
import { PICard } from './PICard'
import { PiProcessNav, type PiProcessStepId } from './PiProcessNav'
import { PiProcessTable } from './PiProcessTable'
import { ProductCard } from './ProductCard'
import { ReadOnlyBanner } from './ReadOnlyBanner'
import { SeaFreightCard } from './SeaFreightCard'
import { StatusSummaryTable } from './StatusSummaryTable'

interface PiProcessPanelProps {
  activeStep: PiProcessStepId
  onStepChange: (step: PiProcessStepId) => void
  productCount: number
  demandCount: number
  piHeaderCount: number
  seaShipmentCount: number
  onOpenExcelImport: (importMode: ExcelImportMode, options?: { structured?: boolean }) => void
  onOpenImageImport: (sourceType: DataSourceType) => void
  onOpenSettings: () => void
  exceptionTagFilter: string | null
  onExceptionTagFilter: (tag: string | null) => void
}

export function PiProcessPanel({
  activeStep,
  onStepChange,
  productCount,
  demandCount,
  piHeaderCount,
  seaShipmentCount,
  onOpenExcelImport,
  onOpenImageImport,
  onOpenSettings,
  exceptionTagFilter,
  onExceptionTagFilter,
}: PiProcessPanelProps) {
  const { canEditStep } = useWorkbenchRole()

  const stats: Partial<Record<PiProcessStepId, string>> = {
    basic: `${productCount} 个产品`,
    demand: `${demandCount} 条需求`,
    pi: `${piHeaderCount} 个 PI · 流程表`,
    shipping: `${seaShipmentCount} 个柜`,
    tracking: '汇总 · 导出 Excel',
  }

  const stepReadOnly = !canEditStep(activeStep)

  return (
    <div className="space-y-5">
      <PiProcessNav activeStep={activeStep} onStepChange={onStepChange} stats={stats} />

      {activeStep === 'basic' && (
        <div className="space-y-4">
          <ReadOnlyBanner visible={stepReadOnly} />
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
            <div>
              <h2 className="text-base font-semibold text-slate-800">步骤 1 · 维护产品主数据</h2>
              <p className="mt-1 text-sm text-slate-500">先导入产品明细与图片，后续 PI / 海运匹配都依赖 SKU 与产品编号。</p>
            </div>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
            >
              <Settings2 size={16} />
              系统设置
            </button>
          </div>
          <div className="max-w-xl">
            <ProductCard
              readOnly={stepReadOnly}
              onImportExcel={() => onOpenExcelImport('product')}
              onImportImage={() => onOpenImageImport('product')}
            />
          </div>
        </div>
      )}

      {activeStep === 'demand' && (
        <div className="space-y-4">
          <ReadOnlyBanner visible={stepReadOnly} />
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
            <h2 className="text-base font-semibold text-slate-800">步骤 2 · 导入下单需求</h2>
            <p className="mt-1 text-sm text-slate-500">录入或导入需求清单，作为 PI 数量与交期对比的基准。</p>
          </div>
          <div className="max-w-xl">
            <DemandCard
              readOnly={stepReadOnly}
              onImportExcel={() => onOpenExcelImport('demand')}
              onImportListDemand={() => onOpenExcelImport('demandList')}
            />
          </div>
        </div>
      )}

      {activeStep === 'pi' && (
        <div className="space-y-4">
          <ReadOnlyBanner visible={stepReadOnly} />
          <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 px-5 py-4 shadow-sm">
            <h2 className="text-base font-semibold text-slate-800">步骤 3 · PI 管理与流程跟踪</h2>
            <p className="mt-1 text-sm text-slate-600">
              先在下方导入 PI，再在 <strong className="font-semibold text-indigo-700">PI 流程明细表</strong>{' '}
              里维护自制/外购、包装回稿、交期等字段（可 inline 编辑、自动保存）。
            </p>
          </div>
          <div className="max-w-xl">
            <PICard
              readOnly={stepReadOnly}
              onImportExcel={() => onOpenExcelImport('pi')}
              onImportImage={() => onOpenImageImport('pi')}
              onImportStandardPI={() => onOpenExcelImport('standardPi')}
              onImportStandardCI={() => onOpenExcelImport('standardCi')}
            />
          </div>
          <PiProcessTable readOnly={stepReadOnly} />
        </div>
      )}

      {activeStep === 'shipping' && (
        <div className="space-y-4">
          <ReadOnlyBanner visible={stepReadOnly} />
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
            <h2 className="text-base font-semibold text-slate-800">步骤 4 · 海运出运</h2>
            <p className="mt-1 text-sm text-slate-500">导入 INV&PL，系统自动关联 PI SKU；可在出货记录中查看柜号明细并导出列表或明细。</p>
          </div>
          <div className="max-w-xl">
            <SeaFreightCard
              readOnly={stepReadOnly}
              onImportSeaFreight={() => onOpenExcelImport('seaFreight', { structured: true })}
              onImportSeaFreightExcel={() => onOpenExcelImport('seaFreight', { structured: false })}
            />
          </div>
        </div>
      )}

      {activeStep === 'tracking' && (
        <div className="space-y-4">
          <ReadOnlyBanner visible={stepReadOnly} />
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
            <h2 className="text-base font-semibold text-slate-800">步骤 5 · 状态跟踪与导出</h2>
            <p className="mt-1 text-sm text-slate-500">对照需求、PI、出运进度，筛选异常并导出 Excel 报表。</p>
          </div>
          <StatusSummaryTable
            exceptionTagFilter={exceptionTagFilter}
            onExceptionTagFilter={onExceptionTagFilter}
          />
        </div>
      )}
    </div>
  )
}
