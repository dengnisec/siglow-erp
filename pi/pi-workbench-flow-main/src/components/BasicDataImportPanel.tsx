import { ProductCard } from './ProductCard'
import { DemandCard } from './DemandCard'
import { PICard } from './PICard'
import { SeaFreightCard } from './SeaFreightCard'
import { SectionCard } from './DataCard'
import type { DataSourceType } from '../types'
import type { ExcelImportMode } from '../lib/importModes'

interface BasicDataImportPanelProps {
  productCount: number
  demandCount: number
  piHeaderCount: number
  onOpenExcelImport: (importMode: ExcelImportMode, options?: { structured?: boolean }) => void
  onOpenImageImport: (sourceType: DataSourceType) => void
}

export function BasicDataImportPanel(props: BasicDataImportPanelProps) {
  const {
    productCount,
    demandCount,
    piHeaderCount,
    onOpenExcelImport,
    onOpenImageImport,
  } = props

  return (
    <SectionCard title="基础数据">
      <p className="mb-5 text-base text-slate-600">
        产品 {productCount} · 需求 {demandCount} · PI {piHeaderCount}
      </p>

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-4">
        <ProductCard
          onImportExcel={() => onOpenExcelImport('product')}
          onImportImage={() => onOpenImageImport('product')}
        />

        <DemandCard
          onImportExcel={() => onOpenExcelImport('demand')}
          onImportListDemand={() => onOpenExcelImport('demandList')}
        />

        <PICard
          onImportExcel={() => onOpenExcelImport('pi')}
          onImportImage={() => onOpenImageImport('pi')}
          onImportStandardPI={() => onOpenExcelImport('standardPi')}
          onImportStandardCI={() => onOpenExcelImport('standardCi')}
        />

        <SeaFreightCard
          onImportSeaFreight={() => onOpenExcelImport('seaFreight', { structured: true })}
          onImportSeaFreightExcel={() => onOpenExcelImport('seaFreight', { structured: false })}
        />
      </div>
    </SectionCard>
  )
}
