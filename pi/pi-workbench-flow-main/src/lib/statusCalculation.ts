import type {
  FinalStatus,
  MatchMethod,
  MatchStatus,
  OrderDemand,
  PILine,
  PriceStatus,
  QuantityStatus,
  DeliveryStatus,
  StatusSummaryRow,
  ProductMaster,
  ExchangeRateSettings,
} from '../types'
import { parseDate, normalizeMatchKey } from './utils'
import { roundUnitPrice } from './amountTotals'
import { SkuAliasIndex, EMPTY_SKU_ALIAS_INDEX } from './skuAlias'
import type { LineMatchResult } from './matching'
import { findProductBySkuOrCode } from './productImage'
import { aggregateLogisticsFromLines, type PiHeaderLogisticsSnapshot } from './piLogistics'
import { convertCurrency, normalizeCurrency } from './exchangeRate'
import { resolveReferenceTargetPrice } from './piProductPriceCompare'

export interface ComputedMatch {
  piLineId?: string
  demandId?: string
  method: MatchMethod
  isUserConfirmed: boolean
}

export interface StatusInput {
  piLines: PILine[]
  demands: OrderDemand[]
  products: ProductMaster[]
  lineMatches: Map<string, LineMatchResult & { demandId?: string; isUserConfirmed?: boolean }>
  manualBindings: Map<string, string>
  piHeaderById?: Map<string, PiHeaderLogisticsSnapshot>
  exchangeRates?: ExchangeRateSettings
  aliasIndex?: SkuAliasIndex
}

function piNosForLines(
  lines: PILine[],
  piHeaderById?: Map<string, PiHeaderLogisticsSnapshot>,
): string[] {
  if (!piHeaderById) return []
  const nos = lines
    .map((l) => piHeaderById.get(l.piId)?.piNo?.trim())
    .filter((n): n is string => Boolean(n))
  return [...new Set(nos)]
}

function supplierNamesForLines(
  lines: PILine[],
  piHeaderById?: Map<string, PiHeaderLogisticsSnapshot>,
): string[] {
  if (!piHeaderById) return []
  const names = lines
    .map((l) => piHeaderById.get(l.piId)?.supplierName?.trim())
    .filter((n): n is string => Boolean(n))
  return [...new Set(names)]
}

function resolveProductImage(
  sku: string,
  productCode: string,
  piLineIds: string[],
  piLines: PILine[],
  products: ProductMaster[],
): string | undefined {
  for (const id of piLineIds) {
    const line = piLines.find((l) => l.id === id)
    if (line?.productImage) return line.productImage
  }
  const product = findProductBySkuOrCode(sku, productCode, products)
  return product?.productImage
}

function resolveFinalStatus(
  matchStatus: MatchStatus,
  quantityStatus: QuantityStatus,
  priceStatus: PriceStatus,
  deliveryStatus: DeliveryStatus,
  hasMissingInfo: boolean,
): FinalStatus {
  if (matchStatus === 'pending' || matchStatus === 'no_match') return 'pending_match'
  if (hasMissingInfo || deliveryStatus === 'missing') return 'info_missing'
  if (quantityStatus === 'not_in_pi') return 'not_in_pi'
  if (quantityStatus === 'partial') return 'partial'
  if (priceStatus === 'abnormal') return 'price_abnormal'
  if (deliveryStatus === 'abnormal') return 'delivery_abnormal'
  if (quantityStatus === 'over') return 'over'
  if (quantityStatus === 'pi_new') return 'pi_new'
  return 'confirmed'
}

