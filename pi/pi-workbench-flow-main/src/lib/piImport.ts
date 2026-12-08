/** 按 Sheet / PI 号将导入行拆分为多个独立 PI */
export function groupRowsForPIImport(
  rows: Record<string, string | number>[],
  sheetSegmentMap?: Record<string, string>,
): { piNo: string; sheetName?: string; rows: Record<string, string | number>[] }[] {
  const groups = new Map<
    string,
    { piNo: string; sheetName?: string; rows: Record<string, string | number>[] }
  >()

  for (const row of rows) {
    const sheetName = row._sheetName ? String(row._sheetName) : ''
    const piNo =
      String(row._piNo ?? '').trim() ||
      (sheetName && sheetSegmentMap?.[sheetName]?.trim()) ||
      sheetName ||
      '未命名 PI'
    const key = sheetName || piNo

    if (!groups.has(key)) {
      groups.set(key, { piNo, sheetName: sheetName || undefined, rows: [] })
    }
    groups.get(key)!.rows.push(row)
  }

  return Array.from(groups.values())
}

export function isEmptyDraftPI(header: { piNo: string; fileName: string }, lineCount: number): boolean {
  return lineCount === 0 && !header.piNo.trim() && !header.fileName.trim()
}

/** 不含空草稿的有效 PI 数量（用于界面统计） */
export function countEffectivePiHeaders(
  piHeaders: { id: string; piNo: string; fileName: string }[],
  piLineCounts: Record<string, number>,
): number {
  return piHeaders.filter((header) => !isEmptyDraftPI(header, piLineCounts[header.id] ?? 0)).length
}
