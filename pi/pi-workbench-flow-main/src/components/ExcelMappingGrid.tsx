import { useMemo } from 'react'
import { headersFromGridRow } from '../lib/excel'
import { FIELD_LABELS } from '../lib/importConverters'

const FIELD_COLORS = [
  'bg-indigo-100 ring-indigo-400',
  'bg-sky-100 ring-sky-400',
  'bg-emerald-100 ring-emerald-400',
  'bg-amber-100 ring-amber-400',
  'bg-violet-100 ring-violet-400',
  'bg-rose-100 ring-rose-400',
  'bg-teal-100 ring-teal-400',
  'bg-orange-100 ring-orange-400',
]

interface ExcelMappingGridProps {
  grid: string[][]
  headerRowIndex: number
  skipRowsAfterHeader: number
  skipLeadingRows: number
  targetFields: readonly string[]
  columnMapping: Record<string, string>
  fieldSheetMapping: Record<string, string>
  availableSheets: string[]
  previewSheetName: string
  activeField: string | null
  onActiveFieldChange: (field: string) => void
  onPreviewSheetChange: (sheetName: string) => void
  onFieldSheetChange: (field: string, sheetName: string) => void
  onHeaderRowChange: (rowIndex: number) => void
  onColumnMap: (colIndex: number, headerName: string, field: string) => void
  onColumnUnmap?: (field: string) => void
  totalRowCount?: number
}

