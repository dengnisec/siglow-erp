import { uid } from '../db'
import type { PILine, SeaShipment, SeaShipmentLine } from '../types'
import { lineAmount, roundCbm, roundMoney, roundUnitPrice, roundWeight } from './amountTotals'
import { STANDARD_IMPORT_CURRENCY } from './currencySettings'
import { matchSeaLineToPiLines, SkuAliasIndex, EMPTY_SKU_ALIAS_INDEX } from './skuAlias'

export interface SeaFreightParseLine {
  rowNo: number
  barcode: string
  artNo: string
  productName: string
  quantity: number
  unitPrice?: number
  amount?: number
  cartons?: number
  grossWeight?: number
  netWeight?: number
  cbm?: number
}

export interface SeaFreightParseResult {
  invoiceNo: string
  containerNo: string
  shipmentDate: string
  shipmentDateRaw: string
  fileName: string
  currency: string
  lines: SeaFreightParseLine[]
}

export interface SeaFreightMatchResult {
  line: SeaFreightParseLine
  matchedPiLines: PILine[]
  candidatePiLines: PILine[]
  matchedPiIds: string[]
  matchConfidence: SeaShipmentLine['matchConfidence']
  matchWarnings: string[]
  candidatePiLineIds: string[]
}

export interface SeaFreightImportPreview {
  parsed: SeaFreightParseResult
  matches: SeaFreightMatchResult[]
  matchedLineCount: number
  unmatchedLineCount: number
  affectedPiIds: string[]
}

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
}

export function parseInvoiceDate(raw: string): string {
  const text = raw.trim()
  if (!text) return ''

  const m = text.match(/([A-Za-z]{3})\.?\s*(\d{1,2}),?\s*(\d{4})/)
  if (m) {
    const month = MONTH_MAP[m[1].toLowerCase().slice(0, 3)]
    if (month !== undefined) {
      const d = new Date(Number(m[3]), month, Number(m[2]))
      if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10)
    }
  }

  const iso = text.match(/(\d{4}-\d{2}-\d{2})/)
  if (iso) return iso[1]

  const d = new Date(text)
  return isNaN(d.getTime()) ? text : d.toISOString().slice(0, 10)
}

export function matchSeaFreightLinesToPI(
  lines: SeaFreightParseLine[],
  allPiLines: PILine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): SeaFreightMatchResult[] {
  return lines.map((line) => {
    const result = matchSeaLineToPiLines(line.barcode, line.artNo, allPiLines, aliasIndex)
    return {
      line,
      matchedPiLines: result.confirmedPiLines,
      candidatePiLines: result.candidatePiLines,
      matchedPiIds: result.matchedPiIds,
      matchConfidence: result.matchConfidence,
      matchWarnings: result.matchWarnings,
      candidatePiLineIds: result.candidatePiLineIds,
    }
  })
}

export function buildSeaFreightPreview(
  parsed: SeaFreightParseResult,
  allPiLines: PILine[],
  aliasIndex: SkuAliasIndex = EMPTY_SKU_ALIAS_INDEX,
): SeaFreightImportPreview {
  const matches = matchSeaFreightLinesToPI(parsed.lines, allPiLines, aliasIndex)
  const matchedLineCount = matches.filter((m) => m.matchedPiLines.length > 0).length
  const affectedPiIds = [...new Set(matches.flatMap((m) => m.matchedPiIds))]

  return {
    parsed,
    matches,
    matchedLineCount,
    unmatchedLineCount: matches.length - matchedLineCount,
    affectedPiIds,
  }
}

export function applySeaFreightDocumentFields(
  preview: SeaFreightImportPreview,
  fields: Partial<Pick<SeaFreightParseResult, 'invoiceNo' | 'containerNo' | 'shipmentDate'>>,
): SeaFreightImportPreview {
  return {
    ...preview,
    parsed: {
      ...preview.parsed,
      invoiceNo: fields.invoiceNo?.trim() || preview.parsed.invoiceNo,
      containerNo: fields.containerNo?.trim() || preview.parsed.containerNo,
      shipmentDate: fields.shipmentDate?.trim() || preview.parsed.shipmentDate,
    },
  }
}

