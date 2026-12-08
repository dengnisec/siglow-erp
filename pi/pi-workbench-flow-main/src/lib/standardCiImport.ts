import * as XLSX from 'xlsx'
import { lineAmount } from './amountTotals'
import { STANDARD_IMPORT_CURRENCY } from './currencySettings'
import { parseInvoiceDate, scanSeaFreightMetaFromSheet } from './seaFreightImport'

export interface StandardCiLine {
  rowNo: number
  barcode: string
  artNo: string
  supplierCode: string
  model: string
  productName: string
  quantity: number
  unitPrice?: number
  amount?: number
}

export interface StandardCiParseResult {
  piNo: string
  piDate: string
  supplierName: string
  containerNo: string
  fileName: string
  currency: string
  lines: StandardCiLine[]
}

function cellText(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell) return ''
  if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10)
  return String(cell.v ?? cell.w ?? '').trim()
}

function cellNumber(ws: XLSX.WorkSheet, r: number, c: number): number | undefined {
  const text = cellText(ws, r, c).replace(/,/g, '')
  if (!text) return undefined
  const n = Number(text)
  return Number.isFinite(n) ? n : undefined
}

function pickSheet(wb: XLSX.WorkBook, names: string[]): XLSX.WorkSheet | undefined {
  for (const name of names) {
    const exact = wb.SheetNames.find((n) => n.toLowerCase() === name.toLowerCase())
    if (exact && wb.Sheets[exact]) return wb.Sheets[exact]
  }
  return undefined
}

function scanBillTo(ws: XLSX.WorkSheet): string {
  const ref = ws['!ref']
  if (!ref) return ''

  const range = XLSX.utils.decode_range(ref)
  for (let r = range.s.r; r <= Math.min(range.e.r, 15); r++) {
    for (let c = range.s.c; c <= Math.min(range.e.c, 8); c++) {
      const text = cellText(ws, r, c)
      if (!/bill\s*to/i.test(text)) continue
      const inline = text.replace(/^bill\s*to\s*:?\s*/i, '').trim()
      if (inline) return inline.split('\n')[0].trim()
      const below = cellText(ws, r + 1, c)
      if (below) return below.split('\n')[0].trim()
      const next = cellText(ws, r, c + 1)
      if (next) return next.split('\n')[0].trim()
    }
  }
  return ''
}

function findCiLineHeaderRow(ws: XLSX.WorkSheet): {
  row: number
  barcodeCol: number
  artNoCol: number
  supplierCodeCol: number
  modelCol: number
  descCol: number
  qtyCol: number
  unitPriceCol: number
  amountCol: number
} | null {
  const ref = ws['!ref']
  if (!ref) return null

  const range = XLSX.utils.decode_range(ref)
  for (let r = range.s.r; r <= Math.min(range.e.r, 25); r++) {
    let barcodeCol = -1
    let artNoCol = -1
    let supplierCodeCol = -1
    let modelCol = -1
    let descCol = -1
    let qtyCol = -1
    let unitPriceCol = -1
    let amountCol = -1

    for (let c = range.s.c; c <= Math.min(range.e.c, 15); c++) {
      const text = cellText(ws, r, c).toLowerCase().replace(/\s+/g, ' ')
      if (!text) continue
      if (barcodeCol < 0 && text === 'barcode') barcodeCol = c
      else if (artNoCol < 0 && /art\s*no\.?/.test(text)) artNoCol = c
      else if (supplierCodeCol < 0 && /supplier\s*code/.test(text)) supplierCodeCol = c
      else if (modelCol < 0 && text === 'model') modelCol = c
      else if (descCol < 0 && /description/.test(text)) descCol = c
      else if (qtyCol < 0 && /quantit/.test(text)) qtyCol = c
      else if (unitPriceCol < 0 && /unit\s*price|unitprice|单价/.test(text)) unitPriceCol = c
      else if (amountCol < 0 && /^amount|金额/.test(text)) amountCol = c
    }

    if (barcodeCol >= 0 && artNoCol >= 0 && qtyCol >= 0) {
      return {
        row: r,
        barcodeCol,
        artNoCol,
        supplierCodeCol,
        modelCol,
        descCol: descCol >= 0 ? descCol : artNoCol + 1,
        qtyCol,
        unitPriceCol,
        amountCol,
      }
    }
  }

  return null
}

function isProductArtNo(value: string): boolean {
  return /^\d{4,}$/.test(value.trim())
}

function deriveArtNoFromBarcode(barcode: string): string {
  const digits = barcode.replace(/\D/g, '')
  if (digits.length < 4) return ''
  return digits.length >= 6 ? digits.slice(-6) : digits
}

