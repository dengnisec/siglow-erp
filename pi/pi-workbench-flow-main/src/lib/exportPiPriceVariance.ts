import { exportToExcel } from './excel'
import {
  formatPriceStatusExport,
  type ProductPriceVariance,
  varianceProductLabel,
} from './piPriceVariance'

const EXPORT_HEADERS = [
  '产品Key',
  'SKU',
  '产品编号',
  '产品名称',
  'PI号',
  'PI日期',
  '供应商',
  '数量',
  '单价',
  '金额',
  '基准价',
  '最低价',
  '最高价',
  '差异金额',
  '差异百分比',
  '价格状态',
  '是否同PI多价格',
] as const

function exportStamp(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`
}

export function buildPriceVarianceExportRows(
  variances: ProductPriceVariance[],
): Record<string, string | number>[] {
  const rows: Record<string, string | number>[] = []

  for (const variance of variances) {
    for (const row of variance.rows) {
      rows.push({
        产品Key: variance.productKey,
        SKU: variance.sku ?? '',
        产品编号: variance.productCode ?? '',
        产品名称: variance.productName ?? '',
        PI号: row.piNo,
        PI日期: row.piDate ?? '',
        供应商: row.supplierName ?? '',
        数量: row.quantity,
        单价: row.priceDisplay,
        金额: row.amount,
        基准价: variance.basePrice,
        最低价: variance.minPrice,
        最高价: variance.maxPrice,
        差异金额: row.diffAmount ?? 0,
        差异百分比: row.diffPercent != null ? `${row.diffPercent}%` : '0%',
        价格状态: formatPriceStatusExport(row),
        是否同PI多价格: row.samePiMultiPrice ? '是' : '否',
      })
    }
  }

  return rows
}

export function exportPiPriceVarianceExcel(variances: ProductPriceVariance[]): void {
  const rows = buildPriceVarianceExportRows(variances)
  const fileName = `PI价格差异明细_${exportStamp()}.xlsx`
  exportToExcel(fileName, [
    {
      name: '价格差异明细',
      headers: [...EXPORT_HEADERS],
      rows,
    },
  ])
}

export function exportSingleProductVarianceExcel(variance: ProductPriceVariance): void {
  const label = varianceProductLabel(variance).replace(/[\\/:*?"<>|]/g, '_')
  const fileName = `PI价格差异_${label}_${exportStamp()}.xlsx`
  exportToExcel(fileName, [
    {
      name: '价格差异',
      headers: [...EXPORT_HEADERS],
      rows: buildPriceVarianceExportRows([variance]),
    },
  ])
}
