import type { OrderDemand, SeaShipment, SeaShipmentLine } from '../types'
import { productKeysMatch, SkuAliasIndex, EMPTY_SKU_ALIAS_INDEX } from './skuAlias'
import { normalizeMatchKey } from './utils'

export function seaShipmentLineMatchesDemand(
  line: SeaShipmentLine,
  demand: OrderDemand,
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): boolean {
  if (productKeysMatch(demand, { sku: line.artNo, productCode: line.artNo }, aliasIndex)) {
    return true
  }
  if (line.barcode && productKeysMatch(demand, { sku: line.barcode, productCode: line.barcode }, aliasIndex)) {
    return true
  }
  const digits = line.barcode.replace(/\D/g, '')
  if (digits.length >= 6) {
    const suffix = digits.slice(-6)
    return productKeysMatch(demand, { sku: suffix, productCode: suffix }, aliasIndex)
  }
  return false
}

function demandSortKey(demand: OrderDemand): string {
  return `${demand.demandNo}::${demand.id}`
}

function skuKeyForDemand(demand: OrderDemand): string {
  return normalizeMatchKey(demand.sku) || normalizeMatchKey(demand.productCode)
}

/** 柜子已到仓：按出货明细扣减匹配的需求数量 */
export function settleDemandsFromShipmentLines(
  demands: OrderDemand[],
  lines: SeaShipmentLine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): { demands: OrderDemand[]; settledBySku: Record<string, number> } {
  const result = demands.map((d) => ({ ...d }))
  const settledBySku: Record<string, number> = {}

  for (const line of lines) {
    if (line.quantity <= 0) continue

    const candidates = result
      .map((d, index) => ({ d, index }))
      .filter(({ d }) => seaShipmentLineMatchesDemand(line, d, aliasIndex))
      .sort((a, b) => demandSortKey(a.d).localeCompare(demandSortKey(b.d), 'zh-CN'))

    let remaining = line.quantity
    for (const { d, index } of candidates) {
      if (remaining <= 0) break
      const current = result[index]
      if (current.requiredQty <= 0) continue

      const deduct = Math.min(current.requiredQty, remaining)
      const nextQty = current.requiredQty - deduct
      result[index] = {
        ...current,
        requiredQty: nextQty,
        status: nextQty <= 0 ? 'fulfilled' : current.status || 'open',
        remark: appendSettlementRemark(current.remark, deduct, line),
      }

      const key = skuKeyForDemand(d)
      if (key) settledBySku[key] = (settledBySku[key] ?? 0) + deduct
      remaining -= deduct
    }
  }

  return { demands: result, settledBySku }
}

function appendSettlementRemark(remark: string | undefined, qty: number, line: SeaShipmentLine): string {
  const tag = `已到仓扣减 ${qty}（${line.artNo || line.barcode}）`
  if (!remark?.trim()) return tag
  if (remark.includes(tag)) return remark
  return `${remark} · ${tag}`
}

/** 到仓状态取消时，恢复此前扣减的需求数量 */
export function restoreDemandsFromSettlement(
  demands: OrderDemand[],
  settledBySku: Record<string, number>,
): OrderDemand[] {
  const result = demands.map((d) => ({ ...d }))

  for (const [skuKey, amount] of Object.entries(settledBySku)) {
    if (amount <= 0) continue

    const idx = result.findIndex((d) => skuKeyForDemand(d) === skuKey)
    if (idx < 0) continue

    const current = result[idx]
    result[idx] = {
      ...current,
      requiredQty: current.requiredQty + amount,
      status: 'open',
    }
  }

  return result
}

export function totalSettledQty(settledBySku?: Record<string, number>): number {
  if (!settledBySku) return 0
  return Object.values(settledBySku).reduce((sum, n) => sum + n, 0)
}

/** 按柜子到仓状态同步需求扣减（先恢复旧记录，再在已到仓时重新扣减） */
export function reconcileShipmentDemandSettlement(
  shipment: SeaShipment,
  lines: SeaShipmentLine[],
  demands: OrderDemand[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): { shipment: SeaShipment; demands: OrderDemand[]; deductedTotal: number } {
  let nextDemands = demands
  let nextShipment: SeaShipment = {
    ...shipment,
    demandSettledBySku: undefined,
    demandSettledAt: undefined,
  }

  if (shipment.demandSettledBySku && Object.keys(shipment.demandSettledBySku).length > 0) {
    nextDemands = restoreDemandsFromSettlement(nextDemands, shipment.demandSettledBySku)
  }

  if (shipment.warehouseArrivalStatus !== 'arrived') {
    return { shipment: nextShipment, demands: nextDemands, deductedTotal: 0 }
  }

  const { demands: settled, settledBySku } = settleDemandsFromShipmentLines(nextDemands, lines, aliasIndex)
  const deductedTotal = totalSettledQty(settledBySku)
  if (deductedTotal <= 0) {
    return { shipment: nextShipment, demands: nextDemands, deductedTotal: 0 }
  }

  return {
    shipment: {
      ...nextShipment,
      demandSettledBySku: settledBySku,
      demandSettledAt: new Date().toISOString(),
    },
    demands: settled,
    deductedTotal,
  }
}