function buildExceptionTags(
  quantityStatus: QuantityStatus,
  priceStatus: PriceStatus,
  deliveryStatus: DeliveryStatus,
  matchStatus: MatchStatus,
  hasMissingInfo: boolean,
): string[] {
  const tags: string[] = []
  if (matchStatus === 'pending') tags.push('待人工匹配')
  if (quantityStatus === 'not_in_pi') tags.push('未出 PI')
  if (quantityStatus === 'partial') tags.push('数量不足')
  if (quantityStatus === 'over') tags.push('超量确认')
  if (quantityStatus === 'pi_new') tags.push('PI 新增')
  if (priceStatus === 'abnormal') tags.push('价格异常')
  if (deliveryStatus === 'abnormal') tags.push('交期异常')
  if (hasMissingInfo || deliveryStatus === 'missing') tags.push('信息缺失')
  return tags
}

function calcQuantityStatus(required: number | undefined, piTotal: number, hasDemand: boolean, hasPi: boolean): {
  status: QuantityStatus
  diff: number
} {
  if (!hasDemand && hasPi) return { status: 'pi_new', diff: piTotal }
  if (hasDemand && !hasPi) return { status: 'not_in_pi', diff: -required! }
  if (!hasDemand || !hasPi) return { status: 'pending', diff: 0 }

  const diff = piTotal - required!
  if (diff === 0) return { status: 'confirmed', diff: 0 }
  if (diff < 0) return { status: 'partial', diff }
  return { status: 'over', diff }
}

function calcPriceStatus(
  targetPrice: number | undefined,
  piUnitPrice: number | undefined,
  tolerance: number,
): { status: PriceStatus; diffPercent?: number } {
  if (targetPrice == null || targetPrice === 0) return { status: 'display_only' }
  if (piUnitPrice == null) return { status: 'missing' }
  const diffPercent = ((piUnitPrice - targetPrice) / targetPrice) * 100
  const absDiff = Math.abs(diffPercent)
  if (absDiff > tolerance) return { status: 'abnormal', diffPercent }
  return { status: 'normal', diffPercent }
}

function calcDeliveryStatus(
  requiredDate?: string,
  piDate?: string,
): DeliveryStatus {
  if (!piDate?.trim()) return 'missing'
  if (!requiredDate?.trim()) return 'display_only'
  const req = parseDate(requiredDate)
  const pi = parseDate(piDate)
  if (!req || !pi) return 'missing'
  return pi > req ? 'abnormal' : 'normal'
}

function statusRowBarcodeKey(row: Pick<StatusSummaryRow, 'sku' | 'productCode'>): string | null {
  return barcodeFromFields(row.sku, row.productCode)
}

function piLineMatchesBarcode(
  line: PILine,
  barcode: string,
  _aliasIndex: SkuAliasIndex,
): boolean {
  const lineBarcodes = [line.sku, line.productCode]
    .map(normalizeMatchKey)
    .filter((code) => /^\d{10,}$/.test(code))
  if (lineBarcodes.includes(barcode)) return true
  if (lineBarcodes.length > 0) return false
  return false
}

function barcodeFromFields(sku: string, productCode: string): string | null {
  const barcodes = [sku, productCode]
    .map(normalizeMatchKey)
    .filter((code) => /^\d{10,}$/.test(code))
  if (!barcodes.length) return null
  return barcodes.sort((a, b) => b.length - a.length)[0]
}

function canonicalProductKey(line: PILine, aliasIndex: SkuAliasIndex): string {
  const barcode = [line.sku, line.productCode]
    .map(normalizeMatchKey)
    .filter((code) => /^\d{10,}$/.test(code))
    .sort((a, b) => b.length - a.length)[0]
  if (barcode) return `sku:${barcode}`

  const keys = [...aliasIndex.expand(line.sku, line.productCode, line.supplierProductNo)]
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
    .sort()
  if (keys.length > 0) return keys[0]
  const sku = line.sku.trim().toLowerCase()
  if (sku) return `sku:${sku}`
  const code = line.productCode.trim().toLowerCase()
  if (code) return `code:${code}`
  return `line:${line.id}`
}

function filterPiLinesByBarcode(lines: PILine[], barcode: string, aliasIndex: SkuAliasIndex): PILine[] {
  return lines.filter((line) => piLineMatchesBarcode(line, barcode, aliasIndex))
}

