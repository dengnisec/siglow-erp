import type { OrderDemand } from '../types'
import { normalizeStr } from './utils'

/** 同一需求单号 + SKU/产品编号 视为同一条明细 */
export function demandLineKey(demandNo: string, sku: string, productCode: string): string {
  const no = normalizeStr(demandNo)
  const code = normalizeStr(sku) || normalizeStr(productCode)
  return `${no}::${code}`
}

export function mergeDemandImports(
  existing: OrderDemand[],
  incoming: OrderDemand[],
): { demands: OrderDemand[]; updated: number; added: number } {
  const byLineKey = new Map<string, OrderDemand>()
  const resultMap = new Map<string, OrderDemand>()

  for (const item of existing) {
    resultMap.set(item.id, { ...item })
    byLineKey.set(demandLineKey(item.demandNo, item.sku, item.productCode), item)
  }

  let updated = 0
  let added = 0

  for (const item of incoming) {
    const key = demandLineKey(item.demandNo, item.sku, item.productCode)
    const existingRow = byLineKey.get(key)

    if (existingRow) {
      const merged: OrderDemand = {
        ...existingRow,
        demandNo: item.demandNo || existingRow.demandNo,
        sku: item.sku || existingRow.sku,
        productCode: item.productCode || existingRow.productCode,
        supplierProductNo: item.supplierProductNo || existingRow.supplierProductNo,
        productName: item.productName || existingRow.productName,
        requiredQty: item.requiredQty || existingRow.requiredQty,
        targetPrice: item.targetPrice ?? existingRow.targetPrice,
        currency: item.currency ?? existingRow.currency,
        requiredDeliveryDate: item.requiredDeliveryDate || existingRow.requiredDeliveryDate,
        priceTolerancePercent: item.priceTolerancePercent || existingRow.priceTolerancePercent,
        status: item.status || existingRow.status,
        remark: item.remark ?? existingRow.remark,
      }
      resultMap.set(existingRow.id, merged)
      byLineKey.set(key, merged)
      updated++
    } else {
      resultMap.set(item.id, item)
      byLineKey.set(key, item)
      added++
    }
  }

  return { demands: Array.from(resultMap.values()), updated, added }
}

function mergeDeliveryDates(a?: string, b?: string): string | undefined {
  const dates = [a, b].map((d) => normalizeStr(d)).filter(Boolean).sort()
  if (dates.length === 0) return undefined
  if (dates.length === 1) return dates[0]
  if (dates[0] === dates[dates.length - 1]) return dates[0]
  return `${dates[0]} ~ ${dates[dates.length - 1]}`
}

function mergeRemarks(a?: string, b?: string): string | undefined {
  const parts = [a, b]
    .flatMap((s) => (s ?? '').split(';'))
    .map((s) => s.trim())
    .filter(Boolean)
  const unique = [...new Set(parts)]
  return unique.length > 0 ? unique.join('; ') : undefined
}

/** 同一 SKU 合并为一行展示（数量累加，交期/备注合并） */
export function mergeDemandsBySku(rows: OrderDemand[]): OrderDemand[] {
  const map = new Map<string, OrderDemand>()

  for (const row of rows) {
    const skuKey = normalizeStr(row.sku)
    const key = skuKey || `__id__:${row.id}`
    const existing = map.get(key)

    if (!existing) {
      map.set(key, { ...row })
      continue
    }

    const samePrice =
      existing.targetPrice == null && row.targetPrice == null
        ? true
        : existing.targetPrice != null &&
          row.targetPrice != null &&
          existing.targetPrice === row.targetPrice

    map.set(key, {
      ...existing,
      productCode: existing.productCode || row.productCode,
      supplierProductNo: existing.supplierProductNo || row.supplierProductNo,
      productName: existing.productName || row.productName,
      requiredQty: (existing.requiredQty ?? 0) + (row.requiredQty ?? 0),
      targetPrice: samePrice ? existing.targetPrice ?? row.targetPrice : undefined,
      currency: existing.currency || row.currency,
      requiredDeliveryDate: mergeDeliveryDates(existing.requiredDeliveryDate, row.requiredDeliveryDate),
      priceTolerancePercent: existing.priceTolerancePercent || row.priceTolerancePercent,
      status: existing.status === row.status ? existing.status : existing.status || row.status,
      remark: mergeRemarks(existing.remark, row.remark),
    })
  }

  return Array.from(map.values())
}
