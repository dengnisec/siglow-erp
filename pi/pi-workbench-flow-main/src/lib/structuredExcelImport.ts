import * as XLSX from 'xlsx'
import type { ExcelImportMode } from './importModes'
import type { ImportPreviewRow } from '../types'
import { demandNoFromFileName } from './listDemandImport'
import { parseInvoiceDate, scanSeaFreightMetaFromSheet } from './seaFreightImport'
import { scanSiglowPIMetaFromSheet, findSiglowHeaderRow } from './siglowPiImport'

function cellText(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell) return ''
  if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10)
  return String(cell.v ?? cell.w ?? '').trim()
}

function normalizeHeader(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

function findListDemandHeaderRow(ws: XLSX.WorkSheet): number | null {
  const ref = ws['!ref']
  if (!ref) return null
  const range = XLSX.utils.decode_range(ref)
  const aliases: Record<string, string[]> = {
    reference: ['reference', 'ref', 'sku', 'art code', 'product code'],
    productName: ['product_name', 'product name', 'name', 'description'],
    replenishQty: ['replenish_quantity', 'quantity', 'qty', 'required qty'],
  }

  for (let r = range.s.r; r <= Math.min(range.e.r, 20); r++) {
    const columns: Record<string, number> = {}
    for (let c = range.s.c; c <= range.e.c; c++) {
      const text = normalizeHeader(cellText(ws, r, c).replace(/[^\w\s]/g, ' '))
      if (!text) continue
      for (const [field, names] of Object.entries(aliases)) {
        if (columns[field] != null) continue
        if (names.some((name) => text === name.replace(/_/g, ' ') || text.includes(name.replace(/_/g, ' ')))) {
          columns[field] = c
        }
      }
    }
    if (columns.reference != null && columns.productName != null && columns.replenishQty != null) {
      return r
    }
  }
  return null
}

function findSeaFreightHeaderRow(ws: XLSX.WorkSheet): number | null {
  const ref = ws['!ref']
  if (!ref) return null
  const range = XLSX.utils.decode_range(ref)
  for (let r = range.s.r; r <= Math.min(range.e.r, 25); r++) {
    let barcodeCol = -1
    let artNoCol = -1
    let qtyCol = -1
    for (let dr = 0; dr <= 4; dr++) {
      for (let c = range.s.c; c <= Math.min(range.e.c, 15); c++) {
        const text = normalizeHeader(cellText(ws, r + dr, c))
        if (!text) continue
        if (barcodeCol < 0 && text === 'barcode') barcodeCol = c
        else if (artNoCol < 0 && /art\s*no\.?/.test(text)) artNoCol = c
        else if (qtyCol < 0 && /quantit/.test(text)) qtyCol = c
      }
    }
    if (qtyCol >= 0 && (barcodeCol >= 0 || artNoCol >= 0)) return r
  }
  return null
}

export function detectStructuredHeaderRow(ws: XLSX.WorkSheet, mode: ExcelImportMode): number | null {
  switch (mode) {
    case 'seaFreight':
      return findSeaFreightHeaderRow(ws)
    case 'standardPi':
      return findSiglowHeaderRow(ws)
    case 'demandList':
      return findListDemandHeaderRow(ws)
    default:
      return null
  }
}

function isEmptyColumn3And4Row(preview: ImportPreviewRow, headers: string[]): boolean {
  if (headers.length < 4) return false
  const v3 = String(preview[headers[2]] ?? '').trim()
  const v4 = String(preview[headers[3]] ?? '').trim()
  return !v3 && !v4
}

export function sheetToRowsFromHeaderRow(
  ws: XLSX.WorkSheet,
  headerRow: number,
  dataStartOffset = 1,
): { headers: string[]; rows: ImportPreviewRow[] } {
  const ref = ws['!ref']
  if (!ref) return { headers: [], rows: [] }

  const range = XLSX.utils.decode_range(ref)
  const headers: string[] = []
  for (let c = range.s.c; c <= range.e.c; c++) {
    const text = cellText(ws, headerRow, c)
    headers.push(text || `Column${c + 1}`)
  }

  const rows: ImportPreviewRow[] = []
  const dataStart = headerRow + dataStartOffset
  for (let r = dataStart; r <= range.e.r; r++) {
    const preview: ImportPreviewRow = { _rowIndex: r - headerRow }
    let hasValue = false
    for (let ci = 0; ci < headers.length; ci++) {
      const c = range.s.c + ci
      const value = cellText(ws, r, c)
      preview[headers[ci]] = value
      if (value.trim()) hasValue = true
    }
    if (isEmptyColumn3And4Row(preview, headers)) continue
    if (hasValue) rows.push(preview)
  }

  return { headers, rows }
}

export function scanPiDocumentMetaFromSheet(
  ws: XLSX.WorkSheet,
): { piNo: string; piDate: string } {
  const meta = scanSeaFreightMetaFromSheet(ws)
  return {
    piNo: meta.invoiceNo,
    piDate: meta.shipmentDate || parseInvoiceDate(meta.shipmentDateRaw),
  }
}

export function scanDocumentFieldsForImport(
  ws: XLSX.WorkSheet,
  mode: ExcelImportMode,
  fileName: string,
): Record<string, string> {
  switch (mode) {
    case 'demandList':
      return { demandNo: demandNoFromFileName(fileName) }
    case 'standardPi': {
      const meta = scanSiglowPIMetaFromSheet(ws)
      return {
        piNo: meta.piNo || fileName.replace(/\.xlsx?$/i, ''),
        supplierName: meta.supplierName,
        piDate: meta.piDate || new Date().toISOString().slice(0, 10),
      }
    }
    case 'seaFreight': {
      const meta = scanSeaFreightMetaFromSheet(ws)
      return {
        invoiceNo: meta.invoiceNo || fileName.replace(/\.xlsx?$/i, ''),
        containerNo: meta.containerNo,
        shipmentDate: meta.shipmentDate || parseInvoiceDate(meta.shipmentDateRaw),
      }
    }
    default:
      return {}
  }
}

export function structuredDataStartOffset(mode: ExcelImportMode): number {
  return mode === 'seaFreight' ? 2 : 1
}
