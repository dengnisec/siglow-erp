import * as XLSX from 'xlsx'
import { lineAmount } from './amountTotals'
import { STANDARD_IMPORT_CURRENCY } from './currencySettings'
import type { SeaFreightParseLine, SeaFreightParseResult } from './seaFreightCore'
import { parseInvoiceDate } from './seaFreightCore'
import { normalizeMatchKey } from './utils'

export * from './seaFreightCore'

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

export function scanSeaFreightMetaFromSheet(
  ws: XLSX.WorkSheet,
): Pick<SeaFreightParseResult, 'invoiceNo' | 'containerNo' | 'shipmentDate' | 'shipmentDateRaw'> {
  return scanMeta(ws)
}

function scanMeta(ws: XLSX.WorkSheet): Pick<SeaFreightParseResult, 'invoiceNo' | 'containerNo' | 'shipmentDate' | 'shipmentDateRaw'> {
  const ref = ws['!ref']
  if (!ref) {
    return { invoiceNo: '', containerNo: '', shipmentDate: '', shipmentDateRaw: '' }
  }

  const range = XLSX.utils.decode_range(ref)
  let invoiceNo = ''
  let containerNo = ''
  let shipmentDateRaw = ''

  for (let r = range.s.r; r <= Math.min(range.e.r, 20); r++) {
    for (let c = range.s.c; c <= Math.min(range.e.c, 12); c++) {
      const text = cellText(ws, r, c)
      if (!text) continue

      const next = cellText(ws, r, c + 1)

      if (!invoiceNo && /inv\.?\s*no\.?/i.test(text)) {
        invoiceNo = next || parseLabelInline(text, /inv\.?\s*no\.?\s*:?\s*(.+)$/i)
      }
      if (!containerNo && /container\s*no\.?/i.test(text)) {
        containerNo = next || parseLabelInline(text, /container\s*no\.?\s*:?\s*(.+)$/i)
      }
      if (!shipmentDateRaw && /^date:?$/i.test(text.replace(/\s+/g, ' '))) {
        shipmentDateRaw = next
      }
      if (!shipmentDateRaw && /date\s*:/i.test(text)) {
        shipmentDateRaw = parseLabelInline(text, /date\s*:\s*(.+)$/i) || next
      }
    }
  }

  return {
    invoiceNo: invoiceNo.trim(),
    containerNo: containerNo.trim(),
    shipmentDateRaw: shipmentDateRaw.trim(),
    shipmentDate: parseInvoiceDate(shipmentDateRaw),
  }
}

function parseLabelInline(text: string, pattern: RegExp): string {
  const m = text.match(pattern)
  return m?.[1]?.trim() ?? ''
}

type LineHeaderCols = {
  barcodeCol: number
  artNoCol: number
  descCol: number
  qtyCol: number
  unitPriceCol: number
  amountCol: number
}

const EMPTY_LINE_HEADER_COLS: LineHeaderCols = {
  barcodeCol: -1,
  artNoCol: -1,
  descCol: -1,
  qtyCol: -1,
  unitPriceCol: -1,
  amountCol: -1,
}

function scanLineHeaderCols(ws: XLSX.WorkSheet, r: number): LineHeaderCols {
  const ref = ws['!ref']
  if (!ref) return { ...EMPTY_LINE_HEADER_COLS }

  const range = XLSX.utils.decode_range(ref)
  if (r < range.s.r || r > range.e.r) return { ...EMPTY_LINE_HEADER_COLS }

  let barcodeCol = -1
  let artNoCol = -1
  let descCol = -1
  let qtyCol = -1
  let unitPriceCol = -1
  let amountCol = -1

  for (let c = range.s.c; c <= Math.min(range.e.c, 15); c++) {
    const text = cellText(ws, r, c).toLowerCase().replace(/\s+/g, ' ')
    if (!text) continue
    if (barcodeCol < 0 && text === 'barcode') barcodeCol = c
    else if (artNoCol < 0 && /art\s*no\.?/.test(text)) artNoCol = c
    else if (descCol < 0 && /description/.test(text)) descCol = c
    else if (qtyCol < 0 && /quantit/.test(text)) qtyCol = c
    else if (unitPriceCol < 0 && /unit\s*price|unitprice|单价/.test(text)) unitPriceCol = c
    else if (amountCol < 0 && /^amount|金额/.test(text)) amountCol = c
  }

  return { barcodeCol, artNoCol, descCol, qtyCol, unitPriceCol, amountCol }
}

