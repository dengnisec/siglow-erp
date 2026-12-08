import type { ShipmentBreakdownItem, StatusSummaryRow } from '../types'
import { isTrackingConfirmedMatch } from './skuAlias'
import { parseDate } from './utils'

export type FulfillmentFilter =
  | 'all'
  | 'has_pi'
  | 'has_shipment'
  | 'no_pi'
  | 'no_shipment'
  | 'pi_short'
  | 'ship_short'
  | 'eta_attention'
  | 'shipped_complete'

export type EtaAlertLevel = 'none' | 'soon' | 'overdue' | 'arrived' | 'in_transit'

export interface FulfillmentOverview {
  total: number
  withDemand: number
  withPi: number
  withShipment: number
  fullyShipped: number
  piShort: number
  shipShort: number
  etaAttention: number
}

const ETA_SOON_DAYS = 7

export function rowHasDemand(row: StatusSummaryRow): boolean {
  return row.demandId != null || (row.requiredQty != null && row.requiredQty > 0)
}

export function rowHasPi(row: StatusSummaryRow): boolean {
  return row.piTotalQty > 0 || row.piLineIds.length > 0
}

export function rowHasShipment(row: StatusSummaryRow): boolean {
  const confirmed = confirmedBreakdown(row)
  if (confirmed.length > 0) return confirmed.some((b) => b.quantity > 0)
  return (row.shippedQtyTotal ?? row.shippedQty ?? 0) > 0
}

export function shippedQtyOf(row: StatusSummaryRow): number {
  return row.shippedQtyTotal ?? row.shippedQty ?? 0
}

/** PI 汇总字段可能含多个日期，如 "2025-08-31 / 2026-06-15" */
export function splitEtaDateParts(value?: string): string[] {
  if (!value?.trim()) return []
  return value
    .split(/[/,、]/)
    .map((part) => part.trim())
    .filter(Boolean)
}

/** 已到仓判定（枚举值或中文标签） */
export function isArrivedWarehouse(status?: string): boolean {
  return status === 'arrived' || status === '已到仓'
}

function isArrivedWarehouseStatus(status?: string): boolean {
  return isArrivedWarehouse(status)
}

/** 参与跟踪覆盖计算的海运批次（排除弱匹配需确认） */
export function isTrackingConfirmedBatch(batch: ShipmentBreakdownItem): boolean {
  if (batch.needsConfirmation) return false
  if (batch.matchConfidence) return isTrackingConfirmedMatch(batch.matchConfidence)
  return true
}

/** 参与船运覆盖统计的已确认海运批次 */
function trackingBreakdownItems(row: StatusSummaryRow): ShipmentBreakdownItem[] {
  return (row.shipmentBreakdown ?? []).filter(isTrackingConfirmedBatch)
}

function confirmedBreakdown(row: StatusSummaryRow): ShipmentBreakdownItem[] {
  return trackingBreakdownItems(row)
}

export function batchHasArrived(batch: ShipmentBreakdownItem): boolean {
  return isArrivedWarehouse(batch.warehouseArrivalStatus)
}

/** 未到仓的海运批次（已到仓视为入 ERP 库存，不再展示） */
export function pendingShipmentBatches(row: StatusSummaryRow): ShipmentBreakdownItem[] {
  return trackingBreakdownItems(row).filter((b) => !batchHasArrived(b))
}

/** 弱匹配、需人工确认的海运批次（展示但不计入覆盖） */
export function unconfirmedShipmentBatches(row: StatusSummaryRow): ShipmentBreakdownItem[] {
  return row.shipmentBreakdown?.filter((b) => !isTrackingConfirmedBatch(b)) ?? []
}

/** @deprecated 使用 pendingShipmentBatches */
export function etaDisplayBatches(row: StatusSummaryRow): ShipmentBreakdownItem[] {
  return pendingShipmentBatches(row)
}

