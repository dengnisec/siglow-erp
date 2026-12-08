import * as XLSX from 'xlsx'
import { roundUnitPrice } from './amountTotals'

export interface ListDemandParseResult {
  demandNo: string
  fileName: string
  supplier?: string
  rows: Record<string, string | number>[]
  lineCount: number
}

const HEADER_ALIASES: Record<string, string[]> = {
  reference: ['reference', 'ref', 'sku', 'art code', '货号'],
  barcode: ['barcode', 'ean', 'bar code', '条形码'],
  productName: ['product_name', 'product name', 'name', 'description', '产品名称', '品名'],
  purchasePrice: ['purchase_price', 'price', 'unit price', 'target price', '单价', '目标价'],
  replenishQty: ['replenish_quantity', 'quantity', 'qty', 'required qty', '需求数量', '补货数量'],
  supplier: ['supplier', 'vendor', '供应商'],
}

/** 下单需求清单固定列（Excel：C=产品编号，G=供应商编号） */
const ORDER_DEMAND_FIXED_COL = {
  productCode: 2,
  supplierProductNo: 6,
} as const

function cellText(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell) return ''
  if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10)
  return String(cell.v ?? cell.w ?? '').trim()
}

function normalizeHeader(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '_').replace(/[^\w]/g, '')
}

function matchHeaderField(header: string): keyof typeof HEADER_ALIASES | null {
  const norm = normalizeHeader(header)
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.some((a) => norm === normalizeHeader(a))) {
      return field as keyof typeof HEADER_ALIASES
    }
  }
  return null
}

export function demandNoFromFileName(fileName: string): string {
  return fileName.replace(/\.(xlsx|xls|csv)$/i, '').trim()
}

function findHeaderRow(ws: XLSX.WorkSheet): { row: number; columns: Record<keyof typeof HEADER_ALIASES, number> } | null {
  const ref = ws['!ref']
  if (!ref) return null

  const range = XLSX.utils.decode_range(ref)
  for (let r = range.s.r; r <= Math.min(range.e.r, 20); r++) {
    const columns: Partial<Record<keyof typeof HEADER_ALIASES, number>> = {}
    for (let c = range.s.c; c <= range.e.c; c++) {
      const text = cellText(ws, r, c)
      if (!text) continue
      const field = matchHeaderField(text)
      if (field) columns[field] = c
    }
    if (columns.reference != null && columns.replenishQty != null && columns.productName != null) {
      return {
        row: r,
        columns: {
          reference: columns.reference,
          barcode: columns.barcode ?? -1,
          productName: columns.productName!,
          purchasePrice: columns.purchasePrice ?? -1,
          replenishQty: columns.replenishQty!,
          supplier: columns.supplier ?? -1,
        },
      }
    }
  }
  return null
}

function isReferenceValue(value: string): boolean {
  return /^\d{4,}$/.test(value.trim())
}

/** 检测是否为 List / replenish_list 标准需求清单 */
export function isListDemandWorkbook(buffer: ArrayBuffer): boolean {
  try {
    const wb = XLSX.read(buffer, { type: 'array' })
    return wb.SheetNames.some((name) => {
      const ws = wb.Sheets[name]
      return Boolean(ws && findHeaderRow(ws))
    })
  } catch {
    return false
  }
}

/** 解析 List 需求清单 Excel，需求单号取文件名（不含扩展名） */
export async function parseListDemandExcel(file: File): Promise<ListDemandParseResult> {
  const buffer = await file.arrayBuffer()
  if (!isListDemandWorkbook(buffer)) {
    throw new Error('不是识别的需求清单格式（需包含 reference、product_name、replenish_quantity 表头）')
  }

  const wb = XLSX.read(buffer, { type: 'array', cellDates: true })
  const sheetName =
    wb.SheetNames.find((n) => findHeaderRow(wb.Sheets[n]!)) ?? wb.SheetNames[0]
  const ws = wb.Sheets[sheetName]
  if (!ws) throw new Error('Excel 中没有有效的工作表')

  const header = findHeaderRow(ws)
  if (!header) throw new Error('未找到需求清单表头行')

  const demandNo = demandNoFromFileName(file.name)
  if (!demandNo) throw new Error('无法从文件名解析需求单号')

  const ref = ws['!ref']!
  const range = XLSX.utils.decode_range(ref)
  const rows: Record<string, string | number>[] = []
  let supplierHint = ''

  for (let r = header.row + 1; r <= range.e.r; r++) {
    const reference =
      header.columns.reference >= 0 ? cellText(ws, r, header.columns.reference) : ''
    const productCode =
      cellText(ws, r, ORDER_DEMAND_FIXED_COL.productCode) || reference
    if (!isReferenceValue(productCode) && !isReferenceValue(reference)) continue

    const productName = cellText(ws, r, header.columns.productName)
    const requiredQty = Number(cellText(ws, r, header.columns.replenishQty)) || 0
    const targetPriceRaw =
      header.columns.purchasePrice >= 0 ? cellText(ws, r, header.columns.purchasePrice) : ''
    const targetPrice = targetPriceRaw ? roundUnitPrice(Number(targetPriceRaw)) : undefined
    const supplierProductNo = cellText(ws, r, ORDER_DEMAND_FIXED_COL.supplierProductNo)
    const supplier =
      header.columns.supplier >= 0 ? cellText(ws, r, header.columns.supplier) : ''
    if (supplier && !supplierHint) supplierHint = supplier

    rows.push({
      demandNo,
      sku: reference || productCode,
      productCode,
      supplierProductNo,
      productName,
      requiredQty,
      targetPrice: targetPrice ?? '',
      remark: supplier,
    })
  }

  if (rows.length === 0) {
    throw new Error('未解析到有效需求明细行')
  }

  return {
    demandNo,
    fileName: file.name,
    supplier: supplierHint || undefined,
    rows,
    lineCount: rows.length,
  }
}
