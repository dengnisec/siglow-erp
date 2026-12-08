import { roundMoney } from './amountTotals'
import { normalizeMatchKey } from './utils'
import type { PIHeader, PILine } from '../types'

export type PriceRowStatus = 'base' | 'same' | 'higher' | 'lower'

export type VarianceFilterKind = 'all' | 'higher' | 'lower' | 'over1' | 'over5' | 'samePiMultiPrice'

export interface ProductPriceInPi {
  productKey: string
  sku?: string
  productCode?: string
  productName?: string
  artNo?: string
  piId: string
  piNo: string
  piDate?: string
  supplierName?: string
  quantity: number
  unitPrice: number
  unitPrices: number[]
  samePiMultiPrice: boolean
  priceDisplay: string
  amount: number
  piLineIds: string[]
  diffAmount?: number
  diffPercent?: number
  priceStatus?: PriceRowStatus
}

export interface ProductPriceVariance {
  productKey: string
  sku?: string
  productCode?: string
  productName?: string
  artNo?: string
  /** @deprecated 使用 uniquePrices */
  prices: number[]
  uniquePrices: number[]
  minPrice: number
  maxPrice: number
  basePrice: number
  hasVariance: boolean
  rows: ProductPriceInPi[]
  totalQuantity: number
  piCount: number
  maxDiffAmount: number
  maxDiffPercent: number
}

export function normalizeUnitPrice(price: number | undefined | null): number {
  return Math.round(Number(price || 0) * 10000) / 10000
}

export function getLineBarcode(line: PILine): string {
  const raw = line.rawData
  const fromRaw =
    (typeof raw?.barcode === 'string' ? raw.barcode : '') ||
    (typeof raw?.条码 === 'string' ? raw.条码 : '')
  const candidates = [line.sku, line.productCode, fromRaw]
    .map(normalizeMatchKey)
    .filter((code) => /^\d{10,}$/.test(code))
  if (!candidates.length) return ''
  return candidates.sort((a, b) => b.length - a.length)[0]
}

export function getLineArtNo(line: PILine): string {
  const raw = line.rawData
  return (
    (typeof raw?.artNo === 'string' ? raw.artNo : '') ||
    (typeof raw?.ArtNo === 'string' ? raw.ArtNo : '') ||
    (typeof raw?.货号 === 'string' ? raw.货号 : '')
  )
}

/** 产品分组 key：完整条码 > productCode > supplierProductNo > artNo > sku */
export function piLineProductKey(line: PILine): string {
  const barcode = getLineBarcode(line)
  if (barcode) return `ean:${barcode.toUpperCase()}`

  const productCode = normalizeMatchKey(line.productCode).toUpperCase()
  if (productCode) return `code:${productCode}`

  const supplierNo = normalizeMatchKey(line.supplierProductNo).toUpperCase()
  if (supplierNo) return `sup:${supplierNo}`

  const artNo = normalizeMatchKey(getLineArtNo(line)).toUpperCase()
  if (artNo) return `art:${artNo}`

  const sku = normalizeMatchKey(line.sku).toUpperCase()
  if (sku) return `sku:${sku}`

  return `line:${line.id}`
}

function lineAmount(line: PILine): number {
  const qty = Number(line.quantity) || 0
  const price = Number(line.unitPrice) || 0
  const amount = Number(line.totalAmount) || 0
  return roundMoney(amount > 0 ? amount : qty * price)
}

function formatPriceList(prices: number[]): string {
  if (prices.length === 0) return '—'
  if (prices.length === 1) return String(prices[0])
  if (prices.length === 2) return `${prices[0]} / ${prices[1]}`
  return prices.join(' / ')
}

function pickLineIdentity(line: PILine): Pick<ProductPriceVariance, 'sku' | 'productCode' | 'productName' | 'artNo'> {
  return {
    sku: line.sku?.trim() || undefined,
    productCode: line.productCode?.trim() || undefined,
    productName: line.productName?.trim() || undefined,
    artNo: getLineArtNo(line)?.trim() || undefined,
  }
}

function headerByIdMap(piHeaders: PIHeader[]): Map<string, PIHeader> {
  return new Map(piHeaders.map((h) => [h.id, h]))
}

function comparePiDate(a?: string, b?: string): number {
  return (a || '').localeCompare(b || '', 'zh-CN')
}

function rowComparePrice(row: ProductPriceInPi): number {
  return row.samePiMultiPrice ? row.unitPrices[0] ?? 0 : row.unitPrice
}