export function arrivedShippedQtyOf(row: StatusSummaryRow): number {
  return (row.shipmentBreakdown ?? [])
    .filter((item) => isArrivedWarehouse(item.warehouseArrivalStatus))
    .reduce((sum, item) => sum + Number(item.quantity || 0), 0)
}

/** 在途 / 未到仓出运量（不含已到仓） */
export function activeShippedQtyOf(row: StatusSummaryRow): number {
  return (row.shipmentBreakdown ?? [])
    .filter((item) => !isArrivedWarehouse(item.warehouseArrivalStatus))
    .reduce((sum, item) => sum + Number(item.quantity || 0), 0)
}

export function rowHasActiveShipment(row: StatusSummaryRow): boolean {
  return activeShippedQtyOf(row) > 0
}

/** 船运目标量：有 PI 总量时以 PI 为准，否则用需求数量 */
export function shipmentTargetQty(row: StatusSummaryRow): number {
  const piTotal = Number(row.piTotalQty || 0)
  const required = Number(row.requiredQty || 0)
  return piTotal > 0 ? piTotal : required
}

/** 已覆盖出运量 = 已到仓 + 在途未到仓 */
export function coveredShippedQtyOf(row: StatusSummaryRow): number {
  return arrivedShippedQtyOf(row) + activeShippedQtyOf(row)
}

/** 总覆盖缺口 = PI 总量 −（已到仓 + 在途未到仓）——状态跟踪「船运缺」与筛选统一用此公式 */
export function shipShortQty(row: StatusSummaryRow): number {
  const target = shipmentTargetQty(row)
  const covered = coveredShippedQtyOf(row)
  return Math.max(0, target - covered)
}

/**
 * @deprecated 业务已统一为覆盖缺口（方案 B）。保留函数名以免外部引用报错，结果等同 shipShortQty。
 * 若只需「PI − 未到仓在途」请直接用 shipmentTargetQty - activeShippedQtyOf。
 */
export function visibleShipmentShortQty(row: StatusSummaryRow): number {
  return shipShortQty(row)
}

export function isVisibleShipmentShort(row: StatusSummaryRow): boolean {
  return shipShortQty(row) > 0
}

/** @deprecated 使用 shipShortQty */
export function computeShipShortGap(row: StatusSummaryRow): number {
  return shipShortQty(row)
}

/** 在途/清关状态（海运单为枚举值，PI 汇总行为中文标签） */
export function inTransitNeedsAttention(status?: string): boolean {
  const value = status?.trim()
  if (!value) return false
  return (
    value === 'customs' ||
    value === 'in_transit' ||
    value === '清关中' ||
    value === '在途中' ||
    value.includes('清关中') ||
    value.includes('在途中')
  )
}

export function etaNeedsAttention(level: EtaAlertLevel): boolean {
  return level === 'soon' || level === 'overdue' || level === 'in_transit'
}

export function earliestEtaString(dates: (string | undefined)[]): string | undefined {
  const valid = dates.map((d) => d?.trim()).filter((d): d is string => Boolean(d))
  if (!valid.length) return undefined
  const sorted = [...valid].sort((a, b) => {
    const da = parseDate(a)?.getTime() ?? Number.POSITIVE_INFINITY
    const db = parseDate(b)?.getTime() ?? Number.POSITIVE_INFINITY
    return da - db
  })
  return sorted[0]
}

export function computeEtaAlertLevel(
  expectedArrivalDate: string | undefined,
  warehouseArrivalStatus?: string,
): EtaAlertLevel {
  if (isArrivedWarehouseStatus(warehouseArrivalStatus)) return 'arrived'

  const parts = splitEtaDateParts(expectedArrivalDate)
  if (!parts.length) return 'none'

  let worst: EtaAlertLevel = 'none'
  for (const part of parts) {
    const level = computeEtaAlertLevelForSingleDate(part, warehouseArrivalStatus)
    if (level === 'overdue') return 'overdue'
    if (level === 'soon') worst = 'soon'
  }
  return worst
}

