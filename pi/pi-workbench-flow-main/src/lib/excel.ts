import * as XLSX from 'xlsx'
import type { ImportPreviewRow } from '../types'
import type { ExcelImportMode } from './importModes'
import {
  detectStructuredHeaderRow,
  structuredDataStartOffset,
} from './structuredExcelImport'

export interface ExcelSheetInfo {
  name: string
  headers: string[]
  rows: ImportPreviewRow[]
  rowCount: number
}

/** 轻量 Sheet 元数据，用于 Sheet 选择步骤，避免一次性加载全部行数据 */
export interface ExcelSheetMeta {
  name: string
  headers: string[]
  rowCount: number
  /** 前几行样本，用于命名列推导 */
  sampleRows: ImportPreviewRow[]
}

export const PREVIEW_ROW_LIMIT = 100
export const LARGE_IMPORT_ROW_WARN = 2000

/** 表头行与数据起始行配置（行号均为 Sheet 内 0-based） */
export interface ExcelParseRowOptions {
  headerRowIndex: number
  /** 表头行之后、数据开始之前再跳过的行数 */
  skipRowsAfterHeader?: number
  /** 跳过整行均为空的数据行 */
  skipBlankDataRows?: boolean
  /** 第 3、4 列（Column3 / Column4）均为空时跳过（默认开启） */
  skipEmptyColumn3And4?: boolean
}

function cellTextFromSheet(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell) return ''
  if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10)
  return String(cell.v ?? cell.w ?? '').trim()
}

/** 读取 Sheet 原始网格（用于字段映射界面展示） */
export function readSheetRawGrid(
  ws: XLSX.WorkSheet,
  options?: { maxRows?: number },
): { grid: string[][]; rowCount: number; colCount: number } {
  const ref = ws['!ref']
  if (!ref) return { grid: [], rowCount: 0, colCount: 0 }

  const range = XLSX.utils.decode_range(ref)
  const totalRows = range.e.r - range.s.r + 1
  const colCount = range.e.c - range.s.c + 1
  const maxRows = options?.maxRows ?? totalRows
  const endRow = Math.min(range.e.r, range.s.r + maxRows - 1)

  const grid: string[][] = []
  for (let r = range.s.r; r <= endRow; r++) {
    const row: string[] = []
    for (let c = range.s.c; c <= range.e.c; c++) {
      row.push(cellTextFromSheet(ws, r, c))
    }
    grid.push(row)
  }

  return { grid, rowCount: totalRows, colCount }
}

/** 统计 Sheet 顶部连续空白行数 */
export function countLeadingBlankRows(grid: string[][]): number {
  let n = 0
  for (const row of grid) {
    if (row.some((cell) => cell.trim())) break
    n++
  }
  return n
}

/** 从表头行生成列名（重复列名自动加序号） */
export function headersFromGridRow(cells: string[]): string[] {
  const seen = new Map<string, number>()
  return cells.map((cell, i) => {
    let text = cell.trim() || `Column${i + 1}`
    const count = seen.get(text) ?? 0
    seen.set(text, count + 1)
    if (count > 0) text = `${text} (${i + 1})`
    return text
  })
}

/** 第 3、4 列（索引 2、3，即 Column3 / Column4）是否均为空 */
export function isEmptyColumn3And4Row(preview: ImportPreviewRow, headers: string[]): boolean {
  if (headers.length < 4) return false
  const v3 = String(preview[headers[2]] ?? '').trim()
  const v4 = String(preview[headers[3]] ?? '').trim()
  return !v3 && !v4
}

export function parseSheetWithRowOptions(
  ws: XLSX.WorkSheet,
  options: ExcelParseRowOptions,
): { headers: string[]; rows: ImportPreviewRow[] } {
  const ref = ws['!ref']
  if (!ref) return { headers: [], rows: [] }

  const range = XLSX.utils.decode_range(ref)
  const headerRow = options.headerRowIndex
  if (headerRow < range.s.r || headerRow > range.e.r) {
    return { headers: [], rows: [] }
  }

  const headerCells: string[] = []
  for (let c = range.s.c; c <= range.e.c; c++) {
    headerCells.push(cellTextFromSheet(ws, headerRow, c))
  }
  const headers = headersFromGridRow(headerCells)

  const skipAfter = options.skipRowsAfterHeader ?? 0
  const dataStart = headerRow + 1 + skipAfter
  const skipBlank = options.skipBlankDataRows !== false
  const skipCol34 = options.skipEmptyColumn3And4 !== false
  const rows: ImportPreviewRow[] = []

  for (let r = dataStart; r <= range.e.r; r++) {
    const preview: ImportPreviewRow = { _rowIndex: r - headerRow }
    let hasValue = false
    for (let ci = 0; ci < headers.length; ci++) {
      const c = range.s.c + ci
      const value = cellTextFromSheet(ws, r, c)
      preview[headers[ci]] = value
      if (value.trim()) hasValue = true
    }
    if (skipCol34 && isEmptyColumn3And4Row(preview, headers)) continue
    if (!skipBlank || hasValue) rows.push(preview)
  }

  return { headers, rows }
}

