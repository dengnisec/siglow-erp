import * as XLSX from 'xlsx'
import { normalizePILineMoney } from './amountTotals'
import { bytesToDataUrl, readZipEntries, zipEntryText } from './xlsxZip'

export interface SiglowPIParseResult {
  piNo: string
  supplierName: string
  buyerName: string
  piDate: string
  fileName: string
  rows: Record<string, string | number>[]
  imageCount: number
  lineCount: number
}

const COL = {
  no: 0,
  artCode: 1,
  barcode: 2,
  picture: 3,
  description: 4,
  qty: 7,
  unitPrice: 8,
  amount: 9,
} as const

interface LineColumns {
  artCode: number
  barcode: number
  factoryCode: number
  picture: number
  description: number
  qty: number
  unitPrice: number
  amount: number
}

function normalizeHeader(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

function findLineColumns(ws: XLSX.WorkSheet, headerRow: number): LineColumns {
  const ref = ws['!ref']
  const fallback: LineColumns = {
    artCode: COL.artCode,
    barcode: COL.barcode,
    factoryCode: -1,
    picture: COL.picture,
    description: COL.description,
    qty: COL.qty,
    unitPrice: COL.unitPrice,
    amount: COL.amount,
  }
  if (!ref) return fallback

  const range = XLSX.utils.decode_range(ref)
  const found: Partial<Record<keyof LineColumns, number>> = {}

  for (let c = range.s.c; c <= range.e.c; c++) {
    const parts: string[] = []
    for (let r = Math.max(range.s.r, headerRow - 1); r <= headerRow; r++) {
      const text = normalizeHeader(cellText(ws, r, c))
      if (text) parts.push(text)
    }
    const joined = parts.join(' ')
    if (!joined) continue

    if (found.artCode == null && /siglow\s*art\s*code|^art\s*code\b/.test(joined)) {
      found.artCode = c
    } else if (found.barcode == null && /siglow\s*barcode|^barcode\b/.test(joined)) {
      found.barcode = c
    } else if (found.factoryCode == null && /factory\s*code/.test(joined)) {
      found.factoryCode = c
    } else if (
      found.picture == null &&
      (/product\s*picture\b/.test(joined) || /^picture\b/.test(joined))
    ) {
      found.picture = c
    } else if (
      found.description == null &&
      (/goods\s*descriptions?\s*&\s*specifications?/.test(joined) ||
        /descriptions?\s*&\s*specifications?/.test(joined) ||
        /^description\b/.test(joined))
    ) {
      found.description = c
    } else if (found.qty == null && /^qty\b|quantity/.test(joined)) {
      found.qty = c
    } else if (found.unitPrice == null && /unit price|unitprice|单价/.test(joined)) {
      found.unitPrice = c
    } else if (found.amount == null && /^amou?nt\b|total amount|金额/.test(joined)) {
      found.amount = c
    }
  }

  return {
    artCode: found.artCode ?? fallback.artCode,
    barcode: found.barcode ?? fallback.barcode,
    factoryCode: found.factoryCode ?? fallback.factoryCode,
    picture: found.picture ?? fallback.picture,
    description: found.description ?? fallback.description,
    qty: found.qty ?? fallback.qty,
    unitPrice: found.unitPrice ?? fallback.unitPrice,
    amount: found.amount ?? fallback.amount,
  }
}

interface DataColumns {
  qty: number
  unitPrice: number
  amount: number
}

function findDataColumns(ws: XLSX.WorkSheet, headerRow: number): DataColumns {
  const lineCols = findLineColumns(ws, headerRow)
  return { qty: lineCols.qty, unitPrice: lineCols.unitPrice, amount: lineCols.amount }
}

export function findSiglowHeaderRow(ws: XLSX.WorkSheet): number {
  return findHeaderRow(ws)
}

function findHeaderRow(ws: XLSX.WorkSheet): number {
  const ref = ws['!ref']
  if (!ref) return 14

  const range = XLSX.utils.decode_range(ref)
  for (let r = range.s.r; r <= Math.min(range.e.r, 40); r++) {
    const parts: string[] = []
    for (let c = 0; c <= 10; c++) {
      const t = cellText(ws, r, c)
      if (t) parts.push(t.toLowerCase())
    }
    const joined = parts.join(' ')
    if (
      joined.includes('art code') ||
      joined.includes('factory code') ||
      joined.includes('product picture') ||
      joined.includes('goods descriptions') ||
      (joined.includes('siglow') && joined.includes('barcode'))
    ) {
      return r
    }
  }
  return 14
}

function cellText(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell) return ''
  if (cell.v instanceof Date) return cell.v.toISOString().slice(0, 10)
  return String(cell.v ?? cell.w ?? '').trim()
}

