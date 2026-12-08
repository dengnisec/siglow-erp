import type { PILine, SeaShipmentLine, SkuAliasMapping, SeaShipmentMatchConfidence } from '../types'
import { normalizeMatchKey } from './utils'

const EAN_PATTERN = /^\d{10,}$/

/** 从字段中提取完整 EAN / 条码（10 位以上纯数字） */
export function extractFullEans(...values: (string | undefined)[]): string[] {
  const set = new Set<string>()
  for (const value of values) {
    const key = normalizeMatchKey(value)
    if (EAN_PATTERN.test(key)) set.add(key)
  }
  return [...set]
}

export function pickPrimaryEan(...values: (string | undefined)[]): string | null {
  const eans = extractFullEans(...values)
  if (!eans.length) return null
  return eans.sort((a, b) => b.length - a.length)[0]
}

export function isTrackingConfirmedMatch(confidence?: SeaShipmentMatchConfidence): boolean {
  return confidence === 'exact_barcode' || confidence === 'manual'
}

export interface PiLineSeaMatchClass {
  piLine: PILine
  kind: SeaShipmentMatchConfidence
}

export interface SeaLinePiMatchResult {
  confirmedPiLines: PILine[]
  candidatePiLines: PILine[]
  matchConfidence: SeaShipmentMatchConfidence
  matchWarnings: string[]
  matchedPiLineIds: string[]
  candidatePiLineIds: string[]
  matchedPiIds: string[]
}

function classifyPiLineForSeaLine(
  seaBarcode: string,
  seaArtNo: string,
  piLine: PILine,
  aliasIndex: SkuAliasIndex,
): SeaShipmentMatchConfidence {
  const seaEan = pickPrimaryEan(seaBarcode)
  const piEans = extractFullEans(piLine.sku, piLine.productCode)

  if (seaEan) {
    if (piEans.length > 0) {
      return piEans.includes(seaEan) ? 'exact_barcode' : 'none'
    }
    const piKeys = new Set(piLineExpandedKeys(piLine, aliasIndex))
    if (piKeys.has(seaEan)) return 'alias'
    return 'none'
  }

  const seaKeys = new Set(aliasIndex.expand(seaBarcode, seaArtNo))
  const digits = seaBarcode.replace(/\D/g, '')
  if (digits.length >= 6) {
    for (const key of aliasIndex.expand(digits.slice(-6))) seaKeys.add(key)
  }

  const piKeys = piLineExpandedKeys(piLine, aliasIndex)
  if (!piKeys.some((key) => seaKeys.has(key))) return 'none'

  if (piEans.length > 0) return 'alias'

  const suffix = digits.length >= 6 ? digits.slice(-6) : ''
  if (suffix && piKeys.some((key) => key === suffix || seaKeys.has(suffix))) {
    return 'suffix_candidate'
  }
  return 'alias'
}

/** 海运行 ↔ PI 行：仅 exact_barcode 写入 confirmed */
export function matchSeaLineToPiLines(
  seaBarcode: string,
  seaArtNo: string,
  allPiLines: PILine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): SeaLinePiMatchResult {
  const confirmedPiLines: PILine[] = []
  const candidatePiLines: PILine[] = []
  const matchWarnings: string[] = []
  const seaEan = pickPrimaryEan(seaBarcode)

  for (const piLine of allPiLines) {
    const kind = classifyPiLineForSeaLine(seaBarcode, seaArtNo, piLine, aliasIndex)
    if (kind === 'exact_barcode') {
      confirmedPiLines.push(piLine)
    } else if (kind === 'alias' || kind === 'suffix_candidate') {
      candidatePiLines.push(piLine)
    }
  }

  if (seaEan && candidatePiLines.length > 0) {
    matchWarnings.push(
      `海运行条码 ${seaEan} 有 ${candidatePiLines.length} 条 PI 仅货号/后6位相似匹配，需人工确认`,
    )
  }
  if (confirmedPiLines.length === 0 && candidatePiLines.length > 0) {
    matchWarnings.push('无完整条码一致匹配，候选匹配未计入跟踪')
  }

  const matchConfidence: SeaShipmentMatchConfidence =
    confirmedPiLines.length > 0
      ? 'exact_barcode'
      : candidatePiLines.length > 0
        ? candidatePiLines.some((l) =>
              classifyPiLineForSeaLine(seaBarcode, seaArtNo, l, aliasIndex) === 'suffix_candidate',
            )
          ? 'suffix_candidate'
          : 'alias'
        : 'none'

  const matchedPiLineIds = confirmedPiLines.map((l) => l.id)
  const candidatePiLineIds = candidatePiLines.map((l) => l.id)
  const matchedPiIds = [...new Set(confirmedPiLines.map((l) => l.piId))]

  return {
    confirmedPiLines,
    candidatePiLines,
    matchConfidence,
    matchWarnings,
    matchedPiLineIds,
    candidatePiLineIds,
    matchedPiIds,
  }
}

export interface AliasBarcodeConflict {
  mappingId: string
  label: string
  eans: string[]
  message: string
}