/** 跟踪表海运匹配：只保留与本行条码一致的 PI 明细行 */
export function filterRowPiLineIds(
  row: Pick<StatusSummaryRow, 'sku' | 'productCode' | 'piLineIds'>,
  allPiLines: PILine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): string[] {
  if (!row.piLineIds.length || !allPiLines.length) return row.piLineIds
  const barcode = statusRowBarcodeKey(row)
  if (!barcode) return row.piLineIds
  const piLineById = new Map(allPiLines.map((line) => [line.id, line]))
  return row.piLineIds.filter((id) => {
    const line = piLineById.get(id)
    return line ? piLineMatchesBarcode(line, barcode, aliasIndex) : false
  })
}

function weightedPiUnitPrice(lines: PILine[], rates?: ExchangeRateSettings): number | undefined {
  if (lines.length === 0) return undefined
  const priced = lines.filter((l) => l.quantity > 0 && l.unitPrice != null)
  if (!priced.length) return lines[0]?.unitPrice
  const currencies = [...new Set(priced.map((line) => normalizeCurrency(line.currency)))]
  const target = currencies.length === 1 ? currencies[0] : normalizeCurrency(rates?.baseCurrency)
  let amount = 0
  let qty = 0
  for (const line of priced) {
    const from = normalizeCurrency(line.currency)
    let price = line.unitPrice
    if (from !== target) {
      if (!rates) continue
      const converted = convertCurrency(price, from, target, rates)
      if (!converted.converted) continue
      price = converted.value
    }
    amount += line.quantity * price
    qty += line.quantity
  }
  if (qty <= 0) return priced[0]?.unitPrice
  return roundUnitPrice(amount / qty)
}

function latestPiDeliveryDate(lines: PILine[]): string | undefined {
  return lines.reduce<string | undefined>((latest, l) => {
    if (!l.deliveryDate) return latest
    if (!latest) return l.deliveryDate
    const d1 = parseDate(l.deliveryDate)
    const d2 = parseDate(latest)
    if (d1 && d2 && d1 > d2) return l.deliveryDate
    return latest
  }, undefined)
}