function cellFormulaOrText(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell) return ''
  return String(cell.f ?? cell.v ?? cell.w ?? '').trim()
}

function extractDispImgId(text: string): string | undefined {
  const m = text.match(/DISPIMG\s*\(\s*"([^"]+)"/i)
  return m?.[1]
}

function parseLabelValue(text: string, label: RegExp): string {
  const m = text.match(label)
  return m?.[1]?.trim() ?? ''
}

export function scanSiglowPIMetaFromSheet(
  ws: XLSX.WorkSheet,
): Pick<SiglowPIParseResult, 'piNo' | 'piDate' | 'supplierName' | 'buyerName'> {
  return scanSheetMeta(ws)
}

function scanSheetMeta(ws: XLSX.WorkSheet): Pick<SiglowPIParseResult, 'piNo' | 'piDate' | 'supplierName' | 'buyerName'> {
  const ref = ws['!ref']
  if (!ref) return { piNo: '', piDate: '', supplierName: '', buyerName: '' }

  const range = XLSX.utils.decode_range(ref)
  let piNo = ''
  let piDate = ''
  let supplierName = ''
  let buyerName = ''

  for (let r = range.s.r; r <= Math.min(range.e.r, 25); r++) {
    for (let c = range.s.c; c <= Math.min(range.e.c, 12); c++) {
      const text = cellText(ws, r, c)
      if (!text) continue

      if (!piNo) piNo = parseLabelValue(text, /Document\s*No\.?\s*:\s*(.+)$/i)
      if (!piDate) {
        const dateMatch = text.match(/Date\s*:\s*(\d{4}-\d{2}-\d{2})/i)
        if (dateMatch) piDate = dateMatch[1]
      }

      if (/The Seller/i.test(text)) {
        for (let dr = 1; dr <= 3; dr++) {
          const v = cellText(ws, r + dr, c)
          if (v && v.length > 3 && !/^(ADD|TEL|Atten|The Buyer|The Seller)/i.test(v)) {
            supplierName = v
            break
          }
        }
      }

      if (/The Buyer/i.test(text)) {
        for (let dr = 1; dr <= 3; dr++) {
          const v = cellText(ws, r + dr, c)
          if (v && v.length > 2 && !/^(ADD|TEL|Atten|The Buyer|The Seller)/i.test(v)) {
            buyerName = v
            break
          }
        }
      }
    }
  }

  return { piNo, piDate, supplierName, buyerName }
}

function isProductCode(value: string): boolean {
  return /^\d{4,}$/.test(value.trim())
}

function parseWpsCellImages(entries: Map<string, Uint8Array>): Map<string, string> {
  const xml = zipEntryText(entries, 'xl/cellimages.xml')
  const rels = zipEntryText(entries, 'xl/_rels/cellimages.xml.rels')
  if (!xml || !rels) return new Map()

  const relToMedia = new Map<string, string>()
  for (const m of rels.matchAll(/Id="(rId\d+)"[^>]*Target="([^"]+)"/g)) {
    const target = m[2].replace(/^\//, '')
    relToMedia.set(m[1], target.startsWith('xl/') ? target : `xl/${target}`)
  }

  const imageMap = new Map<string, string>()
  for (const block of xml.split(/<etc:cellImage>/)) {
    const idMatch = block.match(/name="(ID_[A-F0-9]+)"/i)
    const embedMatch = block.match(/r:embed="(rId\d+)"/)
    if (!idMatch || !embedMatch) continue

    const mediaPath = relToMedia.get(embedMatch[1])
    if (!mediaPath) continue
    const bytes = entries.get(mediaPath)
    if (!bytes) continue

    imageMap.set(idMatch[1], bytesToDataUrl(bytes, mediaPath))
  }

  return imageMap
}