function defaultRowOptionsForMode(
  ws: XLSX.WorkSheet,
  importMode?: ExcelImportMode,
): ExcelParseRowOptions {
  if (
    importMode &&
    importMode !== 'product' &&
    importMode !== 'inventory' &&
    importMode !== 'demand' &&
    importMode !== 'pi'
  ) {
    const headerRow = detectStructuredHeaderRow(ws, importMode)
    if (headerRow != null) {
      return {
        headerRowIndex: headerRow,
        skipRowsAfterHeader: structuredDataStartOffset(importMode) - 1,
      }
    }
  }

  const { grid } = readSheetRawGrid(ws, { maxRows: 30 })
  const leadingBlank = countLeadingBlankRows(grid)
  return {
    headerRowIndex: leadingBlank,
    skipRowsAfterHeader: 0,
  }
}

type SheetLike = {
  name: string
  headers: string[]
  rows?: ImportPreviewRow[]
  sampleRows?: ImportPreviewRow[]
}

function sheetRows(sheet: SheetLike): ImportPreviewRow[] {
  return sheet.rows?.length ? sheet.rows : (sheet.sampleRows ?? [])
}

function readHeaderRow(sheet: XLSX.WorkSheet): string[] {
  const ref = sheet['!ref']
  if (!ref) return []

  const range = XLSX.utils.decode_range(ref)
  const headers: string[] = []
  for (let c = range.s.c; c <= range.e.c; c++) {
    const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r, c })]
    const value = cell?.v != null ? String(cell.v).trim() : ''
    headers.push(value || `Column${c + 1}`)
  }
  return headers
}

function readSampleRows(
  sheet: XLSX.WorkSheet,
  headers: string[],
  maxRows: number,
): ImportPreviewRow[] {
  const ref = sheet['!ref']
  if (!ref || headers.length === 0) return []

  const range = XLSX.utils.decode_range(ref)
  const startRow = range.s.r + 1
  const endRow = Math.min(range.e.r, startRow + maxRows - 1)
  const rows: ImportPreviewRow[] = []

  for (let r = startRow; r <= endRow; r++) {
    const preview: ImportPreviewRow = { _rowIndex: r - range.s.r }
    let hasValue = false
    for (let ci = 0; ci < headers.length; ci++) {
      const c = range.s.c + ci
      const cell = sheet[XLSX.utils.encode_cell({ r, c })]
      const value = cell?.v != null ? String(cell.v) : ''
      preview[headers[ci]] = value
      if (value.trim()) hasValue = true
    }
    if (hasValue) rows.push(preview)
  }

  return rows
}

function getSheetMeta(name: string, sheet: XLSX.WorkSheet): ExcelSheetMeta {
  const ref = sheet['!ref']
  if (!ref) {
    return { name, headers: [], rowCount: 0, sampleRows: [] }
  }

  const range = XLSX.utils.decode_range(ref)
  const headers = readHeaderRow(sheet)
  const rowCount = Math.max(0, range.e.r - range.s.r)
  const sampleRows = readSampleRows(sheet, headers, 8)

  return { name, headers, rowCount, sampleRows }
}

function readWorkbook(buffer: ArrayBuffer): XLSX.WorkBook {
  return XLSX.read(buffer, { type: 'array', cellDates: true })
}

