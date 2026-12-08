import { uid } from '../db'
import type { ProductMaster } from '../types'
import { normalizeMatchKey } from './utils'

export interface ProductPriceChange {
  sku: string
  productName: string
  oldPrice: number
  newPrice: number
  currency?: string
}

export interface ProductImportResult {
  updated: number
  added: number
  priceChanges: ProductPriceChange[]
  skippedNoSku: number
}

function pricesDiffer(oldPrice?: number, newPrice?: number): boolean {
  if (oldPrice === undefined || newPrice === undefined) return false
  if (!Number.isFinite(oldPrice) || !Number.isFinite(newPrice)) return false
  return Math.abs(oldPrice - newPrice) > 1e-9
}

/** 按 SKU 合并产品明细，检测单价变更 */
export function mergeProductImports(
  existing: ProductMaster[],
  incoming: ProductMaster[],
): { products: ProductMaster[]; result: ProductImportResult } {
  const bySku = new Map<string, ProductMaster>()
  for (const product of existing) {
    const key = normalizeMatchKey(product.sku)
    if (key) bySku.set(key, product)
  }

  const resultMap = new Map<string, ProductMaster>()
  for (const product of existing) {
    resultMap.set(product.id, { ...product })
  }

  let updated = 0
  let added = 0
  let skippedNoSku = 0
  const priceChanges: ProductPriceChange[] = []

  for (const item of incoming) {
    const skuKey = normalizeMatchKey(item.sku)
    if (!skuKey) {
      skippedNoSku++
      const newItem = { ...item, id: item.id || uid('prod') }
      resultMap.set(newItem.id, newItem)
      added++
      continue
    }

    const matched = bySku.get(skuKey)
    if (matched) {
      const prev = resultMap.get(matched.id)!
      if (pricesDiffer(prev.unitPrice, item.unitPrice)) {
        priceChanges.push({
          sku: item.sku || prev.sku,
          productName: item.productName || prev.productName,
          oldPrice: prev.unitPrice!,
          newPrice: item.unitPrice!,
          currency: item.currency ?? prev.currency,
        })
      }
      const merged: ProductMaster = {
        ...prev,
        ...item,
        id: prev.id,
        productImage: item.productImage ?? prev.productImage,
      }
      resultMap.set(merged.id, merged)
      updated++
    } else {
      const newItem: ProductMaster = { ...item, id: uid('prod') }
      resultMap.set(newItem.id, newItem)
      bySku.set(skuKey, newItem)
      added++
    }
  }

  return {
    products: Array.from(resultMap.values()),
    result: { updated, added, priceChanges, skippedNoSku },
  }
}

export function formatProductImportSummary(result: ProductImportResult): string {
  const parts = [`更新 ${result.updated} 条`, `新增 ${result.added} 条`]
  if (result.skippedNoSku > 0) parts.push(`${result.skippedNoSku} 条无 SKU 已作为新记录`)
  return parts.join('，')
}

export function formatPriceChangeAlert(changes: ProductPriceChange[], maxLines = 25): string {
  const lines = changes.slice(0, maxLines).map((change) => {
    const currency = change.currency ? ` ${change.currency}` : ''
    return `${change.sku} · ${change.productName || '—'}：${change.oldPrice} → ${change.newPrice}${currency}`
  })
  const tail = changes.length > maxLines ? `\n… 另有 ${changes.length - maxLines} 条未显示` : ''
  return `检测到 ${changes.length} 个 SKU 单价变更：\n\n${lines.join('\n')}${tail}`
}
