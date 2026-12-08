import { normalizeMatchKey } from './utils'

export type PIImportDuplicateKind = 'sku' | 'ean'

export interface PIImportDuplicateItem {
  kind: PIImportDuplicateKind
  value: string
  /** 在传入 rows 数组中的 0-based 下标 */
  rowIndexes: number[]
}

export interface PIImportDuplicateGroup {
  groupKey: string
  groupLabel: string
  items: PIImportDuplicateItem[]
}

export interface PIImportDuplicateReport {
  groups: PIImportDuplicateGroup[]
  hasDuplicates: boolean
  duplicateSkuRowIndexes: Set<number>
  duplicateEanRowIndexes: Set<number>
}

function resolveImportGroup(row: Record<string, string | number>): { key: string; label: string } {
  const sheetName = String(row._sheetName ?? '').trim()
  const piNo = String(row._piNo ?? '').trim()
  if (sheetName) {
    return { key: `sheet:${sheetName}`, label: sheetName }
  }
  if (piNo) {
    return { key: `pi:${piNo}`, label: piNo }
  }
  return { key: '__default__', label: '当前 PI' }
}

function collectSkuKeys(row: Record<string, string | number>): string[] {
  const keys = new Set<string>()
  const sku = normalizeMatchKey(String(row.sku ?? ''))
  const productCode = normalizeMatchKey(String(row.productCode ?? ''))
  if (sku) keys.add(sku)
  if (productCode) keys.add(productCode)
  return [...keys]
}

function collectEanKey(row: Record<string, string | number>): string {
  return normalizeMatchKey(String(row.supplierProductNo ?? ''))
}

function findDuplicatesInRows(rows: Record<string, string | number>[]): {
  items: PIImportDuplicateItem[]
  duplicateSkuRowIndexes: Set<number>
  duplicateEanRowIndexes: Set<number>
} {
  const skuMap = new Map<string, number[]>()
  const eanMap = new Map<string, number[]>()

  rows.forEach((row, index) => {
    for (const key of collectSkuKeys(row)) {
      const list = skuMap.get(key) ?? []
      list.push(index)
      skuMap.set(key, list)
    }
    const eanKey = collectEanKey(row)
    if (eanKey) {
      const list = eanMap.get(eanKey) ?? []
      list.push(index)
      eanMap.set(eanKey, list)
    }
  })

  const duplicateSkuRowIndexes = new Set<number>()
  const duplicateEanRowIndexes = new Set<number>()
  const items: PIImportDuplicateItem[] = []

  for (const [value, indexes] of skuMap) {
    if (indexes.length <= 1) continue
    indexes.forEach((i) => duplicateSkuRowIndexes.add(i))
    items.push({ kind: 'sku', value, rowIndexes: indexes })
  }

  for (const [value, indexes] of eanMap) {
    if (indexes.length <= 1) continue
    indexes.forEach((i) => duplicateEanRowIndexes.add(i))
    items.push({ kind: 'ean', value, rowIndexes: indexes })
  }

  items.sort((a, b) => a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value))

  return { items, duplicateSkuRowIndexes, duplicateEanRowIndexes }
}

function primaryMergeKey(row: Record<string, string | number>): string {
  const sku = normalizeMatchKey(String(row.sku ?? ''))
  if (sku) return `sku:${sku}`
  const productCode = normalizeMatchKey(String(row.productCode ?? ''))
  if (productCode) return `code:${productCode}`
  return ''
}

export interface PIMergeDuplicatesResult {
  rows: Record<string, string | number>[]
  mergedGroups: number
  removedRowIndexes: number[]
}

/** 同一 PI / Sheet 内按 SKU（或产品编号）合并重复行，数量相加 */
export function mergePIImportDuplicateRows(
  rows: Record<string, string | number>[],
): PIMergeDuplicatesResult {
  if (rows.length === 0) {
    return { rows: [], mergedGroups: 0, removedRowIndexes: [] }
  }

  const grouped = new Map<string, { indexes: number[] }>()
  rows.forEach((row, index) => {
    const { key } = resolveImportGroup(row)
    const bucket = grouped.get(key) ?? { indexes: [] }
    bucket.indexes.push(index)
    grouped.set(key, bucket)
  })

  const rowPatches = new Map<number, Record<string, string | number>>()
  const removedRowIndexes: number[] = []
  let mergedGroups = 0

  for (const bucket of grouped.values()) {
    const keyToIndexes = new Map<string, number[]>()
    for (const index of bucket.indexes) {
      const mergeKey = primaryMergeKey(rows[index]!)
      if (!mergeKey) continue
      const list = keyToIndexes.get(mergeKey) ?? []
      list.push(index)
      keyToIndexes.set(mergeKey, list)
    }

    for (const indexes of keyToIndexes.values()) {
      if (indexes.length <= 1) continue
      indexes.sort((a, b) => a - b)
      mergedGroups++

      const keeper = indexes[0]!
      let totalQty = 0
      let totalAmount = 0
      let hasAmount = false

      for (const idx of indexes) {
        totalQty += Number(rows[idx]!.quantity) || 0
        const amount = Number(rows[idx]!.amount)
        if (Number.isFinite(amount) && amount !== 0) {
          totalAmount += amount
          hasAmount = true
        }
      }

      const base = rows[keeper]!
      const unitPrice = Number(base.unitPrice)
      const patch: Record<string, string | number> = { ...base, quantity: totalQty }

      if (hasAmount) {
        patch.amount = Math.round(totalAmount * 100) / 100
      } else if (Number.isFinite(unitPrice) && unitPrice > 0) {
        patch.amount = Math.round(totalQty * unitPrice * 100) / 100
      }

      rowPatches.set(keeper, patch)
      for (let i = 1; i < indexes.length; i++) {
        removedRowIndexes.push(indexes[i]!)
      }
    }
  }

  const merged = rows
    .map((row, index) => rowPatches.get(index) ?? row)
    .filter((_, index) => !removedRowIndexes.includes(index))

  removedRowIndexes.sort((a, b) => a - b)

  return { rows: merged, mergedGroups, removedRowIndexes }
}

