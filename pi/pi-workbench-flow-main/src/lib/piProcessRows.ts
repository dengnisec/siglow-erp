import { piLineAmount, roundUnitPrice } from './amountTotals'
import type { OrderDemand, PIHeader, PILine, PiProcessLineMeta, SeaShipment, SeaShipmentLine } from '../types'
import { shipmentBreakdownForSku, buildSeaShipmentIndex, type SeaShipmentIndex } from './shipmentSummary'
import type { SkuAliasIndex } from './skuAlias'
import { EMPTY_SKU_ALIAS_INDEX } from './skuAlias'

export interface PiProcessRow {
  lineId: string
  piId: string
  piDate: string
  piNo: string
  siglowMaterialNo: string
  xgyMaterialNo: string
  productImage?: string
  productName: string
  quantity: number
  unitPrice: number
  totalAmount: number
  makeOrBuy: string
  orderDate: string
  contractDeliveryDate: string
  planOrContractNo: string
  supplierName: string
  boxDieCutAt: string
  packagingFinalAt: string
  supplierDraftAt: string
  draftConfirmedAt: string
  confirmedDeliveryDate: string
  actualDeliveryDate: string
  bulkSampleAt: string
  loadingDate: string
  containerNo: string
  fullyShipped: string
  shippedQty: number
  processMeta: PiProcessLineMeta
  line: PILine
}

export const PI_PROCESS_EXPORT_HEADERS = [
  'PI时间',
  'PI号',
  'SKU',
  '产品编号',
  '产品名称',
  '数量',
  '单价',
  '总价',
  '下单日期',
  '合同交期',
  '供应商',
  '订单确认交期',
  '订单实际交期',
  '装柜时间',
  '柜子号',
  '是否发完',
  '已出运数量',
] as const

function fullyShippedLabel(shippedQty: number, piQty: number): string {
  if (piQty <= 0) return shippedQty > 0 ? '是' : ''
  if (shippedQty >= piQty) return '是'
  if (shippedQty > 0) return '部分'
  return '否'
}

function buildDemandLookupByKey(
  demands: OrderDemand[],
  aliasIndex: SkuAliasIndex,
): Map<string, OrderDemand> {
  const map = new Map<string, OrderDemand>()
  for (const demand of demands) {
    for (const key of aliasIndex.expand(demand.sku, demand.productCode, demand.supplierProductNo)) {
      const normalized = key.toLowerCase()
      if (!map.has(normalized)) map.set(normalized, demand)
    }
  }
  return map
}

function pickDemandForLine(
  line: PILine,
  demandByKey: Map<string, OrderDemand>,
  aliasIndex: SkuAliasIndex,
): OrderDemand | undefined {
  for (const key of aliasIndex.expand(line.sku, line.productCode, line.supplierProductNo)) {
    const demand = demandByKey.get(key.toLowerCase())
    if (demand) return demand
  }
  return undefined
}

function resolveBoxDieCutAt(meta: PiProcessLineMeta & { boxDieCut?: string }): string {
  if (meta.boxDieCutAt?.trim()) return meta.boxDieCutAt.slice(0, 10)
  const legacy = meta.boxDieCut?.trim()
  if (legacy && /^\d{4}-\d{2}-\d{2}/.test(legacy)) return legacy.slice(0, 10)
  return ''
}

