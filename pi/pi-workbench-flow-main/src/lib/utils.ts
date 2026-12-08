export function normalizeStr(s?: string): string {
  return (s ?? '').trim().toLowerCase()
}

/** SKU / 产品编号匹配键：去空格、小写、Excel 数值尾 .0 */
export function normalizeMatchKey(s?: string | number): string {
  if (s === null || s === undefined) return ''
  let t = String(s).trim().toLowerCase().replace(/\s+/g, '')
  if (/^\d+\.0+$/.test(t)) t = t.replace(/\.0+$/, '')
  return t
}

/** 判断两条记录的 SKU / 产品编号是否交叉匹配 */
export function matchesSkuOrCode(
  sku: string,
  productCode: string,
  item: { sku?: string; productCode?: string },
): boolean {
  const keys = new Set(
    [sku, productCode].map(normalizeMatchKey).filter((key) => key.length > 0),
  )
  if (keys.size === 0) return false
  const itemKeys = [item.sku, item.productCode].map(normalizeMatchKey).filter(Boolean)
  return itemKeys.some((key) => keys.has(key))
}

export function stringSimilarity(a?: string, b?: string): number {
  const s1 = normalizeStr(a)
  const s2 = normalizeStr(b)
  if (!s1 || !s2) return 0
  if (s1 === s2) return 1

  const longer = s1.length >= s2.length ? s1 : s2
  const shorter = s1.length >= s2.length ? s2 : s1
  if (longer.includes(shorter)) return 0.85

  const matrix: number[][] = []
  for (let i = 0; i <= shorter.length; i++) matrix[i] = [i]
  for (let j = 0; j <= longer.length; j++) matrix[0][j] = j

  for (let i = 1; i <= shorter.length; i++) {
    for (let j = 1; j <= longer.length; j++) {
      const cost = shorter[i - 1] === longer[j - 1] ? 0 : 1
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost,
      )
    }
  }

  const dist = matrix[shorter.length][longer.length]
  return 1 - dist / longer.length
}

export function parseDate(value?: string): Date | null {
  if (!value?.trim()) return null
  const d = new Date(value)
  return isNaN(d.getTime()) ? null : d
}