/** 检测别名组内是否绑定了多个不同完整条码 */
export function detectAliasBarcodeConflicts(mappings: SkuAliasMapping[]): AliasBarcodeConflict[] {
  const conflicts: AliasBarcodeConflict[] = []
  for (const mapping of mappings) {
    const eans = extractFullEans(
      mapping.oldSku,
      mapping.oldProductCode,
      mapping.newSku,
      mapping.newProductCode,
    )
    if (eans.length > 1) {
      conflicts.push({
        mappingId: mapping.id,
        label: formatSkuAliasLabel(mapping),
        eans,
        message: `别名组内存在多个不同条码：${eans.join('、')}，可能导致挂柜或合并错误`,
      })
    }
  }
  return conflicts
}

/** 全局检测：经别名连通的不同 EAN 不得在同一连通组 */
export function detectGlobalAliasEanConflicts(mappings: SkuAliasMapping[]): string[] {
  const parent = new Map<string, string>()
  const eanByRoot = new Map<string, Set<string>>()

  const find = (key: string): string => {
    const p = parent.get(key) ?? key
    if (p !== key) {
      const root = find(p)
      parent.set(key, root)
      return root
    }
    return key
  }

  const union = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }

  for (const mapping of mappings) {
    const keys = aliasIndexKeysFromMapping(mapping)
    for (let i = 1; i < keys.length; i++) union(keys[0], keys[i])
    const eans = extractFullEans(
      mapping.oldSku,
      mapping.oldProductCode,
      mapping.newSku,
      mapping.newProductCode,
    )
    const root = find(keys[0] ?? eans[0] ?? mapping.id)
    const bucket = eanByRoot.get(root) ?? new Set<string>()
    for (const ean of eans) bucket.add(ean)
    eanByRoot.set(root, bucket)
  }

  const warnings: string[] = []
  for (const [, eans] of eanByRoot) {
    if (eans.size > 1) {
      warnings.push(`货号别名将不同条码连通：${[...eans].join('、')}，不应自动合并或挂柜`)
    }
  }
  return warnings
}

function aliasIndexKeysFromMapping(mapping: SkuAliasMapping): string[] {
  return [mapping.oldSku, mapping.oldProductCode, mapping.newSku, mapping.newProductCode]
    .map(normalizeMatchKey)
    .filter(Boolean)
}

export function seaLineMatchesRowEan(
  line: SeaShipmentLine,
  rowEan: string | null,
): boolean {
  if (!rowEan) return false
  const lineEan = pickPrimaryEan(line.barcode)
  return lineEan === rowEan
}

export function isSeaLineEligibleForTracking(
  line: SeaShipmentLine,
  rowEan: string | null,
  piLineIds: string[],
): boolean {
  if (!piLineIds.length) return false
  if (!line.matchedPiLineIds?.some((id) => piLineIds.includes(id))) return false
  if (line.matchConfidence && !isTrackingConfirmedMatch(line.matchConfidence)) return false
  if (rowEan) return seaLineMatchesRowEan(line, rowEan)
  return line.matchConfidence === 'exact_barcode' || line.matchConfidence === 'manual'
}

/** 货号别名索引：需求老码 ↔ PI/海运新码双向扩展，用于交叉匹配 */
export class SkuAliasIndex {
  private readonly relatedKeys = new Map<string, Set<string>>()

  static build(mappings: SkuAliasMapping[]): SkuAliasIndex {
    const index = new SkuAliasIndex()
    for (const mapping of mappings) {
      index.addMapping(mapping)
    }
    return index
  }

  private addMapping(mapping: SkuAliasMapping): void {
    const oldKeys = [mapping.oldSku, mapping.oldProductCode].map(normalizeMatchKey).filter(Boolean)
    const newKeys = [mapping.newSku, mapping.newProductCode].map(normalizeMatchKey).filter(Boolean)
    if (oldKeys.length === 0 || newKeys.length === 0) return

    const group = new Set([...oldKeys, ...newKeys])
    for (const key of group) {
      const bucket = this.relatedKeys.get(key) ?? new Set<string>()
      for (const related of group) {
        if (related !== key) bucket.add(related)
      }
      this.relatedKeys.set(key, bucket)
    }
  }

  expand(...values: (string | undefined)[]): string[] {
    const keys = new Set<string>()
    for (const value of values) {
      const key = normalizeMatchKey(value)
      if (!key) continue
      keys.add(key)
      for (const related of this.relatedKeys.get(key) ?? []) {
        keys.add(related)
      }
    }
    return [...keys]
  }

  expandSet(...values: (string | undefined)[]): Set<string> {
    return new Set(this.expand(...values))
  }

  keysIntersect(
    left: (string | undefined)[],
    right: (string | undefined)[],
  ): boolean {
    const leftKeys = this.expandSet(...left)
    for (const value of right) {
      const key = normalizeMatchKey(value)
      if (!key) continue
      if (leftKeys.has(key)) return true
      for (const related of this.relatedKeys.get(key) ?? []) {
        if (leftKeys.has(related)) return true
      }
    }
    return false
  }
}

