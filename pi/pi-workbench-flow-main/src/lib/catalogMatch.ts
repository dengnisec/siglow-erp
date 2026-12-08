import type { InventoryItem, OrderDemand, PILine, ProductMaster } from '../types'
import { normalizeMatchKey } from './utils'

export interface CatalogEntry {
  sku: string
  productCode: string
  productName: string
  supplierProductNo: string
  source: 'product' | 'demand' | 'inventory' | 'pi'
  sourceId: string
  rowNo?: number
}

export interface CatalogIndex {
  byKey: Map<string, CatalogEntry>
  entries: CatalogEntry[]
}

export function buildCatalogIndex(
  products: ProductMaster[],
  demands: OrderDemand[],
  inventory: InventoryItem[],
): CatalogIndex {
  const byKey = new Map<string, CatalogEntry>()
  const seen = new Set<CatalogEntry>()

  const add = (entry: CatalogEntry) => {
    seen.add(entry)
    for (const raw of [entry.sku, entry.productCode]) {
      const key = normalizeMatchKey(raw)
      if (key && !byKey.has(key)) byKey.set(key, entry)
    }
  }

  for (const p of products) {
    add({
      sku: p.sku,
      productCode: p.productCode,
      productName: p.productName,
      supplierProductNo: p.supplierProductNo,
      source: 'product',
      sourceId: p.id,
    })
  }
  for (const d of demands) {
    add({
      sku: d.sku,
      productCode: d.productCode,
      productName: d.productName,
      supplierProductNo: '',
      source: 'demand',
      sourceId: d.id,
    })
  }
  for (const inv of inventory) {
    add({
      sku: inv.sku,
      productCode: inv.productCode,
      productName: inv.productName,
      supplierProductNo: '',
      source: 'inventory',
      sourceId: inv.id,
    })
  }

  return { byKey, entries: Array.from(seen) }
}

/** 仅用当前 PI 明细行构建匹配索引（图片导入 PI 模式） */
export function buildPILineCatalogIndex(lines: PILine[]): CatalogIndex {
  const byKey = new Map<string, CatalogEntry>()
  const entries: CatalogEntry[] = []

  for (const line of lines) {
    const entry: CatalogEntry = {
      sku: line.sku,
      productCode: line.productCode,
      productName: line.productName,
      supplierProductNo: line.supplierProductNo,
      source: 'pi',
      sourceId: line.id,
      rowNo: line.rowNo,
    }
    entries.push(entry)
    for (const raw of [entry.sku, entry.productCode]) {
      const key = normalizeMatchKey(raw)
      if (key && !byKey.has(key)) byKey.set(key, entry)
    }
  }

  return { byKey, entries }
}

function findEntryByIdentifier(identifier: string, index: CatalogIndex): CatalogEntry | undefined {
  const norm = normalizeMatchKey(identifier)
  if (!norm) return undefined

  const direct = index.byKey.get(norm)
  if (direct) return direct

  return index.entries.find((entry) => {
    const skuKey = normalizeMatchKey(entry.sku)
    const codeKey = normalizeMatchKey(entry.productCode)
    return skuKey === norm || codeKey === norm
  })
}

/** 用图片文件名（无扩展名）匹配 PI / 产品明细的 SKU 或产品编号 */
export function lookupCatalogByFilenameStem(
  stem: string,
  index: CatalogIndex,
): CatalogMatchResult | null {
  const fileName = stem.includes('.') ? stem : `${stem}.jpg`
  const inferred = inferFromFilename(fileName, index)
  if (inferred) {
    const status = inferred.matchBy === 'sku' ? 'sku_matched' : 'code_matched'
    const value = inferred.matchBy === 'sku' ? inferred.sku : inferred.productCode
    return toMatchResult(
      inferred.entry,
      status,
      `文件名匹配 [${sourceLabel(inferred.entry.source)}]: ${value}`,
    )
  }

  const entry = findEntryByIdentifier(stem, index)
  if (!entry) return null

  const norm = normalizeMatchKey(stem)
  const matchedBySku = normalizeMatchKey(entry.sku) === norm
  return toMatchResult(
    entry,
    matchedBySku ? 'sku_matched' : 'code_matched',
    matchedBySku
      ? `文件名匹配 SKU [${sourceLabel(entry.source)}]: ${entry.sku}`
      : `文件名匹配产品编号 [${sourceLabel(entry.source)}]: ${entry.productCode}`,
  )
}