export function computeStatusSummary(input: StatusInput): StatusSummaryRow[] {
  const { piLines, demands, products, lineMatches, manualBindings, piHeaderById, exchangeRates } = input
  const aliasIndex = input.aliasIndex ?? EMPTY_SKU_ALIAS_INDEX
  const piLineById = new Map(piLines.map((line) => [line.id, line]))
  const piLinesByProductKey = new Map<string, PILine[]>()
  const piLineIdsMatchingAnyDemand = new Set<string>()

  for (const line of piLines) {
    for (const key of aliasIndex.expand(line.sku, line.productCode, line.supplierProductNo)) {
      const normalized = key.toLowerCase()
      const list = piLinesByProductKey.get(normalized) ?? []
      list.push(line)
      piLinesByProductKey.set(normalized, list)
    }
  }

  for (const demand of demands) {
    for (const key of aliasIndex.expand(demand.sku, demand.productCode, demand.supplierProductNo)) {
      for (const line of piLinesByProductKey.get(key.toLowerCase()) ?? []) {
        piLineIdsMatchingAnyDemand.add(line.id)
      }
    }
  }

  const demandToPiLines = new Map<string, string[]>()
  const matchedPiLineIds = new Set<string>()
  const matchedDemandIds = new Set<string>()

  for (const piLine of piLines) {
    const manualDemandId = manualBindings.get(piLine.id)
    const match = lineMatches.get(piLine.id)
    const demandId = manualDemandId ?? match?.demandId

    if (demandId) {
      matchedPiLineIds.add(piLine.id)
      matchedDemandIds.add(demandId)
      const list = demandToPiLines.get(demandId) ?? []
      list.push(piLine.id)
      demandToPiLines.set(demandId, list)
    }
  }

  const rows: StatusSummaryRow[] = []

  const collectSkuLinesForDemand = (demand: OrderDemand): PILine[] => {
    const seen = new Set<string>()
    const result: PILine[] = []
    for (const key of aliasIndex.expand(demand.sku, demand.productCode, demand.supplierProductNo)) {
      for (const line of piLinesByProductKey.get(key.toLowerCase()) ?? []) {
        if (seen.has(line.id)) continue
        seen.add(line.id)
        result.push(line)
      }
    }
    return result
  }

  for (const demand of demands) {
    const piLineIds = demandToPiLines.get(demand.id) ?? []
    const matchedLines = piLineIds
      .map((id) => piLineById.get(id))
      .filter((line): line is PILine => line != null)
    let allSkuLines = collectSkuLinesForDemand(demand)
    const demandBarcode = barcodeFromFields(demand.sku, demand.productCode)
    if (demandBarcode) {
      allSkuLines = filterPiLinesByBarcode(allSkuLines, demandBarcode, aliasIndex)
    }
    const piTotalQty = allSkuLines.reduce((s, l) => s + (Number(l.quantity) || 0), 0)
    const piUnitPrice = allSkuLines.length > 0 ? weightedPiUnitPrice(allSkuLines, exchangeRates) : matchedLines[0]?.unitPrice
    const piDeliveryDate = allSkuLines.reduce<string | undefined>((latest, l) => {
      if (!l.deliveryDate) return latest
      if (!latest) return l.deliveryDate
      const d1 = parseDate(l.deliveryDate)
      const d2 = parseDate(latest)
      if (d1 && d2 && d1 > d2) return l.deliveryDate
      return latest
    }, undefined)

    const { status: quantityStatus, diff: qtyDiff } = calcQuantityStatus(
      demand.requiredQty,
      piTotalQty,
      true,
      allSkuLines.length > 0,
    )

    const targetRef = resolveReferenceTargetPrice(
      demand.sku,
      demand.productCode,
      demand.targetPrice,
      demand.currency,
      products,
    )
    const effectiveTargetPrice = targetRef.targetPrice
    const targetCurrency = targetRef.targetCurrency
    const piCurrency = normalizeCurrency(allSkuLines[0]?.currency)
    let comparePiPrice = piUnitPrice
    let piUnitPriceConverted: number | undefined
    let priceConverted = false

    if (
      piUnitPrice != null &&
      effectiveTargetPrice != null &&
      exchangeRates &&
      piCurrency !== targetCurrency
    ) {
      const { value, converted } = convertCurrency(
        piUnitPrice,
        piCurrency,
        targetCurrency,
        exchangeRates,
      )
      comparePiPrice = value
      piUnitPriceConverted = value
      priceConverted = converted
    }

    const { status: priceStatus, diffPercent: priceDiffPercent } = calcPriceStatus(
      effectiveTargetPrice,
      comparePiPrice,
      demand.priceTolerancePercent ?? 5,
    )

    const deliveryStatus = calcDeliveryStatus(demand.requiredDeliveryDate, piDeliveryDate)
    const hasMissingInfo = !piDeliveryDate && allSkuLines.length > 0

    const match = matchedLines[0] ? lineMatches.get(matchedLines[0].id) : undefined
    const isManual = manualBindings.has(matchedLines[0]?.id ?? '')
    let matchStatus: MatchStatus = 'no_match'
    let matchMethod: MatchMethod = 'none'

    if (matchedLines.length === 0) {
      matchStatus = 'no_match'
      matchMethod = 'none'
    } else if (isManual) {
      matchStatus = 'manual_confirmed'
      matchMethod = 'manual'
    } else if (match?.method === 'history') {
      matchStatus = 'history_bound'
      matchMethod = 'history'
    } else if (match?.isAutoConfirmed) {
      matchStatus = 'matched'
      matchMethod = match.method
    } else if (match?.demandId) {
      matchStatus = 'pending'
      matchMethod = match.method
    } else {
      matchStatus = 'pending'
      matchMethod = 'candidate'
    }

    const exceptionTags = buildExceptionTags(quantityStatus, priceStatus, deliveryStatus, matchStatus, hasMissingInfo)
    const finalStatus = resolveFinalStatus(matchStatus, quantityStatus, priceStatus, deliveryStatus, hasMissingInfo)
    const logistics = aggregateLogisticsFromLines(allSkuLines, piHeaderById)

    rows.push({
      id: `summary_${demand.id}`,
      demandId: demand.id,
      piLineIds: allSkuLines.map((l) => l.id),
      sku: demand.sku,
      productCode: demand.productCode,
      productName: demand.productName,
      supplierProductNo:
        matchedLines[0]?.supplierProductNo ?? allSkuLines[0]?.supplierProductNo ?? '',
      requiredQty: demand.requiredQty,
      piTotalQty,
      qtyDiff,
      targetPrice: effectiveTargetPrice,
      piUnitPrice,
      priceDiffPercent,
      targetCurrency,
      piCurrency,
      piUnitPriceConverted,
      priceConverted,
      targetPriceFromProduct: targetRef.fromProduct,
      requiredDeliveryDate: demand.requiredDeliveryDate,
      piDeliveryDate,
      quantityStatus,
      priceStatus,
      deliveryStatus,
      matchStatus,
      finalStatus,
      exceptionTags,
      matchMethod,
      isResolved: false,
      productImage: resolveProductImage(demand.sku, demand.productCode, allSkuLines.map((l) => l.id), piLines, products),
      piNos: piNosForLines(allSkuLines, piHeaderById),
      supplierNames: supplierNamesForLines(allSkuLines, piHeaderById),
      ...logistics,
    })
  }

  const unmatchedByProduct = new Map<string, PILine[]>()
  for (const piLine of piLines) {
    if (matchedPiLineIds.has(piLine.id)) continue
    if (piLineIdsMatchingAnyDemand.has(piLine.id)) continue

    const groupKey = canonicalProductKey(piLine, aliasIndex)
    const list = unmatchedByProduct.get(groupKey) ?? []
    list.push(piLine)
    unmatchedByProduct.set(groupKey, list)
  }

  for (const [groupKey, groupLines] of unmatchedByProduct) {
    const primary = groupLines[0]
    const piTotalQty = groupLines.reduce((s, l) => s + (Number(l.quantity) || 0), 0)
    const piUnitPrice = weightedPiUnitPrice(groupLines, exchangeRates)
    const piDeliveryDate = latestPiDeliveryDate(groupLines)
    const match = lineMatches.get(primary.id)
    const deliveryStatus = calcDeliveryStatus(undefined, piDeliveryDate)
    const hasMissingInfo = groupLines.some(
      (l) => !l.deliveryDate?.trim() || !l.currency?.trim(),
    )

    let matchStatus: MatchStatus = 'pending'
    if (match?.candidates.length === 0) matchStatus = 'no_match'

    const quantityStatus: QuantityStatus = 'pi_new'

    const targetRef = resolveReferenceTargetPrice(
      primary.sku,
      primary.productCode,
      undefined,
      primary.currency,
      products,
    )
    const piCurrency = normalizeCurrency(primary.currency)
    const targetCurrency = targetRef.targetCurrency
    let comparePiPrice = piUnitPrice
    let piUnitPriceConverted: number | undefined
    let priceConverted = false

    if (
      piUnitPrice != null &&
      targetRef.targetPrice != null &&
      exchangeRates &&
      piCurrency !== targetCurrency
    ) {
      const { value, converted } = convertCurrency(
        piUnitPrice,
        piCurrency,
        targetCurrency,
        exchangeRates,
      )
      comparePiPrice = value
      piUnitPriceConverted = value
      priceConverted = converted
    }

    const { status: priceStatus, diffPercent: priceDiffPercent } = calcPriceStatus(
      targetRef.targetPrice,
      comparePiPrice,
      5,
    )
    const exceptionTags = buildExceptionTags(quantityStatus, priceStatus, deliveryStatus, matchStatus, hasMissingInfo)
    const finalStatus = resolveFinalStatus(matchStatus, quantityStatus, priceStatus, deliveryStatus, hasMissingInfo)
    const logistics = aggregateLogisticsFromLines(groupLines, piHeaderById)
    const piLineIds = groupLines.map((l) => l.id)

    rows.push({
      id: `summary_pi_${groupKey.replace(/[^a-z0-9]+/gi, '_')}`,
      piLineIds,
      sku: primary.sku,
      productCode: primary.productCode,
      productName: primary.productName,
      supplierProductNo: primary.supplierProductNo,
      piTotalQty,
      qtyDiff: piTotalQty,
      targetPrice: targetRef.targetPrice,
      piUnitPrice,
      priceDiffPercent,
      targetCurrency,
      piCurrency,
      piUnitPriceConverted,
      priceConverted,
      targetPriceFromProduct: targetRef.fromProduct,
      piDeliveryDate,
      quantityStatus,
      priceStatus,
      deliveryStatus,
      matchStatus,
      finalStatus,
      exceptionTags,
      matchMethod: match?.method ?? 'none',
      isResolved: false,
      productImage: resolveProductImage(primary.sku, primary.productCode, piLineIds, piLines, products),
      piNos: piNosForLines(groupLines, piHeaderById),
      supplierNames: supplierNamesForLines(groupLines, piHeaderById),
      ...logistics,
    })
  }

  return rows
}