/** 仅解析 Sheet 元数据，不加载全部行 — 降低大文件内存占用 */
export async function parseExcelWorkbookMeta(file: File): Promise<{
  buffer: ArrayBuffer
  sheetNames: string[]
  sheets: ExcelSheetMeta[]
}> {
  const buffer = await file.arrayBuffer()
  const workbook = readWorkbook(buffer)

  const sheets: ExcelSheetMeta[] = workbook.SheetNames.map((name) =>
    getSheetMeta(name, workbook.Sheets[name]),
  )

  return { buffer, sheetNames: workbook.SheetNames, sheets }
}


/** 按需解析选中的 Sheet 完整数据 */
export function parseExcelSheetsFromBuffer(
  buffer: ArrayBuffer,
  sheetNames: string[],
  options?: { importMode?: ExcelImportMode; rowOptions?: ExcelParseRowOptions },
): ExcelSheetInfo[] {
  const workbook = readWorkbook(buffer)

  return sheetNames.map((name) => {
    const ws = workbook.Sheets[name]
    if (!ws) {
      return { name, headers: [], rows: [], rowCount: 0 }
    }

    const rowOptions =
      options?.rowOptions ?? defaultRowOptionsForMode(ws, options?.importMode)
    const { headers, rows } = parseSheetWithRowOptions(ws, rowOptions)
    return { name, headers, rows, rowCount: rows.length }
  })
}

/** 从 workbook 读取首个 Sheet 的原始网格与默认行配置 */
export function loadSheetMappingContext(
  buffer: ArrayBuffer,
  sheetName: string,
  importMode?: ExcelImportMode,
): {
  grid: string[][]
  rowCount: number
  colCount: number
  rowOptions: ExcelParseRowOptions
} {
  const workbook = readWorkbook(buffer)
  const ws = workbook.Sheets[sheetName]
  if (!ws) {
    return {
      grid: [],
      rowCount: 0,
      colCount: 0,
      rowOptions: { headerRowIndex: 0, skipRowsAfterHeader: 0 },
    }
  }

  const { grid, rowCount, colCount } = readSheetRawGrid(ws)
  const rowOptions = defaultRowOptionsForMode(ws, importMode)
  return { grid, rowCount, colCount, rowOptions }
}

/** @deprecated 大文件请用 parseExcelWorkbookMeta + parseExcelSheetsFromBuffer */
export async function parseExcelWorkbook(file: File): Promise<{
  sheetNames: string[]
  sheets: ExcelSheetInfo[]
}> {
  const { buffer, sheetNames } = await parseExcelWorkbookMeta(file)
  const sheets = parseExcelSheetsFromBuffer(buffer, sheetNames)
  return { sheetNames, sheets }
}

/** 默认用 Sheet 名称作为号段 / PI 号 / 需求单号 */
export function defaultSegmentFromSheetName(sheetName: string): string {
  return sheetName.trim()
}

export type SheetNamingMode = 'documentScan' | 'columnHeader' | 'firstValue' | 'manual'

/** 根据命名列推导每个 Sheet 的 PI 号 / 号段 */
export function deriveSheetSegmentMap(
  sheets: SheetLike[],
  namingColumn: string,
  mode: SheetNamingMode,
): Record<string, string> {
  const map: Record<string, string> = {}

  for (const sheet of sheets) {
    if (mode === 'manual' || mode === 'documentScan') {
      map[sheet.name] = defaultSegmentFromSheetName(sheet.name)
      continue
    }

    if (!namingColumn) {
      map[sheet.name] = defaultSegmentFromSheetName(sheet.name)
      continue
    }

    if (!sheet.headers.includes(namingColumn)) {
      map[sheet.name] = defaultSegmentFromSheetName(sheet.name)
      continue
    }

    if (mode === 'columnHeader') {
      const refSheet = sheets.find((s) => s.headers.includes(namingColumn)) ?? sheets[0]
      const colIndex = refSheet?.headers.indexOf(namingColumn) ?? -1
      if (colIndex >= 0 && sheet.headers[colIndex]) {
        map[sheet.name] = sheet.headers[colIndex].trim()
      } else {
        map[sheet.name] = defaultSegmentFromSheetName(sheet.name)
      }
    } else {
      const rows = sheetRows(sheet)
      const first = rows.find((row) => String(row[namingColumn] ?? '').trim())
      map[sheet.name] = first ? String(first[namingColumn]).trim() : namingColumn.trim()
    }
  }

  return map
}

