import type {
  MatchMethod,
  OrderDemand,
  PILine,
  SupplierProductMapping,
} from '../types'
import { SkuAliasIndex, EMPTY_SKU_ALIAS_INDEX } from './skuAlias'
import { normalizeMatchKey, normalizeStr, stringSimilarity } from './utils'

function demandSupplierProductNo(demand: OrderDemand): string {
  if (demand.supplierProductNo?.trim()) return demand.supplierProductNo.trim()
  const fromRemark = demand.remark?.match(/供应商编号:\s*([^·;\n]+)/)?.[1]?.trim()
  return fromRemark ?? ''
}

export interface MatchCandidate {
  demandId: string
  method: MatchMethod
  confidence: number
  label: string
}

export interface LineMatchResult {
  piLineId: string
  demandId?: string
  method: MatchMethod
  confidence: number
  isAutoConfirmed: boolean
  candidates: MatchCandidate[]
}

export interface DemandLookup {
  bySku: Map<string, OrderDemand[]>
  byProductCode: Map<string, OrderDemand[]>
}

export function buildDemandLookup(
  demands: OrderDemand[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): DemandLookup {
  const bySku = new Map<string, OrderDemand[]>()
  const byProductCode = new Map<string, OrderDemand[]>()
  for (const demand of demands) {
    const keys = aliasIndex.expand(demand.sku, demand.productCode)
    for (const key of keys) {
      const skuList = bySku.get(key)
      if (skuList) {
        if (!skuList.some((d) => d.id === demand.id)) skuList.push(demand)
      } else {
        bySku.set(key, [demand])
      }
      const codeList = byProductCode.get(key)
      if (codeList) {
        if (!codeList.some((d) => d.id === demand.id)) codeList.push(demand)
      } else {
        byProductCode.set(key, [demand])
      }
    }
  }
  return { bySku, byProductCode }
}

export function matchPILineToDemands(
  piLine: PILine,
  demands: OrderDemand[],
  mappings: SupplierProductMapping[],
  supplierName: string,
  lookup?: DemandLookup,
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): LineMatchResult {
  const candidates: MatchCandidate[] = []
  const piKeys = aliasIndex.expand(piLine.sku, piLine.productCode, piLine.supplierProductNo)
  const seenDemandIds = new Set<string>()

  const pushCandidate = (demand: OrderDemand, method: MatchMethod, confidence: number, label: string) => {
    if (seenDemandIds.has(demand.id)) return
    seenDemandIds.add(demand.id)
    candidates.push({ demandId: demand.id, method, confidence, label })
  }

  for (const key of piKeys) {
    const found =
      lookup?.bySku.get(key) ??
      lookup?.byProductCode.get(key) ??
      demands.filter((d) => aliasIndex.keysIntersect([key], [d.sku, d.productCode]))
    for (const d of found) {
      const demandKeys = aliasIndex.expand(d.sku, d.productCode)
      const matchedBySku =
        normalizeMatchKey(piLine.sku) &&
        demandKeys.includes(normalizeMatchKey(piLine.sku)) &&
        aliasIndex.keysIntersect([piLine.sku], [d.sku])
      const matchedByCode =
        normalizeMatchKey(piLine.productCode) &&
        demandKeys.includes(normalizeMatchKey(piLine.productCode)) &&
        aliasIndex.keysIntersect([piLine.productCode], [d.productCode])
      const matchedByAlias =
        !matchedBySku &&
        !matchedByCode &&
        aliasIndex.keysIntersect(
          [piLine.sku, piLine.productCode, piLine.supplierProductNo],
          [d.sku, d.productCode],
        )

      if (matchedBySku) {
        pushCandidate(d, 'sku', 1, `SKU 匹配: ${d.sku}`)
      } else if (matchedByCode) {
        pushCandidate(d, 'productCode', 0.95, `产品编号匹配: ${d.productCode}`)
      } else if (matchedByAlias) {
        pushCandidate(d, 'sku', 0.98, `货号对照匹配: ${d.sku || d.productCode}`)
      }
    }
  }

  if (normalizeMatchKey(piLine.supplierProductNo)) {
    for (const d of demands) {
      const demandSupplierNo = demandSupplierProductNo(d)
      if (
        normalizeMatchKey(demandSupplierNo) &&
        normalizeMatchKey(demandSupplierNo) === normalizeMatchKey(piLine.supplierProductNo)
      ) {
        pushCandidate(d, 'productCode', 0.93, `供应商编号匹配: ${demandSupplierNo}`)
      }
    }
  }

  const history = mappings.filter(
    (m) =>
      normalizeStr(m.supplierName) === normalizeStr(supplierName) &&
      ((piLine.supplierProductNo && m.supplierProductNo === piLine.supplierProductNo) ||
        stringSimilarity(m.piProductName, piLine.productName) > 0.8),
  )
  for (const m of history) {
    const demand = demands.find(
      (d) =>
        aliasIndex.keysIntersect([m.mappedSku, m.mappedProductCode], [d.sku, d.productCode]) ||
        normalizeStr(d.sku) === normalizeStr(m.mappedSku) ||
        normalizeStr(d.productCode) === normalizeStr(m.mappedProductCode),
    )
    if (demand && !candidates.some((c) => c.demandId === demand.id)) {
      candidates.push({
        demandId: demand.id,
        method: 'history',
        confidence: 0.9,
        label: `历史绑定: ${m.mappedSku || m.mappedProductCode}`,
      })
    }
  }

  if (piLine.supplierProductNo || piLine.productName) {
    for (const d of demands) {
      if (candidates.some((c) => c.demandId === d.id)) continue
      const demandSupplierNo = demandSupplierProductNo(d)
      const supplierNoSim =
        piLine.supplierProductNo && demandSupplierNo
          ? stringSimilarity(piLine.supplierProductNo, demandSupplierNo)
          : 0
      const supplierSim =
        piLine.supplierProductNo && d.productCode
          ? stringSimilarity(piLine.supplierProductNo, d.productCode)
          : 0
      const nameSim = stringSimilarity(piLine.productName, d.productName)
      const score = Math.max(supplierNoSim, supplierSim, nameSim * 0.7)
      if (score >= 0.5) {
        candidates.push({
          demandId: d.id,
          method: 'candidate',
          confidence: score,
          label:
            supplierNoSim >= supplierSim && supplierNoSim >= nameSim * 0.7
              ? `候选: 供应商编号 ${demandSupplierNo || d.productCode} (相似度 ${(score * 100).toFixed(0)}%)`
              : `候选: ${d.sku || d.productCode} (相似度 ${(score * 100).toFixed(0)}%)`,
        })
      }
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence)

  const auto = candidates.find((c) => c.method === 'sku' || c.method === 'productCode')
  const historyMatch = candidates.find((c) => c.method === 'history')

  if (auto) {
    return {
      piLineId: piLine.id,
      demandId: auto.demandId,
      method: auto.method,
      confidence: auto.confidence,
      isAutoConfirmed: true,
      candidates,
    }
  }

  if (historyMatch) {
    return {
      piLineId: piLine.id,
      demandId: historyMatch.demandId,
      method: 'history',
      confidence: historyMatch.confidence,
      isAutoConfirmed: false,
      candidates,
    }
  }

  return {
    piLineId: piLine.id,
    demandId: undefined,
    method: candidates.length > 0 ? 'candidate' : 'none',
    confidence: candidates[0]?.confidence ?? 0,
    isAutoConfirmed: false,
    candidates,
  }
}

export interface ManualBinding {
  piLineId: string
  demandId: string
}

export function buildManualMatches(bindings: ManualBinding[]): Map<string, string> {
  return new Map(bindings.map((b) => [b.piLineId, b.demandId]))
}