function resolveArtNo(artNo: string, barcode: string): string {
  const trimmed = artNo.trim()
  if (isProductArtNo(trimmed)) return trimmed
  return deriveArtNoFromBarcode(barcode)
}

function parseCiLines(ws: XLSX.WorkSheet): StandardCiLine[] {
  const header = findCiLineHeaderRow(ws)
  if (!header) return []

  const ref = ws['!ref']
  if (!ref) return []

  const range = XLSX.utils.decode_range(ref)
  const lines: StandardCiLine[] = []
  const dataStart = header.row + 2

  for (let r = dataStart; r <= range.e.r; r++) {
    const lineNoText = cellText(ws, r, 0)
    const barcode = cellText(ws, r, header.barcodeCol)
    const artNo = resolveArtNo(cellText(ws, r, header.artNoCol), barcode)

    if (/^total/i.test(lineNoText) || /^total/i.test(artNo)) break
    if (!isProductArtNo(artNo)) continue

    const productName = cellText(ws, r, header.descCol).replace(/\s+/g, ' ').trim()
    const quantity = cellNumber(ws, r, header.qtyCol) ?? 0
    if (quantity <= 0) continue

    const unitPrice =
      header.unitPriceCol >= 0 ? cellNumber(ws, r, header.unitPriceCol) : undefined
    const amount =
      header.amountCol >= 0
        ? cellNumber(ws, r, header.amountCol)
        : lineAmount(quantity, unitPrice)

    lines.push({
      rowNo: lines.length + 1,
      barcode,
      artNo,
      supplierCode: header.supplierCodeCol >= 0 ? cellText(ws, r, header.supplierCodeCol) : '',
      model: header.modelCol >= 0 ? cellText(ws, r, header.modelCol) : '',
      productName,
      quantity,
      unitPrice,
      amount,
    })
  }

  return lines
}

export function ciLinesToPiRows(lines: StandardCiLine[]): Record<string, string | number>[] {
  return lines.map((line) => {
    const unitPrice = line.unitPrice ?? 0
    const totalAmount = line.amount ?? lineAmount(line.quantity, unitPrice)
    return {
      rowNo: line.rowNo,
      sku: line.artNo,
      productCode: line.barcode,
      supplierProductNo: line.supplierCode,
      productName: line.productName,
      quantity: line.quantity,
      unitPrice,
      totalAmount,
      remark: line.model ? `model: ${line.model}` : '',
    }
  })
}

/** 检测是否为清关 CI 模板（CI 表 + Barcode / Art No. 表头） */
export function isStandardCiExcel(buffer: ArrayBuffer): boolean {
  try {
    const wb = XLSX.read(buffer, { type: 'array', sheetRows: 25 })
    const ciSheet = pickSheet(wb, ['CI']) ?? wb.Sheets[wb.SheetNames[0]]
    if (!ciSheet?.['!ref']) return false

    let blob = ''
    for (const key of Object.keys(ciSheet)) {
      if (key.startsWith('!')) continue
      blob += String(ciSheet[key]?.v ?? '') + ' '
    }
    return (
      /commercial\s*invoice|inv\.?\s*no\.?/i.test(blob) &&
      /barcode/i.test(blob) &&
      /art\s*no\.?/i.test(blob)
    )
  } catch {
    return false
  }
}

/** 解析清关 CI Excel，用于标准 CI → PI 导入 */
export async function parseStandardCiExcel(file: File): Promise<StandardCiParseResult> {
  const buffer = await file.arrayBuffer()
  if (!isStandardCiExcel(buffer)) {
    throw new Error('不是识别的标准 CI 格式（需包含 CI 表、INV. NO.、Barcode、Art No. 表头）')
  }

  const wb = XLSX.read(buffer, { type: 'array', cellDates: true })
  const ciSheet = pickSheet(wb, ['CI']) ?? wb.Sheets[wb.SheetNames[0]]
  if (!ciSheet?.['!ref']) {
    throw new Error('Excel 中没有有效的 CI 工作表')
  }

  const meta = scanSeaFreightMetaFromSheet(ciSheet)
  const lines = parseCiLines(ciSheet)
  if (lines.length === 0) {
    throw new Error('未解析到有效 CI 明细行')
  }

  const piNo = meta.invoiceNo || file.name.replace(/\.xlsx?$/i, '')
  const piDate = meta.shipmentDate || parseInvoiceDate(meta.shipmentDateRaw)

  return {
    piNo,
    piDate: piDate || new Date().toISOString().slice(0, 10),
    supplierName: scanBillTo(ciSheet),
    containerNo: meta.containerNo,
    fileName: file.name,
    currency: STANDARD_IMPORT_CURRENCY,
    lines,
  }
}