/** 从所有 Sheet 汇总可选的命名列（PI 号 / 号段列） */
export function collectNamingColumnCandidates(sheets: Pick<ExcelSheetMeta, 'headers'>[]): string[] {
  const set = new Set<string>()
  for (const sheet of sheets) {
    for (const h of sheet.headers) {
      if (h && !h.startsWith('_')) set.add(h)
    }
  }
  const cols = Array.from(set)
  const piLike = (h: string) => /pi|号|po|order|需求|单号/i.test(h)
  return cols.sort((a, b) => {
    const aPi = piLike(a) ? 0 : 1
    const bPi = piLike(b) ? 0 : 1
    if (aPi !== bPi) return aPi - bPi
    return a.localeCompare(b)
  })
}

export function mergeExcelSheets(
  sheets: ExcelSheetInfo[],
  segmentMap: Record<string, string>,
  options?: { injectSegment?: boolean },
): { headers: string[]; rows: ImportPreviewRow[] } {
  const injectSegment = options?.injectSegment ?? false
  const headerSet = new Set<string>()
  const merged: ImportPreviewRow[] = []
  let rowIndex = 1

  for (const sheet of sheets) {
    for (const h of sheet.headers) headerSet.add(h)
    if (injectSegment) {
      headerSet.add('_sheetName')
      headerSet.add('_piNo')
    }

    for (const row of sheet.rows) {
      const item: ImportPreviewRow = { _rowIndex: rowIndex++ }
      for (const h of sheet.headers) {
        item[h] = row[h] ?? ''
      }
      if (row.productImage) {
        item.productImage = row.productImage
        headerSet.add('productImage')
      }
      if (injectSegment) {
        const seg = segmentMap[sheet.name] ?? defaultSegmentFromSheetName(sheet.name)
        item._sheetName = sheet.name
        item._segmentNo = seg
        item._piNo = seg
      }
      merged.push(item)
    }
  }

  return { headers: Array.from(headerSet), rows: merged }
}

export function totalRowCount(sheets: Pick<ExcelSheetMeta, 'rowCount'>[]): number {
  return sheets.reduce((sum, s) => sum + s.rowCount, 0)
}

export async function parseExcelFile(file: File, sheetName?: string): Promise<{
  headers: string[]
  rows: ImportPreviewRow[]
  sheetName: string
}> {
  const { buffer, sheetNames } = await parseExcelWorkbookMeta(file)
  const targetName = sheetName ?? sheetNames[0]
  const [target] = parseExcelSheetsFromBuffer(buffer, targetName ? [targetName] : [])
  if (!target) {
    return { headers: [], rows: [], sheetName: sheetName ?? '' }
  }
  return { headers: target.headers, rows: target.rows, sheetName: target.name }
}

export function exportToExcel(
  fileName: string,
  sheets: { name: string; headers: string[]; rows: Record<string, unknown>[] }[],
) {
  const workbook = XLSX.utils.book_new()
  for (const sheet of sheets) {
    const data = sheet.rows.map((row) => {
      const obj: Record<string, unknown> = {}
      for (const h of sheet.headers) {
        obj[h] = row[h] ?? ''
      }
      return obj
    })
    const ws = XLSX.utils.json_to_sheet(data, { header: sheet.headers })
    XLSX.utils.book_append_sheet(workbook, ws, sheet.name.slice(0, 31))
  }
  XLSX.writeFile(workbook, fileName)
}