/** 检测是否为 Siglow / 新朗标准 PI Excel（PROFORMA INVOICE + Siglow Art Code） */
export function isSiglowStandardPI(buffer: ArrayBuffer): boolean {
  try {
    const wb = XLSX.read(buffer, { type: 'array', sheetRows: 25 })
    const ws = wb.Sheets[wb.SheetNames[0]]
    if (!ws) return false

    let blob = ''
    for (const key of Object.keys(ws)) {
      if (key.startsWith('!')) continue
      blob += String(ws[key]?.v ?? '') + ' '
    }
    return (
      /proforma\s*invoice/i.test(blob) &&
      (/siglow\s*art\s*code/i.test(blob) || /siglow\s*barcode/i.test(blob))
    )
  } catch {
    return false
  }
}

export function parseSiglowPIFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
): Promise<SiglowPIParseResult> {
  const file = new File([buffer], fileName, { type: 'application/vnd.ms-excel' })
  return parseSiglowPIExcel(file)
}

/** 解析 Siglow 标准 PI Excel（含 WPS 嵌入图片） */
export async function parseSiglowPIExcel(file: File): Promise<SiglowPIParseResult> {
  const buffer = await file.arrayBuffer()
  if (!isSiglowStandardPI(buffer)) {
    throw new Error('不是识别的标准 PI 格式（需包含 PROFORMA INVOICE 与 Siglow Art Code 表头）')
  }

  const zipEntries = await readZipEntries(buffer)
  const imageById = parseWpsCellImages(zipEntries)

  const wb = XLSX.read(buffer, { type: 'array', cellDates: true })
  const sheetName = wb.SheetNames.find((n) => wb.Sheets[n]?.['!ref']) ?? wb.SheetNames[0]
  const ws = wb.Sheets[sheetName]
  if (!ws?.['!ref']) {
    throw new Error('Excel 中没有有效的工作表数据')
  }

  const meta = scanSheetMeta(ws)
  const piNo = meta.piNo || file.name.replace(/\.xlsx?$/i, '')
  const headerRow = findHeaderRow(ws)
  const lineCols = findLineColumns(ws, headerRow)
  const dataCols = findDataColumns(ws, headerRow)
  const dataStart = headerRow + 1
  const range = XLSX.utils.decode_range(ws['!ref'])
  const rows: Record<string, string | number>[] = []
  const usedImages = new Set<string>()

  for (let r = dataStart; r <= range.e.r; r++) {
    const lineNo = cellText(ws, r, COL.no)
    const artCode = cellText(ws, r, lineCols.artCode)

    if (/^total/i.test(lineNo) || /^total/i.test(artCode)) break
    if (!isProductCode(artCode)) continue

    const picRaw = cellFormulaOrText(ws, r, lineCols.picture)
    const imageId = extractDispImgId(picRaw)
    const productImage = imageId ? imageById.get(imageId) : undefined
    if (productImage) usedImages.add(imageId!)

    const quantity = Number(cellText(ws, r, dataCols.qty)) || 0
    const { unitPrice, totalAmount } = normalizePILineMoney({
      quantity,
      unitPrice: Number(cellText(ws, r, dataCols.unitPrice)) || 0,
    })
    const productNameRaw = cellText(ws, r, lineCols.description).replace(/\s+/g, ' ').trim()
    const productName = /^=?\s*dispimg/i.test(productNameRaw) ? '' : productNameRaw
    const barcode = cellText(ws, r, lineCols.barcode)
    const factoryCode =
      lineCols.factoryCode >= 0 ? cellText(ws, r, lineCols.factoryCode) : ''

    rows.push({
      rowNo: rows.length + 1,
      sku: artCode,
      productCode: barcode,
      supplierProductNo: factoryCode,
      productName,
      productImage: productImage ?? '',
      quantity,
      unitPrice,
      totalAmount,
      remark: '',
    })
  }

  if (rows.length === 0) {
    throw new Error('未解析到有效 PI 明细行，请确认文件格式')
  }

  return {
    piNo,
    supplierName: meta.supplierName,
    buyerName: meta.buyerName,
    piDate: meta.piDate || new Date().toISOString().slice(0, 10),
    fileName: file.name,
    rows,
    imageCount: usedImages.size,
    lineCount: rows.length,
  }
}
