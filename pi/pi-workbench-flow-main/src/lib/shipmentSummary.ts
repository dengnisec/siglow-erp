import type { PILine, SeaShipment, SeaShipmentLine, ShipmentBreakdownItem, StatusSummaryRow } from '../types'
import { earliestEtaString, isTrackingConfirmedBatch } from './fulfillmentTracking'
import { filterRowPiLineIds } from './statusCalculation'
import {
  isSeaLineEligibleForTracking,
  isTrackingConfirmedMatch,
  matchSeaLineToPiLines,
  pickPrimaryEan,
  piLineExpandedKeys,
  seaShipmentLineExpandedKeys,
  SkuAliasIndex,
  EMPTY_SKU_ALIAS_INDEX,
} from './skuAlias'
import { normalizeMatchKey } from './utils'

export type ShipmentContainerQty = ShipmentBreakdownItem

export interface ShipmentMatchOptions {
  supplierProductNo?: string
  piLineIds?: string[]
}

export interface SeaShipmentIndex {
  shipmentById: Map<string, SeaShipment>
  lines: SeaShipmentLine[]
  linesByPiLineId: Map<string, SeaShipmentLine[]>
}

function rowEan(sku: string, productCode: string): string | null {
  return pickPrimaryEan(sku, productCode)
}

/** 旧数据无 matchConfidence 时，按当前规则在内存中重算确认匹配 */
export function normalizeSeaLinesForTracking(
  lines: SeaShipmentLine[],
  allPiLines: PILine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): SeaShipmentLine[] {
  return lines.map((line) => {
    if (line.matchConfidence === 'manual') return line
    const rematch = matchSeaLineToPiLines(line.barcode, line.artNo, allPiLines, aliasIndex)
    return {
      ...line,
      matchedPiLineIds: rematch.matchedPiLineIds,
      matchedPiIds: rematch.matchedPiIds,
      candidatePiLineIds: rematch.candidatePiLineIds,
      matchConfidence: rematch.matchConfidence,
      matchWarnings: rematch.matchWarnings,
    }
  })
}

export function buildSeaShipmentIndex(
  shipments: SeaShipment[],
  lines: SeaShipmentLine[],
  _aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): SeaShipmentIndex {
  const linesByPiLineId = new Map<string, SeaShipmentLine[]>()

  for (const line of lines) {
    for (const piLineId of line.matchedPiLineIds ?? []) {
      const bucket = linesByPiLineId.get(piLineId)
      if (bucket) bucket.push(line)
      else linesByPiLineId.set(piLineId, [line])
    }
  }

  return {
    shipmentById: new Map(shipments.map((s) => [s.id, s])),
    lines,
    linesByPiLineId,
  }
}

function collectTrackingEligibleLines(
  index: SeaShipmentIndex,
  piLineIds: string[],
  rowEanValue: string | null,
): SeaShipmentLine[] {
  if (!piLineIds.length) return []

  const matched = new Map<string, SeaShipmentLine>()
  for (const piLineId of piLineIds) {
    for (const line of index.linesByPiLineId.get(piLineId) ?? []) {
      if (isSeaLineEligibleForTracking(line, rowEanValue, piLineIds)) {
        matched.set(line.id, line)
      }
    }
  }
  return [...matched.values()]
}

function collectWeakCandidateLines(
  index: SeaShipmentIndex,
  piLineIds: string[],
  rowEanValue: string | null,
): SeaShipmentLine[] {
  if (!piLineIds.length || !rowEanValue) return []
  const result: SeaShipmentLine[] = []
  const seen = new Set<string>()

  for (const line of index.lines) {
    if (seen.has(line.id)) continue
    if (isTrackingConfirmedMatch(line.matchConfidence)) continue
    if (!line.candidatePiLineIds?.some((id) => piLineIds.includes(id))) continue
    const lineEan = pickPrimaryEan(line.barcode)
    if (lineEan && lineEan !== rowEanValue) continue
    seen.add(line.id)
    result.push(line)
  }
  return result
}