/** PI 图片导入：全部 PI 明细优先（当前 PI 同键优先），再补充产品明细 */
export function buildPIImageImportCatalog(
  products: ProductMaster[],
  piLines: PILine[],
  preferredPiId?: string,
): CatalogIndex {
  const orderedLines = preferredPiId
    ? [
        ...piLines.filter((line) => line.piId === preferredPiId),
        ...piLines.filter((line) => line.piId !== preferredPiId),
      ]
    : piLines
  const piIndex = buildPILineCatalogIndex(orderedLines)
  const byKey = new Map(piIndex.byKey)
  const entries: CatalogEntry[] = [...piIndex.entries]
  const seenProducts = new Set<string>()

  for (const product of products) {
    const entry: CatalogEntry = {
      sku: product.sku,
      productCode: product.productCode,
      productName: product.productName,
      supplierProductNo: product.supplierProductNo,
      source: 'product',
      sourceId: product.id,
    }
    let linked = false
    for (const raw of [entry.sku, entry.productCode]) {
      const key = normalizeMatchKey(raw)
      if (key && !byKey.has(key)) {
        byKey.set(key, entry)
        linked = true
      }
    }
    if (linked && !seenProducts.has(product.id)) {
      seenProducts.add(product.id)
      entries.push(entry)
    }
  }

  return { byKey, entries }
}

export function buildCatalog(
  products: ProductMaster[],
  demands: OrderDemand[],
  inventory: InventoryItem[],
): CatalogEntry[] {
  return buildCatalogIndex(products, demands, inventory).entries
}

export interface FilenameMatchResult {
  sku: string
  productCode: string
  productName: string
  supplierProductNo: string
  entry: CatalogEntry
  matchBy: 'sku' | 'productCode'
  label: string
}

export function inferFromFilename(fileName: string, index: CatalogIndex): FilenameMatchResult | null {
  const baseName = fileName.replace(/\.[^.]+$/, '').trim()
  const normalized = normalizeMatchKey(baseName)
  if (!normalized) return null

  const exact = index.byKey.get(normalized)
  if (exact) {
    const matchBy = normalizeMatchKey(exact.sku) === normalized ? 'sku' : 'productCode'
    const label = matchBy === 'sku' ? `文件名匹配 SKU: ${exact.sku}` : `文件名匹配产品编号: ${exact.productCode}`
    return buildResult(exact, matchBy, label)
  }

  for (const token of baseName.split(/[-_\s.]+/).filter(Boolean)) {
    const entry = index.byKey.get(normalizeMatchKey(token))
    if (entry) {
      const matchBy = normalizeMatchKey(entry.sku) === normalizeMatchKey(token) ? 'sku' : 'productCode'
      const label =
        matchBy === 'sku' ? `文件名分段匹配 SKU: ${entry.sku}` : `文件名分段匹配产品编号: ${entry.productCode}`
      return buildResult(entry, matchBy, label)
    }
  }

  for (const entry of index.entries) {
    const skuNorm = normalizeMatchKey(entry.sku)
    if (skuNorm.length >= 3 && normalized.includes(skuNorm)) {
      return buildResult(entry, 'sku', `文件名含 SKU: ${entry.sku}`)
    }
    const codeNorm = normalizeMatchKey(entry.productCode)
    if (codeNorm.length >= 3 && normalized.includes(codeNorm)) {
      return buildResult(entry, 'productCode', `文件名含产品编号: ${entry.productCode}`)
    }
  }

  return null
}