export function autoDetectColumnMapping(
  headers: string[],
  targetFields: readonly string[],
): Record<string, string> {
  const aliases: Record<string, string[]> = {
    sku: ['sku', 'item no', 'item no.', 'itemno', '货号', '产品sku', 'reference', 'ref', 'art code', 'siglow物料号', 'siglow material', 'siglow art'],
    productCode: ['product code', 'productcode', '产品编号', '编号', 'code', 'model', 'xgy物料号', 'xgy material', 'barcode', 'ean'],
    supplierProductNo: ['supplier product no', 'supplier code', 'vendor code', 'factory code', '供应商编号', '供应商货号'],
    productName: ['description', 'product name', 'name', '产品名称', '品名', 'desc'],
    productImage: ['product image', 'productimage', 'image', 'picture', 'photo', 'pic', '图片', '产品图片', '产品图', 'thumbnail'],
    quantity: ['qty', 'quantity', '数量', 'order qty'],
    unitPrice: ['unit price', 'price', '单价', 'unitprice'],
    totalAmount: ['amount', 'total', 'total amount', '总金额', '金额'],
    currency: ['currency', 'curr', '币种'],
    deliveryDate: ['delivery date', 'delivery', 'etd', '交期', '交货日期'],
    packingInfo: ['packing', 'pack size', '箱规', '装箱数', 'carton'],
    remark: ['remark', 'notes', '备注', 'note'],
    demandNo: ['demand no', 'order no', '需求单号', 'po no'],
    requiredQty: ['required qty', 'demand qty', '需求数量', 'replenish_quantity', 'replenish quantity', 'quantity', 'qty'],
    targetPrice: ['target price', '目标价', 'expected price'],
    requiredDeliveryDate: ['required delivery', '需求交期'],
    priceTolerancePercent: ['tolerance', '价格容差', 'price tolerance'],
    currentStock: ['current stock', '库存', '现有库存'],
    availableStock: ['available stock', '可用库存'],
    inboundStock: ['inbound stock', '在途库存'],
    category: ['category', '分类'],
    unit: ['unit', '单位'],
    status: ['status', '状态'],
    barcode: ['barcode', 'ean', 'bar code', '条形码'],
    artNo: ['art no', 'art no.', 'artno', '货号'],
    reference: ['reference', 'ref', 'art code'],
    purchasePrice: ['purchase_price', 'purchase price', 'price', 'unit price', '目标价'],
    replenishQty: ['replenish_quantity', 'replenish quantity', 'quantity', 'qty', '需求数量', '补货数量'],
    cartons: ['cartons', 'carton', '箱数'],
    grossWeight: ['gr.wt', 'gross weight', 'gr wt', '毛重'],
    netWeight: ['net.wt', 'net weight', 'net wt', '净重'],
    cbm: ['cbm', 'volume', '体积'],
    amount: ['amount', 'total', 'total amount', '总金额', '金额'],
  }

  const mapping: Record<string, string> = {}
  const used = new Set<string>()

  for (const field of targetFields) {
    const fieldAliases = aliases[field] ?? [field.toLowerCase()]
    for (const header of headers) {
      if (used.has(header)) continue
      const normalized = header.trim().toLowerCase()
      if (fieldAliases.some((a) => normalized === a || normalized.includes(a))) {
        mapping[field] = header
        used.add(header)
        break
      }
    }
  }

  return mapping
}

export function applyColumnMapping(
  rows: ImportPreviewRow[],
  mapping: Record<string, string>,
): Record<string, string | number>[] {
  return rows.map((row) => {
    const mapped: Record<string, string | number> = {}
    for (const [field, header] of Object.entries(mapping)) {
      if (!header) continue
      const val = row[header]
      mapped[field] =
        val != null && typeof val !== 'boolean' ? val : val === true ? 'true' : val === false ? 'false' : ''
    }
    if (row.productImage && !mapped.productImage) {
      mapped.productImage = String(row.productImage)
    }
    return mapped
  })
}

/** 单字段对应的 Sheet + 列 */
export interface FieldColumnRef {
  sheetName: string
  column: string
}

export type FieldSheetColumnMapping = Record<string, FieldColumnRef>

const CROSS_SHEET_JOIN_FIELDS = ['barcode', 'sku', 'artNo', 'productCode', 'reference'] as const

function crossSheetJoinKey(raw: string): string {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '')
  if (!normalized) return ''
  const digits = normalized.replace(/\D/g, '')
  if (digits.length >= 6) return digits.slice(-6)
  return normalized
}

function joinColumnForSheet(
  sheet: ExcelSheetInfo,
  sheetName: string,
  mergeKeyField: string,
  fieldSheetMapping: Record<string, string>,
  columnMapping: Record<string, string>,
): string | null {
  if (fieldSheetMapping[mergeKeyField] === sheetName && columnMapping[mergeKeyField]) {
    return columnMapping[mergeKeyField]
  }
  return autoDetectColumnMapping(sheet.headers, [mergeKeyField])[mergeKeyField] ?? null
}

function buildSheetJoinIndex(sheet: ExcelSheetInfo, joinColumn: string | null): Map<string, ImportPreviewRow> {
  const map = new Map<string, ImportPreviewRow>()
  if (!joinColumn) return map
  for (const row of sheet.rows) {
    const key = crossSheetJoinKey(String(row[joinColumn] ?? ''))
    if (key && !map.has(key)) map.set(key, row)
  }
  return map
}