function mergeLineHeaderCols(base: LineHeaderCols, extra: LineHeaderCols): LineHeaderCols {
  return {
    barcodeCol: base.barcodeCol >= 0 ? base.barcodeCol : extra.barcodeCol,
    artNoCol: base.artNoCol >= 0 ? base.artNoCol : extra.artNoCol,
    descCol: base.descCol >= 0 ? base.descCol : extra.descCol,
    qtyCol: base.qtyCol >= 0 ? base.qtyCol : extra.qtyCol,
    unitPriceCol: base.unitPriceCol >= 0 ? base.unitPriceCol : extra.unitPriceCol,
    amountCol: base.amountCol >= 0 ? base.amountCol : extra.amountCol,
  }
}

function effectiveDescCol(cols: LineHeaderCols): number {
  const anchor = Math.max(cols.barcodeCol, cols.artNoCol)
  if (cols.descCol >= 0 && cols.descCol > anchor) return cols.descCol
  if (anchor < 0) return cols.descCol >= 0 ? cols.descCol : 1
  const offset = cols.artNoCol >= 0 && cols.artNoCol > cols.barcodeCol ? 2 : 3
  return anchor + offset
}

function findLineHeaderRow(ws: XLSX.WorkSheet): {
  row: number
  dataStart: number
  barcodeCol: number
  artNoCol: number
  descCol: number
  qtyCol: number
  unitPriceCol: number
  amountCol: number
} | null {
  const ref = ws['!ref']
  if (!ref) return null

  const range = XLSX.utils.decode_range(ref)
  for (let r = range.s.r; r <= Math.min(range.e.r, 25); r++) {
    let merged = { ...EMPTY_LINE_HEADER_COLS }
    let lastHeaderRow = r

    for (let dr = 0; dr <= 4; dr++) {
      const rowCols = scanLineHeaderCols(ws, r + dr)
      const hasCols = Object.values(rowCols).some((col) => col >= 0)
      if (!hasCols) continue
      merged = mergeLineHeaderCols(merged, rowCols)
      lastHeaderRow = Math.max(lastHeaderRow, r + dr)
    }

    if (merged.qtyCol < 0) continue
    if (merged.barcodeCol < 0 && merged.artNoCol < 0) continue

    const sameRowHasProductCols =
      scanLineHeaderCols(ws, r).barcodeCol >= 0 || scanLineHeaderCols(ws, r).artNoCol >= 0
    const dataStart = sameRowHasProductCols ? lastHeaderRow + 2 : lastHeaderRow + 1

    return {
      row: r,
      dataStart,
      barcodeCol: merged.barcodeCol,
      artNoCol: merged.artNoCol,
      descCol: effectiveDescCol(merged),
      qtyCol: merged.qtyCol,
      unitPriceCol: merged.unitPriceCol,
      amountCol: merged.amountCol,
    }
  }

  return null
}

function isProductArtNo(value: string): boolean {
  return /^\d{4,}$/.test(value.trim())
}

/** CI 未填 Art No. 时，从 EAN 条码末 6 位推导（如 8053291560854 → 956085） */
function deriveArtNoFromBarcode(barcode: string): string {
  const digits = barcode.replace(/\D/g, '')
  if (digits.length < 4) return ''
  return digits.length >= 6 ? digits.slice(-6) : digits
}

function resolveArtNo(artNo: string, barcode: string): string {
  const trimmed = artNo.trim()
  if (isProductArtNo(trimmed)) return trimmed
  if (barcode.trim()) return deriveArtNoFromBarcode(barcode)
  return ''
}

function lineHasProductKey(barcode: string, artNo: string): boolean {
  return Boolean(barcode.trim()) || isProductArtNo(artNo)
}

function parseLinesFromSheet(ws: XLSX.WorkSheet, withPacking = false): SeaFreightParseLine[] {
  const header = findLineHeaderRow(ws)
  if (!header) return []

  const ref = ws['!ref']
  if (!ref) return []

  const range = XLSX.utils.decode_range(ref)
  const lines: SeaFreightParseLine[] = []
  const dataStart = header.dataStart

  for (let r = dataStart; r <= range.e.r; r++) {
    const lineNoText = cellText(ws, r, 0)
    const barcode = header.barcodeCol >= 0 ? cellText(ws, r, header.barcodeCol) : ''
    const artNoRaw = header.artNoCol >= 0 ? cellText(ws, r, header.artNoCol) : ''
    const artNo = resolveArtNo(artNoRaw, barcode)

    if (/^total/i.test(lineNoText) || (artNo && /^total/i.test(artNo))) break
    if (!lineHasProductKey(barcode, artNo)) continue

    const productName = cellText(ws, r, header.descCol).replace(/\s+/g, ' ').trim()
    const quantity = cellNumber(ws, r, header.qtyCol) ?? 0
    if (quantity <= 0) continue

    const unitPrice =
      header.unitPriceCol >= 0 ? cellNumber(ws, r, header.unitPriceCol) : undefined
    const amount =
      header.amountCol >= 0
        ? cellNumber(ws, r, header.amountCol)
        : lineAmount(quantity, unitPrice)

    const line: SeaFreightParseLine = {
      rowNo: lines.length + 1,
      barcode,
      artNo,
      productName,
      quantity,
      unitPrice,
      amount,
    }

    if (withPacking) {
      line.cartons = cellNumber(ws, r, header.qtyCol + 1)
      line.grossWeight = cellNumber(ws, r, header.qtyCol + 2)
      line.netWeight = cellNumber(ws, r, header.qtyCol + 3)
      line.cbm = cellNumber(ws, r, header.qtyCol + 4)
    }

    lines.push(line)
  }

  return lines
}