function buildResult(entry: CatalogEntry, matchBy: 'sku' | 'productCode', label: string): FilenameMatchResult {
  return {
    sku: entry.sku,
    productCode: entry.productCode,
    productName: entry.productName,
    supplierProductNo: entry.supplierProductNo,
    entry,
    matchBy,
    label,
  }
}

export interface CatalogMatchResult {
  matchStatus: 'sku_matched' | 'code_matched' | 'unmatched' | 'pending'
  matchLabel: string
  sku: string
  productCode: string
  productName: string
  supplierProductNo: string
  matchedProductId?: string
  matchedDemandId?: string
  matchedInventoryId?: string
  matchedPILineId?: string
  matchSource?: CatalogEntry['source']
}

export function matchToCatalog(sku: string, productCode: string, index: CatalogIndex): CatalogMatchResult {
  const skuNorm = normalizeMatchKey(sku)
  const codeNorm = normalizeMatchKey(productCode)
  const empty = { sku, productCode, productName: '', supplierProductNo: '' }

  if (skuNorm) {
    const entry = findEntryByIdentifier(sku, index)
    if (entry) {
      const bySku = normalizeMatchKey(entry.sku) === skuNorm
      return toMatchResult(
        entry,
        bySku ? 'sku_matched' : 'code_matched',
        bySku
          ? `SKU 匹配 [${sourceLabel(entry.source)}]: ${entry.sku}`
          : `产品编号匹配 [${sourceLabel(entry.source)}]: ${entry.productCode}`,
      )
    }
  }

  if (codeNorm && codeNorm !== skuNorm) {
    const entry = findEntryByIdentifier(productCode, index)
    if (entry) {
      const byCode = normalizeMatchKey(entry.productCode) === codeNorm
      return toMatchResult(
        entry,
        byCode ? 'code_matched' : 'sku_matched',
        byCode
          ? `产品编号匹配 [${sourceLabel(entry.source)}]: ${entry.productCode}`
          : `SKU 匹配 [${sourceLabel(entry.source)}]: ${entry.sku}`,
      )
    }
  }

  if (!skuNorm && !codeNorm) {
    return { ...empty, matchStatus: 'pending', matchLabel: '未识别 SKU / 产品编号，请手动选择或修改文件名' }
  }

  return { ...empty, matchStatus: 'unmatched', matchLabel: '未匹配到已导入数据，请核对 SKU / 产品编号' }
}

function sourceLabel(source: CatalogEntry['source']): string {
  if (source === 'product') return '产品明细'
  if (source === 'demand') return '下单需求'
  if (source === 'inventory') return '库存清单'
  return 'PI 明细'
}

function toMatchResult(
  entry: CatalogEntry,
  status: 'sku_matched' | 'code_matched',
  label: string,
): CatalogMatchResult {
  return {
    matchStatus: status,
    matchLabel: label,
    sku: entry.sku,
    productCode: entry.productCode,
    productName: entry.productName,
    supplierProductNo: entry.supplierProductNo,
    matchSource: entry.source,
    matchedProductId: entry.source === 'product' ? entry.sourceId : undefined,
    matchedDemandId: entry.source === 'demand' ? entry.sourceId : undefined,
    matchedInventoryId: entry.source === 'inventory' ? entry.sourceId : undefined,
    matchedPILineId: entry.source === 'pi' ? entry.sourceId : undefined,
  }
}

export function catalogSize(products: ProductMaster[], demands: OrderDemand[], inventory: InventoryItem[]): number {
  return buildCatalogIndex(products, demands, inventory).byKey.size
}

export function piCatalogSize(lines: PILine[]): number {
  return buildPILineCatalogIndex(lines).byKey.size
}

export function piImageImportCatalogSize(
  products: ProductMaster[],
  lines: PILine[],
  preferredPiId?: string,
): number {
  return buildPIImageImportCatalog(products, lines, preferredPiId).byKey.size
}