function computeBasePrice(rows: ProductPriceInPi[]): number {
  if (!rows.length) return 0

  const priceCounts = new Map<number, number>()
  for (const row of rows) {
    const prices = row.samePiMultiPrice ? row.unitPrices : row.unitPrice > 0 ? [row.unitPrice] : []
    for (const price of prices) {
      const normalized = normalizeUnitPrice(price)
      if (normalized <= 0) continue
      priceCounts.set(normalized, (priceCounts.get(normalized) || 0) + 1)
    }
  }

  if (!priceCounts.size) return rows[0]?.unitPrice ?? 0

  const maxCount = Math.max(...priceCounts.values())
  const tiedPrices = [...priceCounts.entries()]
    .filter(([, count]) => count === maxCount)
    .map(([price]) => price)

  if (tiedPrices.length === 1) return tiedPrices[0]

  const sortedRows = [...rows].sort((a, b) => comparePiDate(a.piDate, b.piDate))

  for (const row of sortedRows) {
    const rowPrices = row.samePiMultiPrice ? row.unitPrices : [row.unitPrice]
    for (const price of rowPrices) {
      const normalized = normalizeUnitPrice(price)
      if (tiedPrices.includes(normalized)) return normalized
    }
  }

  return tiedPrices.sort((a, b) => a - b)[0]
}

function findEarliestBaseRow(rows: ProductPriceInPi[], basePrice: number): ProductPriceInPi | undefined {
  const bas = normalizeUnitPrice(basePrice)
  const matching = rows.filter((row) => normalizeUnitPrice(rowComparePrice(row)) === bas)
  return [...matching].sort((a, b) => comparePiDate(a.piDate, b.piDate))[0]
}

function enrichRowDiffs(rows: ProductPriceInPi[], basePrice: number): void {
  const baseRow = findEarliestBaseRow(rows, basePrice)
  for (const row of rows) {
    const comparePrice = rowComparePrice(row)
    const cur = normalizeUnitPrice(comparePrice)
    const bas = normalizeUnitPrice(basePrice)
    const diffAmount = bas > 0 ? roundMoney(cur - bas) : 0
    const diffPercent = bas > 0 ? roundMoney((diffAmount / bas) * 100) : 0

    row.diffAmount = diffAmount
    row.diffPercent = diffPercent

    if (bas <= 0 || cur === bas) {
      row.priceStatus = baseRow?.piId === row.piId ? 'base' : 'same'
    } else if (cur > bas) {
      row.priceStatus = 'higher'
    } else {
      row.priceStatus = 'lower'
    }
  }
}

function computeMaxDiff(rows: ProductPriceInPi[], basePrice: number): { amount: number; percent: number } {
  const bas = normalizeUnitPrice(basePrice)
  if (bas <= 0) return { amount: 0, percent: 0 }

  let maxAmount = 0
  let maxPercent = 0
  for (const row of rows) {
    const prices = row.samePiMultiPrice ? row.unitPrices : [row.unitPrice]
    for (const price of prices) {
      const diff = Math.abs(normalizeUnitPrice(price) - bas)
      const pct = roundMoney((diff / bas) * 100)
      if (diff > maxAmount) maxAmount = roundMoney(diff)
      if (pct > maxPercent) maxPercent = pct
    }
  }
  return { amount: maxAmount, percent: maxPercent }
}

function finalizeVariance(productKey: string, rows: ProductPriceInPi[]): ProductPriceVariance {
  rows.sort((a, b) => comparePiDate(a.piDate, b.piDate))

  const allPrices = Array.from(
    new Set(rows.flatMap((row) => (row.samePiMultiPrice ? row.unitPrices : [row.unitPrice]).filter((p) => p > 0))),
  ).sort((a, b) => a - b)

  const identity = rows[0]
  const basePrice = computeBasePrice(rows)
  enrichRowDiffs(rows, basePrice)
  const maxDiff = computeMaxDiff(rows, basePrice)
  const totalQuantity = rows.reduce((sum, row) => sum + row.quantity, 0)

  return {
    productKey,
    sku: identity?.sku,
    productCode: identity?.productCode,
    productName: identity?.productName,
    artNo: identity?.artNo,
    prices: allPrices,
    uniquePrices: allPrices,
    minPrice: allPrices[0] ?? 0,
    maxPrice: allPrices[allPrices.length - 1] ?? 0,
    basePrice,
    hasVariance: allPrices.length > 1,
    rows,
    totalQuantity,
    piCount: rows.length,
    maxDiffAmount: maxDiff.amount,
    maxDiffPercent: maxDiff.percent,
  }
}