export function buildSeaFreightParseResultFromMapped(
  rows: Record<string, string | number>[],
  document: { invoiceNo: string; containerNo: string; shipmentDate: string; fileName: string },
): SeaFreightParseResult {
  const lines: SeaFreightParseLine[] = rows
    .map((row, index) => {
      const barcode = String(row.barcode ?? row.productCode ?? '')
      let artNo = String(row.artNo ?? '').trim()
      if (!/^\d{4,}$/.test(artNo) && barcode) {
        const digits = barcode.replace(/\D/g, '')
        if (digits.length >= 6) artNo = digits.slice(-6)
      }
      const quantity = Number(row.quantity) || 0
      if (quantity <= 0) return null
      if (!/^\d{4,}$/.test(artNo) && !barcode.trim()) return null

      const unitPriceRaw = row.unitPrice
      const unitPrice =
        unitPriceRaw !== undefined && unitPriceRaw !== '' ? Number(unitPriceRaw) : undefined
      const amountRaw = row.amount
      const amount = amountRaw !== undefined && amountRaw !== '' ? Number(amountRaw) : undefined

      const line: SeaFreightParseLine = {
        rowNo: index + 1,
        barcode,
        artNo,
        productName: String(row.productName ?? ''),
        quantity,
        unitPrice:
          unitPrice !== undefined && Number.isFinite(unitPrice) ? roundUnitPrice(unitPrice) : undefined,
        amount: amount !== undefined && Number.isFinite(amount) ? roundMoney(amount) : undefined,
      }

      if (row.cartons !== undefined && row.cartons !== '') {
        line.cartons = Number(row.cartons)
      }
      if (row.grossWeight !== undefined && row.grossWeight !== '') {
        line.grossWeight = roundWeight(Number(row.grossWeight))
      }
      if (row.netWeight !== undefined && row.netWeight !== '') {
        line.netWeight = roundWeight(Number(row.netWeight))
      }
      if (row.cbm !== undefined && row.cbm !== '') {
        line.cbm = roundCbm(Number(row.cbm))
      }

      return line
    })
    .filter((line): line is SeaFreightParseLine => line != null)

  if (lines.length === 0) {
    throw new Error('未解析到有效出货明细行，请检查字段映射')
  }

  const containerNo = document.containerNo.trim()
  if (!containerNo) {
    throw new Error('未找到柜号，请在单据信息中填写 Container No.')
  }

  return {
    invoiceNo: document.invoiceNo.trim() || document.fileName.replace(/\.xlsx?$/i, ''),
    containerNo,
    shipmentDate: document.shipmentDate.trim() || new Date().toISOString().slice(0, 10),
    shipmentDateRaw: document.shipmentDate,
    fileName: document.fileName,
    currency: STANDARD_IMPORT_CURRENCY,
    lines,
  }
}

export function buildSeaShipmentRecords(
  preview: SeaFreightImportPreview,
  options?: { inTransitStatus?: SeaShipment['inTransitStatus'] },
): { shipment: SeaShipment; lines: SeaShipmentLine[] } {
  const { parsed } = preview
  const goodsTotalAmount = roundMoney(
    parsed.lines.reduce(
      (sum, line) => sum + lineAmount(line.quantity, line.unitPrice, line.amount),
      0,
    ),
  )

  const shipment: SeaShipment = {
    id: uid('ship'),
    invoiceNo: parsed.invoiceNo,
    containerNo: parsed.containerNo,
    shipmentDate: parsed.shipmentDate,
    fileName: parsed.fileName,
    importedAt: new Date().toISOString(),
    inTransitStatus: options?.inTransitStatus ?? 'shipped',
    warehouseArrivalStatus: '',
    goodsTotalAmount,
    currency: STANDARD_IMPORT_CURRENCY,
    freightCurrency: STANDARD_IMPORT_CURRENCY,
    remark: parsed.shipmentDateRaw ? `原始日期: ${parsed.shipmentDateRaw}` : undefined,
  }

  const lines: SeaShipmentLine[] = preview.matches.map((match, index) => ({
    id: uid('shipline'),
    shipmentId: shipment.id,
    rowNo: index + 1,
    barcode: match.line.barcode,
    artNo: match.line.artNo,
    productName: match.line.productName,
    quantity: match.line.quantity,
    unitPrice: match.line.unitPrice,
    amount: match.line.amount,
    cartons: match.line.cartons,
    grossWeight: match.line.grossWeight,
    netWeight: match.line.netWeight,
    cbm: match.line.cbm,
    matchedPiLineIds: match.matchedPiLines.map((l) => l.id),
    matchedPiIds: match.matchedPiIds,
    candidatePiLineIds: match.candidatePiLineIds,
    matchConfidence: match.matchConfidence ?? (match.matchedPiLines.length > 0 ? 'exact_barcode' : 'none'),
    matchWarnings: match.matchWarnings,
  }))

  shipment.lineCount = lines.length

  return { shipment, lines }
}