export function buildPiProcessRows(
  piHeaders: PIHeader[],
  allPiLines: PILine[],
  demands: OrderDemand[],
  seaShipments: SeaShipment[],
  seaShipmentLines: SeaShipmentLine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
  seaShipmentIndex?: SeaShipmentIndex,
): PiProcessRow[] {
  const headerById = new Map(piHeaders.map((h) => [h.id, h]))
  const demandByKey = buildDemandLookupByKey(demands, aliasIndex)
  const shipmentIndex =
    seaShipmentIndex ?? buildSeaShipmentIndex(seaShipments, seaShipmentLines, aliasIndex)

  return [...allPiLines]
    .sort((a, b) => {
      const ha = headerById.get(a.piId)
      const hb = headerById.get(b.piId)
      const piCmp = (ha?.piNo || ha?.fileName || a.piId).localeCompare(
        hb?.piNo || hb?.fileName || b.piId,
        'zh-CN',
      )
      if (piCmp !== 0) return piCmp
      return a.rowNo - b.rowNo
    })
    .map((line) => {
      const header = headerById.get(line.piId)
      const meta = line.processMeta ?? {}
      const demand = pickDemandForLine(line, demandByKey, aliasIndex)
      const breakdown = shipmentBreakdownForSku(
        line.sku,
        line.productCode,
        seaShipments,
        seaShipmentLines,
        {
          supplierProductNo: line.supplierProductNo,
          piLineIds: [line.id],
        },
        shipmentIndex,
        aliasIndex,
      )
      const shippedQty = breakdown.reduce((sum, item) => sum + item.quantity, 0)
      const loadingDates = [...new Set(breakdown.map((b) => b.shipmentDate?.slice(0, 10)).filter(Boolean))].sort()
      const containerNos = [...new Set(breakdown.map((b) => b.containerNo).filter(Boolean))]

      return {
        lineId: line.id,
        piId: line.piId,
        piDate: header?.piDate ?? '',
        piNo: header?.piNo?.trim() || header?.fileName || '—',
        siglowMaterialNo: line.sku?.trim() || meta.siglowMaterialNo?.trim() || line.supplierProductNo || '',
        xgyMaterialNo: line.productCode?.trim() || meta.xgyMaterialNo?.trim() || '',
        productImage: line.productImage,
        productName: line.productName,
        quantity: line.quantity,
        unitPrice: roundUnitPrice(line.unitPrice),
        totalAmount: piLineAmount(line),
        makeOrBuy: meta.makeOrBuy ?? '',
        orderDate: meta.orderDate?.slice(0, 10) ?? '',
        contractDeliveryDate: line.deliveryDate?.slice(0, 10) ?? '',
        planOrContractNo: meta.planOrContractNo ?? demand?.demandNo ?? '',
        supplierName: header?.supplierName ?? '',
        boxDieCutAt: resolveBoxDieCutAt(meta),
        packagingFinalAt: meta.packagingFinalAt?.slice(0, 10) ?? '',
        supplierDraftAt: meta.supplierDraftAt?.slice(0, 10) ?? '',
        draftConfirmedAt: meta.draftConfirmedAt?.slice(0, 10) ?? '',
        confirmedDeliveryDate: meta.confirmedDeliveryDate?.slice(0, 10) ?? '',
        actualDeliveryDate: meta.actualDeliveryDate?.slice(0, 10) ?? '',
        bulkSampleAt: meta.bulkSampleAt?.slice(0, 10) ?? '',
        loadingDate: loadingDates.join(' / '),
        containerNo: containerNos.join(' / ') || header?.containerNo || '',
        fullyShipped: fullyShippedLabel(shippedQty, line.quantity),
        shippedQty,
        processMeta: meta,
        line,
      }
    })
}

export function piProcessRowToExport(row: PiProcessRow): Record<string, unknown> {
  return {
    PI时间: row.piDate,
    PI号: row.piNo,
    SKU: row.siglowMaterialNo,
    产品编号: row.xgyMaterialNo,
    产品名称: row.productName,
    数量: row.quantity,
    单价: row.unitPrice,
    总价: row.totalAmount,
    下单日期: row.orderDate,
    合同交期: row.contractDeliveryDate,
    供应商: row.supplierName,
    订单确认交期: row.confirmedDeliveryDate,
    订单实际交期: row.actualDeliveryDate,
    装柜时间: row.loadingDate,
    柜子号: row.containerNo,
    是否发完: row.fullyShipped,
    已出运数量: row.shippedQty || '',
  }
}

export async function exportPiProcessTable(rows: PiProcessRow[]): Promise<void> {
  if (rows.length === 0) return
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const { exportToExcel } = await import('./excel')
  exportToExcel(`PI流程明细_${stamp}.xlsx`, [
    {
      name: 'PI流程',
      headers: [...PI_PROCESS_EXPORT_HEADERS],
      rows: rows.map(piProcessRowToExport),
    },
  ])
}