function computeEtaAlertLevelForSingleDate(
  expectedArrivalDate: string,
  warehouseArrivalStatus?: string,
): EtaAlertLevel {
  if (isArrivedWarehouseStatus(warehouseArrivalStatus)) return 'arrived'

  const eta = parseDate(expectedArrivalDate)
  if (!eta) return 'none'

  const today = new Date()
  today.setHours(0, 0, 0, 0)
  eta.setHours(0, 0, 0, 0)

  const diffDays = Math.ceil((eta.getTime() - today.getTime()) / (24 * 60 * 60 * 1000))
  if (diffDays < 0) return 'overdue'
  if (diffDays <= ETA_SOON_DAYS) return 'soon'
  return 'none'
}

function computeBatchEtaAlertLevel(batch: ShipmentBreakdownItem): EtaAlertLevel {
  if (isArrivedWarehouseStatus(batch.warehouseArrivalStatus)) return 'arrived'
  const dateLevel = computeEtaAlertLevel(batch.expectedArrivalDate, batch.warehouseArrivalStatus)
  if (dateLevel === 'soon' || dateLevel === 'overdue') return dateLevel
  if (inTransitNeedsAttention(batch.inTransitStatus)) return 'in_transit'
  return 'none'
}

/** 单柜 / 单批次的到港关注级别 */
export function batchEtaAlertLevel(batch: ShipmentBreakdownItem): EtaAlertLevel {
  return computeBatchEtaAlertLevel(batch)
}

export function batchNeedsEtaAttention(batch: ShipmentBreakdownItem): boolean {
  return etaNeedsAttention(computeBatchEtaAlertLevel(batch))
}

export function rowHasEtaAttention(row: StatusSummaryRow): boolean {
  const breakdown = confirmedBreakdown(row)
  if (!breakdown.length) {
    const level = resolveRowEtaAlert(row)
    return etaNeedsAttention(level)
  }
  const pending = breakdown.filter((b) => !batchHasArrived(b))
  if (pending.length === 0) return false
  return pending.some(batchNeedsEtaAttention)
}

/** 按海运批次拆行：同一 SKU 多柜时各占一行；到港筛选时只保留需关注的批次 */
export function expandStatusRowsByShipmentBatch(
  rows: StatusSummaryRow[],
  options?: { onlyAttentionBatches?: boolean },
): StatusSummaryRow[] {
  const onlyAttention = options?.onlyAttentionBatches ?? false
  const result: StatusSummaryRow[] = []

  const toBatchRow = (row: StatusSummaryRow, batch: ShipmentBreakdownItem): StatusSummaryRow => ({
    ...row,
    id: `${row.id}__${batch.containerNo}__${batch.invoiceNo ?? ''}__${batch.shipmentDate ?? ''}`,
    shipmentBreakdown: [batch],
    shippedQty: batch.quantity,
    shippedQtyTotal: batch.quantity,
    containerNo: batch.containerNo,
    shipmentDate: batch.shipmentDate,
    expectedArrivalDate: batch.expectedArrivalDate,
    warehouseArrivalStatus: batch.warehouseArrivalStatus,
    warehouseArrivalDate: batch.warehouseArrivalDate,
    inTransitStatus: batch.inTransitStatus,
  })

  for (const row of rows) {
    const breakdown = row.shipmentBreakdown
    if (!breakdown?.length) {
      if (!onlyAttention || etaNeedsAttention(resolveRowEtaAlert(row))) {
        result.push(row)
      }
      continue
    }

    let batches = onlyAttention ? breakdown.filter(batchNeedsEtaAttention) : breakdown
    if (onlyAttention && batches.length === 0) continue

    if (batches.length <= 1) {
      result.push(batches.length === 1 ? toBatchRow(row, batches[0]) : row)
      continue
    }

    for (const batch of batches) {
      result.push(toBatchRow(row, batch))
    }
  }

  return result
}