function breakdownItemFromLines(
  shipment: SeaShipment,
  lines: SeaShipmentLine[],
  needsConfirmation: boolean,
): ShipmentBreakdownItem | null {
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0)
  if (quantity <= 0) return null
  const primary = lines[0]
  return {
    containerNo: shipment.containerNo,
    shipmentDate: shipment.shipmentDate,
    invoiceNo: shipment.invoiceNo,
    quantity,
    expectedArrivalDate: shipment.expectedArrivalDate,
    warehouseArrivalStatus: shipment.warehouseArrivalStatus,
    warehouseArrivalDate: shipment.warehouseArrivalDate,
    inTransitStatus: shipment.inTransitStatus,
    needsConfirmation,
    matchConfidence: primary.matchConfidence,
  }
}

export function shipmentBreakdownForSku(
  sku: string,
  productCode: string,
  shipments: SeaShipment[],
  lines: SeaShipmentLine[],
  options?: ShipmentMatchOptions,
  index?: SeaShipmentIndex,
  _aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): ShipmentContainerQty[] {
  const ctx = index ?? buildSeaShipmentIndex(shipments, lines)
  const piLineIds = options?.piLineIds ?? []
  const rowEanValue = rowEan(sku, productCode)
  const candidateLines = collectTrackingEligibleLines(ctx, piLineIds, rowEanValue)
  const shipmentIds = new Set(candidateLines.map((line) => line.shipmentId))
  const rows: ShipmentContainerQty[] = []

  for (const shipmentId of shipmentIds) {
    const shipment = ctx.shipmentById.get(shipmentId)
    if (!shipment) continue

    const shipmentLines = candidateLines.filter((line) => line.shipmentId === shipmentId)
    const item = breakdownItemFromLines(shipment, shipmentLines, false)
    if (item) rows.push(item)
  }

  const weakLines = collectWeakCandidateLines(ctx, piLineIds, rowEanValue)
  const weakShipmentIds = new Set(weakLines.map((l) => l.shipmentId))
  for (const shipmentId of weakShipmentIds) {
    const shipment = ctx.shipmentById.get(shipmentId)
    if (!shipment) continue
    const shipmentLines = weakLines.filter((line) => line.shipmentId === shipmentId)
    const item = breakdownItemFromLines(shipment, shipmentLines, true)
    if (item) rows.push(item)
  }

  return rows.sort((a, b) => {
    const dateCmp = (a.shipmentDate || '').localeCompare(b.shipmentDate || '')
    if (dateCmp !== 0) return dateCmp
    return (a.invoiceNo || '').localeCompare(b.invoiceNo || '', 'zh-CN')
  })
}

/** 海运出货列表 SKU 搜索 */
export function seaShipmentLineMatchesSearchQuery(
  line: SeaShipmentLine,
  query: string,
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
  piLineById: ReadonlyMap<string, PILine> = new Map(),
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true

  const searchKeys = aliasIndex.expandSet(q)
  const normalizedQ = normalizeMatchKey(q)
  if (normalizedQ) searchKeys.add(normalizedQ)

  for (const key of seaShipmentLineExpandedKeys(line, aliasIndex)) {
    if (searchKeys.has(key) || key.toLowerCase().includes(q)) return true
  }

  if (
    line.artNo.toLowerCase().includes(q) ||
    line.barcode.toLowerCase().includes(q) ||
    line.productName.toLowerCase().includes(q)
  ) {
    return true
  }

  for (const piLineId of line.matchedPiLineIds ?? []) {
    const piLine = piLineById.get(piLineId)
    if (!piLine) continue
    for (const key of piLineExpandedKeys(piLine, aliasIndex)) {
      if (searchKeys.has(key) || key.toLowerCase().includes(q)) return true
    }
    if (
      piLine.sku.toLowerCase().includes(q) ||
      piLine.productCode.toLowerCase().includes(q) ||
      piLine.supplierProductNo.toLowerCase().includes(q) ||
      piLine.productName.toLowerCase().includes(q)
    ) {
      return true
    }
  }

  return false
}

export function seaShipmentLinesMatchSearchQuery(
  lines: SeaShipmentLine[],
  query: string,
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
  piLineById: ReadonlyMap<string, PILine> = new Map(),
): boolean {
  return lines.some((line) =>
    seaShipmentLineMatchesSearchQuery(line, query, aliasIndex, piLineById),
  )
}