function mergePackingIntoLines(ciLines: SeaFreightParseLine[], plLines: SeaFreightParseLine[]): SeaFreightParseLine[] {
  const plByKey = new Map<string, SeaFreightParseLine>()
  for (const line of plLines) {
    plByKey.set(lineMatchKey(line.barcode, line.artNo), line)
  }

  return ciLines.map((line) => {
    const pl = plByKey.get(lineMatchKey(line.barcode, line.artNo))
    if (!pl) return line
    return {
      ...line,
      cartons: pl.cartons,
      grossWeight: pl.grossWeight,
      netWeight: pl.netWeight,
      cbm: pl.cbm,
    }
  })
}

function lineMatchKey(barcode: string, artNo: string): string {
  return `${normalizeMatchKey(barcode)}::${normalizeMatchKey(artNo)}`
}

function pickSheet(wb: XLSX.WorkBook, names: string[]): XLSX.WorkSheet | undefined {
  for (const name of names) {
    const exact = wb.SheetNames.find((n) => n.toLowerCase() === name.toLowerCase())
    if (exact && wb.Sheets[exact]) return wb.Sheets[exact]
  }
  return undefined
}

/** 检测是否为标准 INV&PL 海运出货模板 */
export function isSeaFreightStandard(buffer: ArrayBuffer): boolean {
  try {
    const wb = XLSX.read(buffer, { type: 'array', sheetRows: 25 })
    let blob = ''
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name]
      if (!ws) continue
      for (const key of Object.keys(ws)) {
        if (key.startsWith('!')) continue
        blob += String(ws[key]?.v ?? '') + ' '
      }
    }
    const hasCiPl =
      /commercial\s*invoice|packing\s*list/i.test(blob) ||
      wb.SheetNames.some((n) => ['ci', 'pl'].includes(n.toLowerCase()))
    const hasBarcode = /barcode/i.test(blob)
    const hasArtNo = /art\s*no\.?/i.test(blob)
    return hasCiPl && (hasBarcode || hasArtNo)
  } catch {
    return false
  }
}

/** 解析标准 INV&PL 海运出货 Excel */
export async function parseSeaFreightExcel(file: File): Promise<SeaFreightParseResult> {
  const buffer = await file.arrayBuffer()
  if (!isSeaFreightStandard(buffer)) {
    throw new Error('不是识别的标准海运 INV&PL 格式（需包含 CI/PL 表，以及 Barcode 或 Art No. 列）')
  }

  const wb = XLSX.read(buffer, { type: 'array', cellDates: true })
  const ciSheet = pickSheet(wb, ['CI']) ?? wb.Sheets[wb.SheetNames[0]]
  const plSheet = pickSheet(wb, ['PL'])

  if (!ciSheet?.['!ref']) {
    throw new Error('Excel 中没有有效的 CI 工作表')
  }

  const meta = scanMeta(ciSheet)
  const ciLines = parseLinesFromSheet(ciSheet, false)
  const plLines = plSheet?.['!ref'] ? parseLinesFromSheet(plSheet, true) : []
  const lines =
    ciLines.length > 0 && plLines.length > 0
      ? mergePackingIntoLines(ciLines, plLines)
      : ciLines.length > 0
        ? ciLines
        : plLines

  if (lines.length === 0) {
    throw new Error('未解析到有效出货明细行')
  }

  const invoiceNo = meta.invoiceNo || file.name.replace(/\.xlsx?$/i, '')

  return {
    invoiceNo,
    containerNo: meta.containerNo,
    shipmentDate: meta.shipmentDate || new Date().toISOString().slice(0, 10),
    shipmentDateRaw: meta.shipmentDateRaw,
    fileName: file.name,
    currency: STANDARD_IMPORT_CURRENCY,
    lines,
  }
}
