import * as XLSX from 'xlsx'
import { exportToExcel } from './excel'
import { trimSkuAliasPair, pickSkuAliasDisplayCode } from './skuAlias'
import type { SkuAliasMapping } from '../types'

export const SKU_ALIAS_TEMPLATE_HEADERS = ['老货号', '新货号', '备注'] as const

export interface SkuAliasImportRow {
  oldCode: string
  newCode: string
  remark?: string
}

export interface SkuAliasImportResult {
  fileName: string
  rows: SkuAliasImportRow[]
  lineCount: number
}

export interface SkuAliasImportStats {
  added: number
  updated: number
  skipped: number
  errors: string[]
}

const OLD_HEADER_ALIASES = [
  '老货号',
  '老sku/eAN',
  '老sku/ean',
  '老sku',
  '老产品编号/货号',
  '老产品编号',
  'old code',
  'old sku',
]

const NEW_HEADER_ALIASES = [
  '新货号',
  '新sku/eAN',
  '新sku/ean',
  '新sku',
  '新产品编号/货号',
  '新产品编号',
  'new code',
  'new sku',
]

const REMARK_HEADER_ALIASES = ['备注', 'remark', 'note', '说明']

function cellText(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell) return ''
  if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10)
  return String(cell.v ?? cell.w ?? '').trim()
}

function normalizeHeader(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '').replace(/[^\w\u4e00-\u9fff/]/g, '')
}

function matchAlias(header: string, aliases: string[]): boolean {
  const norm = normalizeHeader(header)
  return aliases.some((alias) => norm === normalizeHeader(alias))
}

function findHeaderRow(
  ws: XLSX.WorkSheet,
): { row: number; oldCol: number; newCol: number; remarkCol: number } | null {
  const ref = ws['!ref']
  if (!ref) return null

  const range = XLSX.utils.decode_range(ref)
  for (let r = range.s.r; r <= Math.min(range.e.r, 20); r++) {
    let oldCol = -1
    let newCol = -1
    let remarkCol = -1
    for (let c = range.s.c; c <= range.e.c; c++) {
      const text = cellText(ws, r, c)
      if (!text) continue
      if (oldCol < 0 && matchAlias(text, OLD_HEADER_ALIASES)) oldCol = c
      else if (newCol < 0 && matchAlias(text, NEW_HEADER_ALIASES)) newCol = c
      else if (remarkCol < 0 && matchAlias(text, REMARK_HEADER_ALIASES)) remarkCol = c
    }
    if (oldCol >= 0 && newCol >= 0) {
      return { row: r, oldCol, newCol, remarkCol }
    }
  }

  return null
}

function readField(ws: XLSX.WorkSheet, row: number, col: number): string {
  if (col < 0) return ''
  return cellText(ws, row, col)
}

export function downloadSkuAliasTemplate(): void {
  exportToExcel('新老货号对照导入模板.xlsx', [
    {
      name: '货号对照',
      headers: [...SKU_ALIAS_TEMPLATE_HEADERS],
      rows: [
        { 老货号: '956019', 新货号: '956085', 备注: '2025年换码示例' },
        { 老货号: '123456', 新货号: '789012', 备注: '' },
      ],
    },
    {
      name: '说明',
      headers: ['字段', '说明'],
      rows: [
        { 字段: '老货号', 说明: '下单需求中使用的货号' },
        { 字段: '新货号', 说明: 'PI 明细和海运出货中使用的货号' },
        { 字段: '备注', 说明: '可选，换码原因或说明' },
      ],
    },
  ])
}

export function exportSkuAliasList(aliases: SkuAliasMapping[]): void {
  if (aliases.length === 0) return
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const rows = [...aliases]
    .map((mapping) => ({
      老货号: pickSkuAliasDisplayCode(mapping.oldSku, mapping.oldProductCode),
      新货号: pickSkuAliasDisplayCode(mapping.newSku, mapping.newProductCode),
      备注: mapping.remark ?? '',
    }))
    .sort((a, b) => a.老货号.localeCompare(b.老货号, 'zh-CN'))

  exportToExcel(`新老货号对照_${stamp}.xlsx`, [
    {
      name: '货号对照',
      headers: [...SKU_ALIAS_TEMPLATE_HEADERS],
      rows,
    },
  ])
}

export async function parseSkuAliasExcel(file: File): Promise<SkuAliasImportResult> {
  const buffer = await file.arrayBuffer()
  const workbook = XLSX.read(buffer, { type: 'array' })
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) {
    throw new Error('Excel 文件中没有工作表')
  }

  const ws = workbook.Sheets[sheetName]
  const ref = ws['!ref']
  if (!ref) {
    throw new Error('工作表为空')
  }

  const range = XLSX.utils.decode_range(ref)
  let header = findHeaderRow(ws)

  if (!header) {
    if (range.e.c - range.s.c >= 1) {
      header = { row: range.s.r, oldCol: range.s.c, newCol: range.s.c + 1, remarkCol: -1 }
      const probeOld = readField(ws, header.row, header.oldCol)
      const probeNew = readField(ws, header.row, header.newCol)
      if (!matchAlias(probeOld, OLD_HEADER_ALIASES) || !matchAlias(probeNew, NEW_HEADER_ALIASES)) {
        throw new Error('未识别到表头，请使用「下载模板」（需包含老货号、新货号两列）')
      }
    } else {
      throw new Error('未识别到表头，请使用「下载模板」（需包含老货号、新货号两列）')
    }
  }

  const rows: SkuAliasImportRow[] = []

  for (let r = header.row + 1; r <= range.e.r; r++) {
    const oldCode = readField(ws, r, header.oldCol)
    const newCode = readField(ws, r, header.newCol)
    const remark = readField(ws, r, header.remarkCol) || undefined
    if (!oldCode && !newCode && !remark) continue
    rows.push({ oldCode, newCode, remark })
  }

  if (rows.length === 0) {
    throw new Error('未解析到有效对照行，请从第 2 行开始填写老货号与新货号')
  }

  return {
    fileName: file.name,
    rows,
    lineCount: rows.length,
  }
}

export function skuAliasImportRowToStorage(row: SkuAliasImportRow) {
  return trimSkuAliasPair(row.oldCode, row.newCode, row.remark)
}