export function resolveRowEtaAlert(row: StatusSummaryRow): EtaAlertLevel {
  const breakdown = confirmedBreakdown(row)
  const pending = breakdown.filter((b) => !batchHasArrived(b))
  const pendingLevels = pending.map(computeBatchEtaAlertLevel)

  if (breakdown.length) {
    if (pending.length === 0) return 'arrived'
    const attention = pendingLevels.filter((l) => l !== 'none' && l !== 'arrived')
    if (attention.includes('overdue')) return 'overdue'
    if (attention.includes('soon')) return 'soon'
    if (attention.includes('in_transit')) return 'in_transit'
    return 'none'
  }

  if (isArrivedWarehouseStatus(row.warehouseArrivalStatus)) return 'arrived'
  const dateLevel = computeEtaAlertLevel(row.expectedArrivalDate, row.warehouseArrivalStatus)
  if (dateLevel !== 'none') return dateLevel
  if (inTransitNeedsAttention(row.inTransitStatus)) return 'in_transit'
  return 'none'
}

/** 预计到港列展示日期：优先取触发关注的海运批次日期，而非 PI 头上的旧日期 */
export function resolveRowDisplayEtaDate(row: StatusSummaryRow): string | undefined {
  const breakdown = confirmedBreakdown(row)
  const level = resolveRowEtaAlert(row)

  if (breakdown.length) {
    if (etaNeedsAttention(level)) {
      for (const batch of breakdown) {
        if (computeBatchEtaAlertLevel(batch) === level && batch.expectedArrivalDate?.trim()) {
          return batch.expectedArrivalDate.slice(0, 10)
        }
      }
      for (const batch of breakdown) {
        if (etaNeedsAttention(computeBatchEtaAlertLevel(batch)) && batch.expectedArrivalDate?.trim()) {
          return batch.expectedArrivalDate.slice(0, 10)
        }
      }
    }
    const fromBreakdown = earliestEtaString(breakdown.map((b) => b.expectedArrivalDate))
    if (fromBreakdown) return fromBreakdown.slice(0, 10)
    return undefined
  }

  const parts = splitEtaDateParts(row.expectedArrivalDate)
  if (parts.length) {
    const earliest = earliestEtaString(parts)
    if (earliest) return earliest.slice(0, 10)
  }

  return row.expectedArrivalDate?.trim() ? row.expectedArrivalDate.slice(0, 10) : undefined
}

/** 单批到仓日期 */
export function warehouseArrivalDateForBatch(item: ShipmentBreakdownItem): string | undefined {
  if (!batchHasArrived(item)) return undefined
  const raw = item.warehouseArrivalDate || item.shipmentDate
  return raw?.trim() ? raw.slice(0, 10) : undefined
}

/** 已到仓时取实际到仓日期（单行汇总，多批时用首条） */
export function resolveRowWarehouseArrivalDate(row: StatusSummaryRow): string | undefined {
  const arrivedBatches = row.shipmentBreakdown?.filter(batchHasArrived) ?? []
  if (arrivedBatches.length > 0) {
    return warehouseArrivalDateForBatch(arrivedBatches[0])
  }
  if (isArrivedWarehouseStatus(row.warehouseArrivalStatus) && row.warehouseArrivalDate?.trim()) {
    return row.warehouseArrivalDate.slice(0, 10)
  }
  return undefined
}

export function piMeetsDemand(row: StatusSummaryRow): boolean | null {
  if (!rowHasDemand(row) || row.requiredQty == null) return null
  if (!rowHasPi(row)) return false
  return row.piTotalQty >= row.requiredQty
}

export function shipMeetsDemand(row: StatusSummaryRow): boolean | null {
  if (!rowHasDemand(row) || row.requiredQty == null) return null
  if (!rowHasShipment(row)) return false
  return shippedQtyOf(row) >= row.requiredQty
}

export function shipMeetsPi(row: StatusSummaryRow): boolean | null {
  if (!rowHasPi(row) || row.piTotalQty <= 0) return null
  if (!rowHasShipment(row)) return false
  return shippedQtyOf(row) >= row.piTotalQty
}