export function pickCrossSheetJoinField(
  fieldSheetMapping: Record<string, string>,
  columnMapping: Record<string, string>,
  baseSheetName: string,
): string | null {
  for (const field of CROSS_SHEET_JOIN_FIELDS) {
    if (!columnMapping[field]) continue
    if (fieldSheetMapping[field] === baseSheetName) return field
  }
  return null
}

/** 各 Sheet 自动检测字段映射（主 Sheet 优先，其余 Sheet 补全未映射字段） */
export function autoDetectFieldSheetMapping(
  sheetsByName: Record<string, ExcelSheetInfo>,
  sheetNames: string[],
  targetFields: readonly string[],
  baseSheetName: string,
): { columnMapping: Record<string, string>; fieldSheetMapping: Record<string, string> } {
  const columnMapping: Record<string, string> = {}
  const fieldSheetMapping: Record<string, string> = {}
  const usedFields = new Set<string>()
  const orderedSheets = [baseSheetName, ...sheetNames.filter((s) => s !== baseSheetName)]

  for (const sheetName of orderedSheets) {
    const sheet = sheetsByName[sheetName]
    if (!sheet) continue
    const detected = autoDetectColumnMapping(sheet.headers, targetFields)
    for (const field of targetFields) {
      if (usedFields.has(field)) continue
      const col = detected[field]
      if (col) {
        columnMapping[field] = col
        fieldSheetMapping[field] = sheetName
        usedFields.add(field)
      }
    }
  }

  return { columnMapping, fieldSheetMapping }
}

/** 按字段所属 Sheet 合并多 Sheet 行（主 Sheet 决定行数，辅 Sheet 按关联键或行号对齐） */
export function buildRowsFromMultiSheetMapping(
  sheetsByName: Record<string, ExcelSheetInfo>,
  baseSheetName: string,
  fieldSheetMapping: Record<string, string>,
  columnMapping: Record<string, string>,
  targetFields: readonly string[],
): ImportPreviewRow[] {
  const baseSheet = sheetsByName[baseSheetName]
  if (!baseSheet) return []

  const mergeKeyField = pickCrossSheetJoinField(fieldSheetMapping, columnMapping, baseSheetName)
  const baseJoinCol = mergeKeyField ? columnMapping[mergeKeyField] : null

  const auxIndexes: Record<string, Map<string, ImportPreviewRow>> = {}
  for (const sheetName of new Set(Object.values(fieldSheetMapping))) {
    if (sheetName === baseSheetName) continue
    const sheet = sheetsByName[sheetName]
    if (!sheet) continue
    const joinCol = mergeKeyField
      ? joinColumnForSheet(sheet, sheetName, mergeKeyField, fieldSheetMapping, columnMapping)
      : null
    auxIndexes[sheetName] = buildSheetJoinIndex(sheet, joinCol)
  }

  return baseSheet.rows.map((baseRow, i) => {
    const out: ImportPreviewRow = { _rowIndex: i + 1 }
    for (const field of targetFields) {
      const col = columnMapping[field]
      const sheetName = fieldSheetMapping[field]
      if (!col || !sheetName) {
        out[field] = ''
        continue
      }

      if (sheetName === baseSheetName) {
        out[field] = String(baseRow[col] ?? '')
        continue
      }

      const auxSheet = sheetsByName[sheetName]
      if (!auxSheet) {
        out[field] = ''
        continue
      }

      let val = ''
      const index = auxIndexes[sheetName]
      if (mergeKeyField && baseJoinCol && index) {
        const joinKey = crossSheetJoinKey(String(baseRow[baseJoinCol] ?? ''))
        const matched = joinKey ? index.get(joinKey) : undefined
        if (matched) val = String(matched[col] ?? '')
      }
      if (!val && i < auxSheet.rows.length) {
        val = String(auxSheet.rows[i][col] ?? '')
      }
      out[field] = val
    }
    return out
  })
}

export function toFieldSheetColumnMapping(
  columnMapping: Record<string, string>,
  fieldSheetMapping: Record<string, string>,
): FieldSheetColumnMapping {
  const out: FieldSheetColumnMapping = {}
  for (const [field, column] of Object.entries(columnMapping)) {
    const sheetName = fieldSheetMapping[field]
    if (!column || !sheetName) continue
    out[field] = { sheetName, column }
  }
  return out
}