export function applyPIMergeToEditedRows(
  editedRows: Record<string, string | number>[],
  mergeResult: PIMergeDuplicatesResult,
  columnMapping: Record<string, string>,
  useTargetFieldsOnRow: boolean,
): Record<string, string | number>[] {
  const removeSet = new Set(mergeResult.removedRowIndexes)
  const qtyHeader = columnMapping.quantity
  const amountHeader = columnMapping.amount
  const survivors: Record<string, string | number>[] = []
  let mergedIdx = 0

  for (let i = 0; i < editedRows.length; i++) {
    if (removeSet.has(i)) continue
    const edited = { ...editedRows[i]! }
    const mapped = mergeResult.rows[mergedIdx]!
    mergedIdx++

    if (useTargetFieldsOnRow) {
      if (mapped.quantity != null) edited.quantity = mapped.quantity
      if (mapped.amount != null) edited.amount = mapped.amount
    } else {
      if (qtyHeader && mapped.quantity != null) edited[qtyHeader] = String(mapped.quantity)
      if (amountHeader && mapped.amount != null) edited[amountHeader] = String(mapped.amount)
    }
    survivors.push(edited)
  }

  return survivors
}

/** 检测 PI 导入行中重复的 SKU / EAN（按 PI / Sheet 分组） */
export function findPIImportDuplicates(
  rows: Record<string, string | number>[],
): PIImportDuplicateReport {
  const grouped = new Map<string, { label: string; rows: Record<string, string | number>[]; indexes: number[] }>()

  rows.forEach((row, index) => {
    const { key, label } = resolveImportGroup(row)
    const bucket = grouped.get(key) ?? { label, rows: [], indexes: [] }
    bucket.rows.push(row)
    bucket.indexes.push(index)
    grouped.set(key, bucket)
  })

  const groups: PIImportDuplicateGroup[] = []
  const duplicateSkuRowIndexes = new Set<number>()
  const duplicateEanRowIndexes = new Set<number>()

  for (const [groupKey, bucket] of grouped) {
    const { items, duplicateSkuRowIndexes: skuIdx, duplicateEanRowIndexes: eanIdx } =
      findDuplicatesInRows(bucket.rows)
    if (items.length === 0) continue

    for (const localIndex of skuIdx) {
      duplicateSkuRowIndexes.add(bucket.indexes[localIndex]!)
    }
    for (const localIndex of eanIdx) {
      duplicateEanRowIndexes.add(bucket.indexes[localIndex]!)
    }

    groups.push({
      groupKey,
      groupLabel: bucket.label,
      items: items.map((item) => ({
        ...item,
        rowIndexes: item.rowIndexes.map((local) => bucket.indexes[local]!),
      })),
    })
  }

  return {
    groups,
    hasDuplicates: groups.length > 0,
    duplicateSkuRowIndexes,
    duplicateEanRowIndexes,
  }
}

export function formatPIImportDuplicateSummary(report: PIImportDuplicateReport, maxItems = 6): string {
  if (!report.hasDuplicates) return ''

  const lines: string[] = ['检测到以下重复项，请核对后再导入：']
  let shown = 0

  for (const group of report.groups) {
    const prefix = report.groups.length > 1 ? `[${group.groupLabel}] ` : ''
    for (const item of group.items) {
      if (shown >= maxItems) break
      const rows = item.rowIndexes.map((i) => i + 1).join('、')
      const label = item.kind === 'sku' ? 'SKU' : 'EAN'
      lines.push(`${prefix}${label}「${item.value}」重复出现在第 ${rows} 行`)
      shown++
    }
  }

  const total = report.groups.reduce((n, g) => n + g.items.length, 0)
  if (total > maxItems) {
    lines.push(`… 另有 ${total - maxItems} 处重复未列出`)
  }

  return lines.join('\n')
}

export function confirmPIImportDespiteDuplicates(report: PIImportDuplicateReport): boolean {
  if (!report.hasDuplicates) return true
  const summary = formatPIImportDuplicateSummary(report, 8)
  return window.confirm(
    `${summary}\n\n可选择「合并重复行（数量相加）」自动合并；若重复是误填，请返回修改；确认无误仍可继续导入。`,
  )
}

export function isDuplicateImportCell(
  report: PIImportDuplicateReport | null | undefined,
  rowIndex: number,
  field: string,
): boolean {
  if (!report?.hasDuplicates) return false
  if (field === 'sku' || field === 'productCode') {
    return report.duplicateSkuRowIndexes.has(rowIndex)
  }
  if (field === 'supplierProductNo') {
    return report.duplicateEanRowIndexes.has(rowIndex)
  }
  return false
}