/** 船运是否不足：PI 总量 >（已到仓 + 未到仓在途） */
export function isShipShort(row: StatusSummaryRow): boolean {
  return shipShortQty(row) > 0
}

/** 跟踪表是否仍需关注：未到仓 / 未出运 / 数量不足 / 到港需关注 */
export function rowNeedsTracking(row: StatusSummaryRow): boolean {
  if (!rowHasDemand(row) && !rowHasPi(row)) return false
  if (rowHasDemand(row) && !rowHasPi(row)) return true
  if (piMeetsDemand(row) === false) return true
  if (isShipShort(row)) return true
  if (rowHasEtaAttention(row)) return true
  return false
}

export function fulfillmentRatio(actual: number, target: number | undefined): number | null {
  if (target == null || target <= 0) return null
  return Math.min(150, Math.round((actual / target) * 100))
}

export function computeFulfillmentOverview(rows: StatusSummaryRow[]): FulfillmentOverview {
  const tracking = rows.filter(rowNeedsTracking)
  let withDemand = 0
  let withPi = 0
  let withShipment = 0
  let fullyShipped = 0
  let piShort = 0
  let shipShort = 0
  let etaAttention = 0

  for (const row of tracking) {
    if (rowHasDemand(row)) withDemand++
    if (rowHasPi(row)) withPi++
    if (rowHasActiveShipment(row)) withShipment++

    const piOk = piMeetsDemand(row)
    if (piOk === false) piShort++

    if (isShipShort(row)) shipShort++
    if (!isShipShort(row) && rowHasPi(row) && !rowHasEtaAttention(row)) fullyShipped++

    if (rowHasEtaAttention(row)) etaAttention++
  }

  return {
    total: tracking.length,
    withDemand,
    withPi,
    withShipment,
    fullyShipped,
    piShort,
    shipShort,
    etaAttention,
  }
}

export function applyFulfillmentFilter(
  rows: StatusSummaryRow[],
  filter: FulfillmentFilter,
): StatusSummaryRow[] {
  if (filter === 'all') {
    return rows.filter(rowNeedsTracking)
  }

  return rows.filter((row) => {
    if (!rowNeedsTracking(row)) return false
    switch (filter) {
      case 'has_pi':
        return rowHasPi(row)
      case 'has_shipment':
        return rowHasActiveShipment(row)
      case 'no_pi':
        return rowHasDemand(row) && !rowHasPi(row)
      case 'no_shipment':
        return rowHasPi(row) && activeShippedQtyOf(row) === 0 && isShipShort(row)
      case 'pi_short':
        return piMeetsDemand(row) === false
      case 'ship_short':
        return isShipShort(row)
      case 'eta_attention':
        return rowHasEtaAttention(row)
      case 'shipped_complete':
        return rowHasPi(row) && !isShipShort(row) && !rowHasEtaAttention(row)
      default:
        return true
    }
  })
}

export function formatShipmentBatch(item: ShipmentBreakdownItem): string {
  const date = item.shipmentDate ? item.shipmentDate.slice(0, 10) : '—'
  const invoice = item.invoiceNo ? ` · ${item.invoiceNo}` : ''
  return `${item.containerNo} · ${item.quantity} · ${date}${invoice}`
}

export const FULFILLMENT_FILTER_LABELS: Record<FulfillmentFilter, string> = {
  all: '全部',
  has_pi: '有 PI',
  has_shipment: '有船运',
  no_pi: '缺 PI',
  no_shipment: '缺船运',
  pi_short: 'PI 不足',
  ship_short: '船运不足',
  eta_attention: '到港关注',
  shipped_complete: '已发完',
}

export const ETA_ALERT_LABELS: Record<EtaAlertLevel, string> = {
  none: '',
  soon: '即将到港',
  overdue: '已到港期',
  arrived: '已到仓',
  in_transit: '清关/在途',
}
