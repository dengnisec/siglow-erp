import { uid } from '../db'
import { roundUnitPrice } from './amountTotals'
import type { ProductMaster } from '../types'
import { normalizeCurrency } from './exchangeRate'
import { findProductBySkuOrCode } from './productImage'
import { normalizeMatchKey } from './utils'

/** PI 导入行中在产品明细里找不到的 SKU / 产品编号（去重） */
export function collectMissingProductsFromPIRows(
  rows: Record<string, string | number>[],
  products: ProductMaster[],
  currency: string,
): ProductMaster[] {
  const importCurrency = normalizeCurrency(currency)
  const seen = new Set<string>()
  const missing: ProductMaster[] = []

  for (const row of rows) {
    const sku = String(row.sku ?? '').trim()
    const productCode = String(row.productCode ?? '').trim()
    const skuKey = normalizeMatchKey(sku)
    const codeKey = normalizeMatchKey(productCode)
    if (!skuKey && !codeKey) continue
    if (findProductBySkuOrCode(sku, productCode, products)) continue

    const dedupeKey = skuKey || codeKey
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const unitPriceRaw = row.unitPrice
    const unitPrice =
      unitPriceRaw !== undefined && unitPriceRaw !== '' ? Number(unitPriceRaw) : undefined

    missing.push({
      id: uid('prod'),
      sku,
      productCode,
      supplierProductNo: String(row.supplierProductNo ?? ''),
      productName: String(row.productName ?? ''),
      productImage: row.productImage ? String(row.productImage) : undefined,
      unitPrice:
        unitPrice !== undefined && Number.isFinite(unitPrice) ? roundUnitPrice(unitPrice) : undefined,
      currency: importCurrency,
      category: '',
      unit: '',
      remark: '',
    })
  }

  return missing
}

export function formatMissingProductsPrompt(missing: ProductMaster[], maxPreview = 8): string {
  const labels = missing
    .slice(0, maxPreview)
    .map((p) => p.sku || p.productCode || p.productName || '—')
  const tail = missing.length > maxPreview ? `\n…等共 ${missing.length} 项` : ''
  return `以下 ${missing.length} 个 SKU / 产品编号在产品明细中不存在：\n${labels.join('、')}${tail}\n\n是否新增到产品明细？`
}