export function buildProductPriceVarianceMap(
  piHeaders: PIHeader[],
  piLines: PILine[],
): Map<string, ProductPriceVariance> {
  const headers = headerByIdMap(piHeaders)
  const buckets = new Map<string, Map<string, { lines: PILine[]; identity: ReturnType<typeof pickLineIdentity> }>>()

  for (const line of piLines) {
    const productKey = piLineProductKey(line)
    const piId = line.piId
    let perPi = buckets.get(productKey)
    if (!perPi) {
      perPi = new Map()
      buckets.set(productKey, perPi)
    }
    let bucket = perPi.get(piId)
    if (!bucket) {
      bucket = { lines: [], identity: pickLineIdentity(line) }
      perPi.set(piId, bucket)
    }
    bucket.lines.push(line)
    if (!bucket.identity.productName && line.productName?.trim()) {
      bucket.identity.productName = line.productName.trim()
    }
  }

  const result = new Map<string, ProductPriceVariance>()

  for (const [productKey, perPi] of buckets) {
    const rows: ProductPriceInPi[] = []

    for (const [piId, bucket] of perPi) {
      const header = headers.get(piId)
      const unitPrices = Array.from(
        new Set(
          bucket.lines
            .map((line) => normalizeUnitPrice(line.unitPrice))
            .filter((price) => price > 0),
        ),
      ).sort((a, b) => a - b)

      const quantity = bucket.lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0)
      const amount = bucket.lines.reduce((sum, line) => sum + lineAmount(line), 0)
      const samePiMultiPrice = unitPrices.length > 1
      const unitPrice = unitPrices.length === 1 ? unitPrices[0] : unitPrices[0] ?? 0

      rows.push({
        productKey,
        ...bucket.identity,
        piId,
        piNo: header?.piNo?.trim() || header?.fileName || piId,
        piDate: header?.piDate,
        supplierName: header?.supplierName?.trim(),
        quantity,
        unitPrice,
        unitPrices,
        samePiMultiPrice,
        priceDisplay: formatPriceList(unitPrices),
        amount: roundMoney(amount),
        piLineIds: bucket.lines.map((line) => line.id),
      })
    }

    result.set(productKey, finalizeVariance(productKey, rows))
  }

  return result
}

export function getProductPriceVarianceList(piHeaders: PIHeader[], piLines: PILine[]): ProductPriceVariance[] {
  const map = buildProductPriceVarianceMap(piHeaders, piLines)
  return [...map.values()]
    .filter((v) => v.hasVariance || v.rows.some((r) => r.samePiMultiPrice))
    .sort((a, b) => {
      const diffCmp = b.maxDiffPercent - a.maxDiffPercent
      if (diffCmp !== 0) return diffCmp
      const labelA = a.productCode || a.sku || a.productKey
      const labelB = b.productCode || b.sku || b.productKey
      return labelA.localeCompare(labelB, 'zh-CN')
    })
}

export function getPiPriceVarianceCount(piNo: string, varianceList: ProductPriceVariance[]): number {
  const q = piNo.trim().toLowerCase()
  return varianceList.filter(
    (variance) =>
      variance.hasVariance && variance.rows.some((row) => row.piNo.toLowerCase() === q || row.piId === piNo),
  ).length
}

export function countGlobalVarianceProducts(varianceMap: Map<string, ProductPriceVariance>): number {
  return [...varianceMap.values()].filter((v) => v.hasVariance).length
}

export function countVarianceProductsInPi(
  piId: string,
  varianceMap: Map<string, ProductPriceVariance>,
): number {
  let count = 0
  for (const variance of varianceMap.values()) {
    if (!variance.hasVariance) continue
    if (variance.rows.some((row) => row.piId === piId)) count++
  }
  return count
}

export function getVarianceProductsInPi(
  piId: string,
  varianceMap: Map<string, ProductPriceVariance>,
): ProductPriceVariance[] {
  return [...varianceMap.values()].filter(
    (variance) => variance.hasVariance && variance.rows.some((row) => row.piId === piId),
  )
}

export function varianceProductLabel(variance: ProductPriceVariance): string {
  return variance.productCode || variance.sku || variance.artNo || variance.productKey
}