function mergeStatusRowGroup(
  group: StatusSummaryRow[],
  piLineById: Map<string, PILine>,
  productKey: string,
  aliasIndex: SkuAliasIndex,
  piHeaderById?: Map<string, PiHeaderLogisticsSnapshot>,
): StatusSummaryRow {
  const primary = group.find((r) => r.sku.trim()) ?? group[0]
  let piLineIds = [...new Set(group.flatMap((r) => r.piLineIds))]
  const rowBarcode = statusRowBarcodeKey(primary)
  if (rowBarcode) {
    piLineIds = piLineIds.filter((id) => {
      const line = piLineById.get(id)
      return line ? piLineMatchesBarcode(line, rowBarcode, aliasIndex) : false
    })
  }
  const piNos = piNosForLines(
    piLineIds
      .map((id) => piLineById.get(id))
      .filter((line): line is PILine => line != null),
    piHeaderById,
  )
  const supplierNames = [...new Set(group.flatMap((r) => r.supplierNames ?? []))]

  let piTotalQty = 0
  const countedLineIds = new Set<string>()
  for (const id of piLineIds) {
    if (countedLineIds.has(id)) continue
    countedLineIds.add(id)
    const line = piLineById.get(id)
    if (line) piTotalQty += Number(line.quantity) || 0
  }
  if (piTotalQty <= 0) {
    piTotalQty = Math.max(...group.map((row) => row.piTotalQty))
  }

  const demandQtyById = new Map<string, number>()
  for (const row of group) {
    if (row.requiredQty == null) continue
    const key = row.demandId ?? `__row_${row.id}`
    demandQtyById.set(key, row.requiredQty)
  }
  const requiredQty =
    demandQtyById.size > 0
      ? [...demandQtyById.values()].reduce((sum, qty) => sum + qty, 0)
      : undefined

  const hasDemand = requiredQty != null
  const hasPi = piLineIds.length > 0
  const { status: quantityStatus, diff: qtyDiff } = calcQuantityStatus(
    requiredQty,
    piTotalQty,
    hasDemand,
    hasPi,
  )

  const demandIds = [...demandQtyById.keys()].filter((key) => !key.startsWith('__row_'))
  const demandId = demandIds.length === 1 ? demandIds[0] : undefined

  return {
    ...primary,
    id: `summary_merged_${productKey.replace(/[^a-z0-9]+/gi, '_')}`,
    demandId,
    piLineIds,
    piNos,
    supplierNames,
    piTotalQty,
    requiredQty,
    qtyDiff,
    quantityStatus,
    productName: primary.productName || group.find((r) => r.productName)?.productName || '',
    productCode: primary.productCode || group.find((r) => r.productCode)?.productCode || '',
    supplierProductNo:
      primary.supplierProductNo || group.find((r) => r.supplierProductNo)?.supplierProductNo || '',
    productImage: group.find((r) => r.productImage)?.productImage ?? primary.productImage,
    exceptionTags: [...new Set(group.flatMap((r) => r.exceptionTags))],
    shipmentBreakdown: undefined,
    shippedQty: undefined,
    shippedQtyTotal: undefined,
    containerNo: undefined,
    shipmentDate: undefined,
    expectedArrivalDate: undefined,
    warehouseArrivalDate: undefined,
    inTransitStatus: undefined,
    warehouseArrivalStatus: undefined,
  }
}

