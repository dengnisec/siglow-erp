import type { PIHeader, StatusSummaryRow } from '../types'
import { formatShipmentBatch, rowHasShipment } from './fulfillmentTracking'
import {
  DELIVERY_STATUS_LABELS,
  DEMAND_REMAINING_QTY_LABEL,
  FINAL_STATUS_LABELS,
  MATCH_STATUS_LABELS,
  PRICE_STATUS_LABELS,
  QUANTITY_STATUS_LABELS,
} from './labels'

/** 仅导出 SKU 级出运信息；PI 头上的汇总柜号不能代表该 SKU 已出运 */
function exportShipmentContainerNo(r: StatusSummaryRow): string {
  if (!rowHasShipment(r)) return ''
  const breakdown = r.shipmentBreakdown
  if (!breakdown?.length) return r.containerNo ?? ''
  return breakdown.length === 1
    ? breakdown[0].containerNo
    : breakdown.map((b) => b.containerNo).join(', ')
}

function exportShipmentDate(r: StatusSummaryRow): string {
  if (!rowHasShipment(r)) return ''
  const breakdown = r.shipmentBreakdown
  if (!breakdown?.length) return r.shipmentDate ?? ''
  if (breakdown.length === 1) return breakdown[0].shipmentDate ?? ''
  return breakdown
    .map((b) => b.shipmentDate)
    .filter(Boolean)
    .sort()[0] ?? ''
}

function summaryRowToExport(r: StatusSummaryRow) {
  return {
    PI编号: r.piNos?.length ? r.piNos.join(', ') : '',
    SKU: r.sku,
    产品编号: r.productCode,
    产品名称: r.productName,
    供应商产品编号: r.supplierProductNo,
    [DEMAND_REMAINING_QTY_LABEL]: r.requiredQty ?? '',
    PI总数量: r.piTotalQty,
    发货数量: r.shippedQty ?? '',
    发货合计: r.shippedQtyTotal ?? '',
    分批发运: r.shipmentBreakdown?.map(formatShipmentBatch).join('；') ?? '',
    出货柜号: exportShipmentContainerNo(r),
    发货时间: exportShipmentDate(r),
    预计到港: r.expectedArrivalDate ?? '',
    数量差异: r.qtyDiff,
    数量状态: QUANTITY_STATUS_LABELS[r.quantityStatus],
    目标价: r.targetPrice ?? '',
    目标价币种: r.targetCurrency ?? '',
    PI单价: r.piUnitPrice ?? '',
    PI单价币种: r.piCurrency ?? '',
    换算PI单价: r.piUnitPriceConverted ?? '',
    换算币种: r.priceConverted ? r.targetCurrency ?? '' : '',
    价格差异百分比: r.priceDiffPercent != null ? `${r.priceDiffPercent.toFixed(2)}%` : '',
    价格状态: PRICE_STATUS_LABELS[r.priceStatus],
    需求交期: r.requiredDeliveryDate ?? '',
    PI交期: r.piDeliveryDate ?? '',
    交期状态: DELIVERY_STATUS_LABELS[r.deliveryStatus],
    供应商: r.supplierNames?.join(', ') ?? '',
    匹配状态: MATCH_STATUS_LABELS[r.matchStatus],
    总状态: FINAL_STATUS_LABELS[r.finalStatus],
    异常标签: r.exceptionTags.join(', '),
  }
}

const SUMMARY_HEADERS = [
  'PI编号', 'SKU', '产品编号', '产品名称', '供应商产品编号', '需求数量', 'PI总数量', '发货数量', '发货合计', '分批发运', '出货柜号', '发货时间', '预计到港', '数量差异', '数量状态',
  '目标价', '目标价币种', 'PI单价', 'PI单价币种', '换算PI单价', '换算币种', '价格差异百分比', '价格状态', '需求交期', 'PI交期', '交期状态',
  '供应商', '匹配状态', '总状态', '异常标签',
]

export async function exportStatusSummary(
  rows: StatusSummaryRow[],
  piHeader?: PIHeader,
  options?: { filterLabel?: string },
) {
  const piPart = piHeader?.piNo?.trim() || '全部PI'
  const filterPart = options?.filterLabel?.trim()
  const name = filterPart
    ? `PI状态汇总_${piPart}_${filterPart}.xlsx`
    : `PI状态汇总_${piPart}.xlsx`
  const { exportToExcel } = await import('./excel')
  exportToExcel(name, [
    {
      name: '状态汇总',
      headers: SUMMARY_HEADERS,
      rows: rows.map(summaryRowToExport),
    },
  ])
}