export const EMPTY_SKU_ALIAS_INDEX = SkuAliasIndex.build([])

export function collectExpandedProductKeys(
  sku: string,
  productCode: string,
  supplierProductNo?: string,
  index: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): Set<string> {
  return index.expandSet(sku, productCode, supplierProductNo)
}

export function piLineExpandedKeys(line: PILine, index: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX): string[] {
  return index.expand(line.sku, line.productCode, line.supplierProductNo)
}

export function seaShipmentLineExpandedKeys(
  line: SeaShipmentLine,
  index: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): string[] {
  const keys = index.expand(line.barcode, line.artNo)
  const digits = line.barcode.replace(/\D/g, '')
  if (digits.length >= 6) {
    const suffix = digits.slice(-6)
    for (const key of index.expand(suffix)) {
      if (!keys.includes(key)) keys.push(key)
    }
  }
  return keys
}

export function productKeysMatch(
  left: { sku?: string; productCode?: string; supplierProductNo?: string },
  right: { sku?: string; productCode?: string; supplierProductNo?: string },
  index: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): boolean {
  return index.keysIntersect(
    [left.sku, left.productCode, left.supplierProductNo],
    [right.sku, right.productCode, right.supplierProductNo],
  )
}

export function rematchSeaShipmentLineToPI(
  line: SeaShipmentLine,
  allPiLines: PILine[],
  index: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): {
  matchedPiLineIds: string[]
  matchedPiIds: string[]
  candidatePiLineIds: string[]
  matchConfidence: SeaShipmentMatchConfidence
  matchWarnings: string[]
} {
  if (line.matchConfidence === 'manual') {
    return {
      matchedPiLineIds: line.matchedPiLineIds ?? [],
      matchedPiIds: line.matchedPiIds ?? [],
      candidatePiLineIds: line.candidatePiLineIds ?? [],
      matchConfidence: 'manual',
      matchWarnings: line.matchWarnings ?? [],
    }
  }

  const result = matchSeaLineToPiLines(line.barcode, line.artNo, allPiLines, index)
  return {
    matchedPiLineIds: result.matchedPiLineIds,
    matchedPiIds: result.matchedPiIds,
    candidatePiLineIds: result.candidatePiLineIds,
    matchConfidence: result.matchConfidence,
    matchWarnings: result.matchWarnings,
  }
}

export function validateSkuAliasMapping(input: {
  oldSku: string
  oldProductCode: string
  newSku: string
  newProductCode: string
}): string | null {
  const oldKeys = [input.oldSku, input.oldProductCode].map(normalizeMatchKey).filter(Boolean)
  const newKeys = [input.newSku, input.newProductCode].map(normalizeMatchKey).filter(Boolean)
  if (oldKeys.length === 0) return '请填写老货号'
  if (newKeys.length === 0) return '请填写新货号'
  if (oldKeys.some((old) => newKeys.includes(old))) {
    return '新老货号不能相同'
  }
  return null
}

/** 单货号输入 → 同时写入 SKU 与产品编号，便于 PI / 需求 / 海运交叉匹配 */
export function toSkuAliasStorage(oldCode: string, newCode: string) {
  const old = oldCode.trim()
  const neu = newCode.trim()
  return {
    oldSku: old,
    oldProductCode: old,
    newSku: neu,
    newProductCode: neu,
  }
}

export function pickSkuAliasDisplayCode(sku: string, productCode: string): string {
  const codes = [...new Set([sku, productCode].map((s) => s.trim()).filter(Boolean))]
  if (codes.length <= 1) return codes[0] ?? ''
  return codes.join(' / ')
}

export function formatSkuAliasLabel(mapping: SkuAliasMapping): string {
  const oldPart = pickSkuAliasDisplayCode(mapping.oldSku, mapping.oldProductCode) || '—'
  const newPart = pickSkuAliasDisplayCode(mapping.newSku, mapping.newProductCode) || '—'
  return `${oldPart} → ${newPart}`
}

export function findSkuAliasByOldKeys(
  aliases: SkuAliasMapping[],
  input: { oldSku: string; oldProductCode: string },
): SkuAliasMapping | undefined {
  const oldKeys = [input.oldSku, input.oldProductCode].map(normalizeMatchKey).filter(Boolean)
  if (oldKeys.length === 0) return undefined
  return aliases.find((item) => {
    const existingOld = [item.oldSku, item.oldProductCode].map(normalizeMatchKey).filter(Boolean)
    return oldKeys.some((key) => existingOld.includes(key))
  })
}

export function trimSkuAliasInput(input: {
  oldSku: string
  oldProductCode: string
  newSku: string
  newProductCode: string
  remark?: string
}) {
  return {
    oldSku: input.oldSku.trim(),
    oldProductCode: input.oldProductCode.trim(),
    newSku: input.newSku.trim(),
    newProductCode: input.newProductCode.trim(),
    remark: input.remark?.trim(),
  }
}

export function trimSkuAliasPair(oldCode: string, newCode: string, remark?: string) {
  return trimSkuAliasInput({
    ...toSkuAliasStorage(oldCode, newCode),
    remark,
  })
}