/** 按条码合并需求行与 PI 行（仅相同 EAN/条码才合并，避免供应商货号别名误并） */
export function consolidateStatusRowsBySku(
  rows: StatusSummaryRow[],
  piLines: PILine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
  piHeaderById?: Map<string, PiHeaderLogisticsSnapshot>,
): StatusSummaryRow[] {
  if (rows.length <= 1) return rows

  const piLineById = new Map(piLines.map((line) => [line.id, line]))
  const groups = new Map<string, StatusSummaryRow[]>()
  const standalone: StatusSummaryRow[] = []

  for (const row of rows) {
    const barcode = statusRowBarcodeKey(row)
    if (!barcode) {
      standalone.push(row)
      continue
    }
    const list = groups.get(barcode) ?? []
    list.push(row)
    groups.set(barcode, list)
  }

  const merged: StatusSummaryRow[] = [...standalone]
  for (const [barcode, group] of groups) {
    merged.push(
      group.length === 1
        ? group[0]
        : mergeStatusRowGroup(group, piLineById, barcode, aliasIndex, piHeaderById),
    )
  }
  return merged
}

export interface ExceptionStats {
  notInPi: number
  partial: number
  over: number
  piNew: number
  pendingMatch: number
  priceAbnormal: number
  deliveryAbnormal: number
  infoMissing: number
}