export function ExcelMappingGrid({
  grid,
  headerRowIndex,
  skipRowsAfterHeader,
  skipLeadingRows,
  targetFields,
  columnMapping,
  fieldSheetMapping,
  availableSheets,
  previewSheetName,
  activeField,
  onActiveFieldChange,
  onPreviewSheetChange,
  onFieldSheetChange,
  onHeaderRowChange,
  onColumnMap,
  onColumnUnmap,
  totalRowCount,
}: ExcelMappingGridProps) {
  const multiSheet = availableSheets.length > 1
  const colCount = useMemo(() => grid.reduce((max, row) => Math.max(max, row.length), 0), [grid])
  const headerNames = useMemo(() => {
    const row = grid[headerRowIndex] ?? []
    const padded = Array.from({ length: colCount }, (_, i) => row[i] ?? '')
    return headersFromGridRow(padded)
  }, [grid, headerRowIndex, colCount])

  const fieldColorMap = useMemo(() => {
    const map = new Map<string, string>()
    targetFields.forEach((field, i) => {
      map.set(field, FIELD_COLORS[i % FIELD_COLORS.length])
    })
    return map
  }, [targetFields])

  const columnFieldMap = useMemo(() => {
    const map = new Map<number, string>()
    for (const [field, header] of Object.entries(columnMapping)) {
      if (!header) continue
      if (fieldSheetMapping[field] && fieldSheetMapping[field] !== previewSheetName) continue
      const colIndex = headerNames.indexOf(header)
      if (colIndex >= 0) map.set(colIndex, field)
    }
    return map
  }, [columnMapping, fieldSheetMapping, headerNames, previewSheetName])

  const dataStartRow = headerRowIndex + 1 + skipRowsAfterHeader

  const pickFieldForColumnClick = (): string | null => {
    if (activeField) return activeField
    const forPreview = targetFields.find(
      (f) =>
        !columnMapping[f] &&
        (!fieldSheetMapping[f] || fieldSheetMapping[f] === previewSheetName),
    )
    if (forPreview) return forPreview
    return targetFields.find((f) => !columnMapping[f]) ?? null
  }

  const handleColumnClick = (colIndex: number) => {
    const field = pickFieldForColumnClick()
    if (!field) return
    if (activeField !== field) onActiveFieldChange(field)
    onColumnMap(colIndex, headerNames[colIndex] ?? `Column${colIndex + 1}`, field)
  }

  const canClickColumn = Boolean(pickFieldForColumnClick())

  if (grid.length === 0) {
    return <p className="text-sm text-slate-500">暂无 Excel 数据</p>
  }

  return (
    <div className="flex min-h-0 flex-col gap-3 lg:flex-row">
      <div className="shrink-0 space-y-2 lg:w-60">
        <p className="text-xs font-medium text-slate-600">
          系统字段（可选；不需要的字段可点「未匹配」）
        </p>
        <div className="max-h-[min(420px,50vh)] space-y-1 overflow-y-auto rounded border border-slate-200 p-2">
          {targetFields.map((field) => {
            const mapped = columnMapping[field]
            const fieldSheet = fieldSheetMapping[field] ?? previewSheetName
            const active = activeField === field
            const onOtherSheet = multiSheet && mapped && fieldSheet !== previewSheetName
            return (
              <div
                key={field}
                className={`rounded-lg border px-2 py-1.5 text-xs transition ${
                  active
                    ? 'border-indigo-400 bg-indigo-50 ring-1 ring-indigo-300'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onActiveFieldChange(field)}
                  className="flex w-full flex-col text-left"
                >
                  <span className="font-medium text-slate-800">{FIELD_LABELS[field] ?? field}</span>
                  <span className={`truncate ${onOtherSheet ? 'text-amber-700' : 'text-slate-500'}`}>
                    {mapped ? `${fieldSheet} · ${mapped}` : '— 未匹配 —'}
                  </span>
                </button>
                {mapped && onColumnUnmap ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onColumnUnmap(field)
                    }}
                    className="mt-1 text-[11px] text-indigo-600 hover:underline"
                  >
                    未匹配
                  </button>
                ) : null}
                {multiSheet && (
                  <label className="mt-1 flex items-center gap-1 text-[11px] text-slate-500">
                    <span className="shrink-0">Sheet</span>
                    <select
                      value={fieldSheet}
                      onChange={(e) => onFieldSheetChange(field, e.target.value)}
                      className="min-w-0 flex-1 rounded border border-slate-200 px-1 py-0.5 text-[11px]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {availableSheets.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div className="min-w-0 flex-1">
        {multiSheet && (
          <div className="mb-2 flex flex-wrap gap-1">
            {availableSheets.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => onPreviewSheetChange(name)}
                className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                  previewSheetName === name
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {name}
              </button>
            ))}
          </div>
        )}

        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
          {multiSheet && (
            <span>
              当前预览: <strong>{previewSheetName}</strong>
            </span>
          )}
          {activeField && (
            <span className="text-indigo-700">
              正在匹配: {FIELD_LABELS[activeField] ?? activeField}
              {multiSheet && ` · ${previewSheetName}`}
            </span>
          )}
          {!activeField && canClickColumn && (
            <span className="text-indigo-700">点击列头将自动匹配下一个未映射字段</span>
          )}
          {activeField &&
            multiSheet &&
            fieldSheetMapping[activeField] &&
            fieldSheetMapping[activeField] !== previewSheetName &&
            columnMapping[activeField] && (
              <span className="text-amber-700">
                该字段已匹配到「{fieldSheetMapping[activeField]}」，点击列头将改绑到当前 Sheet
              </span>
            )}
          {totalRowCount != null && totalRowCount > grid.length && (
            <span className="text-amber-700">共 {totalRowCount} 行，可滚动查看</span>
          )}
          <span className="rounded bg-slate-200 px-1.5 py-0.5">灰色 = 跳过</span>
          <span className="rounded bg-amber-100 px-1.5 py-0.5">黄色 = 表头</span>
        </div>

        <div className="max-h-[min(480px,55vh)] overflow-auto rounded border border-slate-300">
          <table className="min-w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-white shadow-sm">
              <tr>
                <th className="sticky left-0 z-20 min-w-[3rem] border border-slate-200 bg-slate-100 px-1 py-1 text-center font-medium text-slate-600">
                  行
                </th>
                {Array.from({ length: colCount }, (_, colIndex) => {
                  const field = columnFieldMap.get(colIndex)
                  const color = field ? fieldColorMap.get(field) : ''
                  return (
                    <th
                      key={colIndex}
                      className={`max-w-[140px] border border-slate-200 px-1 py-1 text-left font-medium transition ${
                        field ? `ring-2 ring-inset ${color}` : 'bg-slate-50'
                      } ${canClickColumn ? 'cursor-pointer hover:bg-indigo-50 hover:ring-2 hover:ring-indigo-300' : ''}`}
                      title={
                        canClickColumn
                          ? activeField
                            ? `点击匹配到「${FIELD_LABELS[activeField] ?? activeField}」`
                            : '点击自动匹配下一个未映射字段'
                          : '所有字段已匹配'
                      }
                      onClick={() => {
                        if (!canClickColumn) return
                        handleColumnClick(colIndex)
                      }}
                    >
                      <div className="truncate">{headerNames[colIndex]}</div>
                      {field && (
                        <div className="truncate text-[10px] font-normal text-indigo-700">
                          → {FIELD_LABELS[field]}
                        </div>
                      )}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {grid.map((row, rowIndex) => {
                const isLeadingSkip = rowIndex < skipLeadingRows
                const isBeforeHeader = rowIndex < headerRowIndex
                const isHeader = rowIndex === headerRowIndex
                const isAfterHeaderSkip =
                  rowIndex > headerRowIndex && rowIndex < dataStartRow
                const skipped = isLeadingSkip || isBeforeHeader || isAfterHeaderSkip
                const isData = rowIndex >= dataStartRow

                return (
                  <tr
                    key={rowIndex}
                    className={
                      isHeader
                        ? 'bg-amber-50'
                        : skipped
                          ? 'bg-slate-100 text-slate-400'
                          : isData
                            ? 'bg-white'
                            : ''
                    }
                  >
                    <td
                      className={`sticky left-0 z-[1] cursor-pointer border border-slate-200 px-1 py-0.5 text-center font-mono text-[11px] ${
                        isHeader
                          ? 'bg-amber-100 font-semibold text-amber-900'
                          : skipped
                            ? 'bg-slate-200 text-slate-500'
                            : 'bg-slate-50 text-slate-600 hover:bg-indigo-100'
                      }`}
                      title="点击设为表头行"
                      onClick={() => onHeaderRowChange(rowIndex)}
                    >
                      {rowIndex + 1}
                      {isHeader && <span className="block text-[9px]">表头</span>}
                    </td>
                    {Array.from({ length: colCount }, (_, colIndex) => {
                      const field = columnFieldMap.get(colIndex)
                      const color = field ? fieldColorMap.get(field) : ''
                      const cell = row[colIndex] ?? ''
                      const isHeaderCol = rowIndex === headerRowIndex

                      return (
                        <td
                          key={colIndex}
                          className={`max-w-[140px] truncate border border-slate-200 px-1 py-0.5 ${
                            isHeaderCol && field ? `ring-1 ring-inset ${color}` : ''
                          } ${isHeaderCol && canClickColumn ? 'cursor-pointer hover:bg-indigo-100' : ''}`}
                          title={cell}
                          onClick={isHeaderCol && canClickColumn ? () => handleColumnClick(colIndex) : undefined}
                        >
                          {cell || '\u00a0'}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