function sumPiLineQty(piLineIds: string[], piLineById: Map<string, PILine>): number {
  let total = 0
  const seen = new Set<string>()
  for (const id of piLineIds) {
    if (seen.has(id)) continue
    seen.add(id)
    const line = piLineById.get(id)
    if (line) total += Number(line.quantity) || 0
  }
  return total
}

function enrichRowPiFields(
  row: StatusSummaryRow,
  allPiLines: PILine[],
  aliasIndex: SkuAliasIndex,
): StatusSummaryRow {
  const piLineById = new Map(allPiLines.map((line) => [line.id, line]))
  const piLineIds = filterRowPiLineIds(row, allPiLines, aliasIndex)
  const summed = sumPiLineQty(piLineIds, piLineById)
  return {
    ...row,
    piLineIds,
    piTotalQty: summed > 0 ? summed : row.piTotalQty,
    qtyDiff:
      row.requiredQty != null && summed > 0
        ? summed - row.requiredQty
        : summed > 0
          ? summed
          : row.qtyDiff,
  }
}

const CLEARED_SHIPMENT_FIELDS = {
  shipmentBreakdown: undefined,
  shippedQty: undefined,
  shippedQtyTotal: undefined,
  containerNo: undefined,
  shipmentDate: undefined,
  expectedArrivalDate: undefined,
  warehouseArrivalDate: undefined,
} as const

/** 为每行附加船运明细与合计，不按柜拆行 */
export function enrichStatusRowsWithShipments(
  rows: StatusSummaryRow[],
  shipments: SeaShipment[],
  lines: SeaShipmentLine[],
  allPiLines?: PILine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): StatusSummaryRow[] {
  if (rows.length === 0) return rows

  const withPiFields = allPiLines?.length
    ? rows.map((row) => enrichRowPiFields(row, allPiLines, aliasIndex))
    : rows

  if (lines.length === 0) return withPiFields

  const normalizedLines = allPiLines?.length
    ? normalizeSeaLinesForTracking(lines, allPiLines, aliasIndex)
    : lines
  const index = buildSeaShipmentIndex(shipments, normalizedLines)

  return withPiFields.map((row) => {
    const piLineIds = row.piLineIds

    const breakdown = shipmentBreakdownForSku(
      row.sku,
      row.productCode,
      shipments,
      normalizedLines,
      { supplierProductNo: row.supplierProductNo, piLineIds },
      index,
      aliasIndex,
    )

    if (breakdown.length === 0) return { ...row, ...CLEARED_SHIPMENT_FIELDS }

    const confirmed = breakdown.filter(isTrackingConfirmedBatch)
    const total = confirmed.reduce((sum, item) => sum + item.quantity, 0)
    const primary = confirmed[0] ?? breakdown[0]
    const earliestEta = earliestEtaString(confirmed.map((b) => b.expectedArrivalDate))

    const arrivedDates = confirmed
      .filter((b) => b.warehouseArrivalStatus === 'arrived')
      .map((b) => b.warehouseArrivalDate || b.shipmentDate)
      .filter(Boolean)
      .map((d) => d!.slice(0, 10))
    const uniqueArrivedDates = [...new Set(arrivedDates)].sort()

    return {
      ...row,
      piLineIds,
      shipmentBreakdown: breakdown,
      shippedQty: total,
      shippedQtyTotal: total,
      containerNo:
        confirmed.length === 1
          ? primary.containerNo
          : confirmed.map((b) => b.containerNo).join(', '),
      shipmentDate:
        confirmed.length === 1
          ? primary.shipmentDate
          : confirmed
              .map((b) => b.shipmentDate)
              .filter(Boolean)
              .sort()[0],
      expectedArrivalDate: earliestEta,
      warehouseArrivalDate:
        uniqueArrivedDates.length === 1
          ? uniqueArrivedDates[0]
          : uniqueArrivedDates.length > 1
            ? uniqueArrivedDates.join(' / ')
            : undefined,
    }
  })
}

/** @deprecated 使用 enrichStatusRowsWithShipments */
export function expandStatusRowsWithShipments(
  rows: StatusSummaryRow[],
  shipments: SeaShipment[],
  lines: SeaShipmentLine[],
): StatusSummaryRow[] {
  return enrichStatusRowsWithShipments(rows, shipments, lines)
}