/** 状态跟踪页异常标签筛选项（与 buildExceptionTags 文案一致） */
export const EXCEPTION_TAG_FILTERS: { key: keyof ExceptionStats; label: string }[] = [
  { key: 'notInPi', label: '未出 PI' },
  { key: 'partial', label: '数量不足' },
  { key: 'over', label: '超量确认' },
  { key: 'piNew', label: 'PI 新增' },
  { key: 'pendingMatch', label: '待人工匹配' },
  { key: 'priceAbnormal', label: '价格异常' },
  { key: 'deliveryAbnormal', label: '交期异常' },
  { key: 'infoMissing', label: '信息缺失' },
]

export function computeExceptionStats(rows: StatusSummaryRow[]): ExceptionStats {
  return {
    notInPi: rows.filter((r) => r.exceptionTags.includes('未出 PI')).length,
    partial: rows.filter((r) => r.exceptionTags.includes('数量不足')).length,
    over: rows.filter((r) => r.exceptionTags.includes('超量确认')).length,
    piNew: rows.filter((r) => r.exceptionTags.includes('PI 新增')).length,
    pendingMatch: rows.filter((r) => r.exceptionTags.includes('待人工匹配')).length,
    priceAbnormal: rows.filter((r) => r.exceptionTags.includes('价格异常')).length,
    deliveryAbnormal: rows.filter((r) => r.exceptionTags.includes('交期异常')).length,
    infoMissing: rows.filter((r) => r.exceptionTags.includes('信息缺失')).length,
  }
}
