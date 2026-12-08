import type { ExchangeRateSettings, ProductMaster } from '../types'
import { comparePIPriceToProduct, type PIProductPriceCompare } from './piProductPriceCompare'
import { normalizeMatchKey, normalizeStr, matchesSkuOrCode } from './utils'

export interface PIImportCatalogMismatchItem {
  rowIndex: number
  rowNo: number
  sku: string
  ean: string
  importName: string
  catalogName: string
  importUnitPrice?: number
  importCurrency: string
  nameMismatch: boolean
  priceMismatch: boolean
  priceCompare?: PIProductPriceCompare | null
  product: ProductMaster
}

export interface PIImportCatalogMismatchReport {
  items: PIImportCatalogMismatchItem[]
  hasMismatches: boolean
  mismatchRowIndexes: Set<number>
  nameMismatchRowIndexes: Set<number>
  priceMismatchRowIndexes: Set<number>
}

function findProductBySkuAndEan(
  sku: string,
  productCode: string,
  ean: string,
  products: ProductMaster[],
): ProductMaster | undefined {
  const eanKey = normalizeMatchKey(ean)
  if (!eanKey) return undefined

  return products.find((product) => {
    const productEan = normalizeMatchKey(product.supplierProductNo)
    if (!productEan || productEan !== eanKey) return false
    return matchesSkuOrCode(sku, productCode, product)
  })
}

function productNamesMismatch(importName: string, catalogName: string): boolean {
  const left = normalizeStr(importName).replace(/\s+/g, ' ')
  const right = normalizeStr(catalogName).replace(/\s+/g, ' ')
  if (!left || !right) return false
  return left !== right
}

/** SKU 与 EAN 均匹配产品明细，但名称或单价不一致 */
export function findPIImportCatalogMismatches(
  rows: Record<string, string | number>[],
  products: ProductMaster[],
  importCurrency: string,
  exchangeRates: ExchangeRateSettings,
  tolerancePercent: number,
): PIImportCatalogMismatchReport {
  const items: PIImportCatalogMismatchItem[] = []
  const mismatchRowIndexes = new Set<number>()
  const nameMismatchRowIndexes = new Set<number>()
  const priceMismatchRowIndexes = new Set<number>()

  rows.forEach((row, rowIndex) => {
    const sku = String(row.sku ?? '').trim()
    const productCode = String(row.productCode ?? '').trim()
    const ean = String(row.supplierProductNo ?? '').trim()
    if (!ean || (!sku && !productCode)) return

    const product = findProductBySkuAndEan(sku, productCode, ean, products)
    if (!product) return

    const importName = String(row.productName ?? '').trim()
    const nameMismatch = productNamesMismatch(importName, product.productName)

    const importUnitPriceRaw = row.unitPrice
    const importUnitPrice =
      importUnitPriceRaw !== undefined && importUnitPriceRaw !== ''
        ? Number(importUnitPriceRaw)
        : undefined
    const hasImportPrice = importUnitPrice != null && Number.isFinite(importUnitPrice) && importUnitPrice > 0

    let priceCompare: PIProductPriceCompare | null = null
    let priceMismatch = false
    if (hasImportPrice && product.unitPrice != null && Number.isFinite(product.unitPrice)) {
      priceCompare = comparePIPriceToProduct(
        { unitPrice: importUnitPrice!, currency: importCurrency },
        product,
        exchangeRates,
        tolerancePercent,
      )
      priceMismatch = priceCompare?.exceedsTolerance ?? false
    }

    if (!nameMismatch && !priceMismatch) return

    if (nameMismatch) nameMismatchRowIndexes.add(rowIndex)
    if (priceMismatch) priceMismatchRowIndexes.add(rowIndex)
    mismatchRowIndexes.add(rowIndex)

    items.push({
      rowIndex,
      rowNo: Number(row.rowNo) || rowIndex + 1,
      sku: sku || productCode,
      ean,
      importName,
      catalogName: product.productName,
      importUnitPrice: hasImportPrice ? importUnitPrice : undefined,
      importCurrency,
      nameMismatch,
      priceMismatch,
      priceCompare,
      product,
    })
  })

  return {
    items,
    hasMismatches: items.length > 0,
    mismatchRowIndexes,
    nameMismatchRowIndexes,
    priceMismatchRowIndexes,
  }
}

function formatPrice(value: number | undefined, currency: string): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${value.toFixed(2)} ${currency}`
}

export function formatPIImportCatalogMismatchSummary(
  report: PIImportCatalogMismatchReport,
  maxItems = 6,
): string {
  if (!report.hasMismatches) return ''

  const lines: string[] = [
    '以下行 SKU 与 EAN 均已匹配产品明细，但名称或单价不一致，请核对：',
  ]
  let shown = 0

  for (const item of report.items) {
    if (shown >= maxItems) break
    const parts: string[] = [`第 ${item.rowNo} 行 · SKU ${item.sku} · EAN ${item.ean}`]
    if (item.nameMismatch) {
      parts.push(`名称：导入「${item.importName || '—'}」≠ 明细「${item.catalogName || '—'}」`)
    }
    if (item.priceMismatch) {
      const catalogPrice = formatPrice(item.product.unitPrice, item.product.currency ?? item.importCurrency)
      const importPrice = formatPrice(item.importUnitPrice, item.importCurrency)
      const diff =
        item.priceCompare?.diffPercent != null
          ? `（偏差 ${item.priceCompare.diffPercent >= 0 ? '+' : ''}${item.priceCompare.diffPercent.toFixed(1)}%）`
          : ''
      parts.push(`单价：导入 ${importPrice} ≠ 明细 ${catalogPrice}${diff}`)
    }
    lines.push(parts.join('\n  '))
    shown++
  }

  if (report.items.length > maxItems) {
    lines.push(`… 另有 ${report.items.length - maxItems} 处不一致未列出`)
  }

  return lines.join('\n')
}

export function confirmPIImportDespiteCatalogMismatches(
  report: PIImportCatalogMismatchReport,
): boolean {
  if (!report.hasMismatches) return true
  const summary = formatPIImportCatalogMismatchSummary(report, 8)
  return window.confirm(`${summary}\n\n请确认是否仍要导入。`)
}

export function isCatalogMismatchImportCell(
  report: PIImportCatalogMismatchReport | null | undefined,
  rowIndex: number,
  field: string,
): boolean {
  if (!report?.hasMismatches) return false
  if (field === 'productName') return report.nameMismatchRowIndexes.has(rowIndex)
  if (field === 'unitPrice') return report.priceMismatchRowIndexes.has(rowIndex)
  return false
}