export function piLineMatchesKeyword(line: PILine, keyword: string): boolean {
  const q = keyword.trim().toLowerCase()
  if (!q) return true
  const barcode = getLineBarcode(line) || (
    (typeof line.rawData?.barcode === 'string' ? line.rawData.barcode : '') ||
    (typeof line.rawData?.条码 === 'string' ? line.rawData.条码 : '')
  )
  const artNo = getLineArtNo(line)
  const fields = [line.sku, line.productCode, line.productName, line.supplierProductNo, barcode, artNo]
  return fields.some((value) => (value ?? '').toLowerCase().includes(q))
}

export function varianceMatchesKeyword(variance: ProductPriceVariance, keyword: string): boolean {
  const q = keyword.trim().toLowerCase()
  if (!q) return true
  const fields = [
    variance.sku,
    variance.productCode,
    variance.productName,
    variance.artNo,
    variance.productKey,
    ...variance.rows.map((r) => r.piNo),
    ...variance.rows.map((r) => r.supplierName ?? ''),
  ]
  return fields.some((value) => (value ?? '').toLowerCase().includes(q))
}

export function filterVarianceList(
  list: ProductPriceVariance[],
  options: {
    keyword?: string
    piId?: string
    piNo?: string
    filter?: VarianceFilterKind
  },
): ProductPriceVariance[] {
  const q = options.keyword?.trim().toLowerCase() ?? ''
  const piId = options.piId
  const piNo = options.piNo?.trim().toLowerCase()

  return list.filter((variance) => {
    if (piId && !variance.rows.some((row) => row.piId === piId)) return false
    if (piNo && !variance.rows.some((row) => row.piNo.toLowerCase() === piNo)) return false
    if (q && !varianceMatchesKeyword(variance, q)) return false

    switch (options.filter) {
      case 'higher':
        return variance.rows.some((row) => row.priceStatus === 'higher')
      case 'lower':
        return variance.rows.some((row) => row.priceStatus === 'lower')
      case 'over1':
        return variance.maxDiffPercent > 1
      case 'over5':
        return variance.maxDiffPercent > 5
      case 'samePiMultiPrice':
        return variance.rows.some((row) => row.samePiMultiPrice)
      case 'all':
      default:
        return true
    }
  })
}

export function formatPriceDiff(current: number, base: number): string {
  const cur = normalizeUnitPrice(current)
  const bas = normalizeUnitPrice(base)
  if (bas <= 0) return '—'
  if (cur === bas) return '同基准'
  const diff = roundMoney(cur - bas)
  const diffPercent = roundMoney((diff / bas) * 100)
  const sign = diff >= 0 ? '+' : ''
  return `${sign}${diff.toFixed(2)} / ${sign}${diffPercent.toFixed(2)}%`
}

export function formatRowDiffLabel(row: ProductPriceInPi): string {
  if (row.samePiMultiPrice) return '同 PI 多价格'
  switch (row.priceStatus) {
    case 'base':
      return '基准价'
    case 'same':
      return '同基准'
    case 'higher':
    case 'lower':
      return formatPriceDiff(rowComparePrice(row), rowComparePrice(row) - (row.diffAmount ?? 0))
    default:
      return '—'
  }
}

export function formatPriceStatusExport(row: ProductPriceInPi): string {
  if (row.samePiMultiPrice) return '同PI多价格'
  switch (row.priceStatus) {
    case 'base':
      return '基准价'
    case 'same':
      return '同基准'
    case 'higher':
      return '高于基准'
    case 'lower':
      return '低于基准'
    default:
      return ''
  }
}

export function formatPriceDiffArrow(current: number, base: number): string | null {
  const cur = normalizeUnitPrice(current)
  const bas = normalizeUnitPrice(base)
  if (bas <= 0 || cur === bas) return null
  const diffPercent = roundMoney(((cur - bas) / bas) * 100)
  if (cur > bas) return `↑ +${Math.abs(diffPercent).toFixed(2)}%`
  return `↓ ${diffPercent.toFixed(2)}%`
}

export function otherPiPriceRange(
  variance: ProductPriceVariance,
  piId: string,
): { min: number; max: number } | null {
  const otherPrices = variance.rows
    .filter((row) => row.piId !== piId)
    .flatMap((row) => (row.samePiMultiPrice ? row.unitPrices : [row.unitPrice]))
    .filter((price) => price > 0)
    .map(normalizeUnitPrice)

  if (!otherPrices.length) return null
  return { min: Math.min(...otherPrices), max: Math.max(...otherPrices) }
}
