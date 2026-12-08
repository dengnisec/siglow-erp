import type { DataSourceType, InventoryItem, OrderDemand, PILine, ProductMaster } from '../types'
import {
  buildCatalogIndex,
  buildPIImageImportCatalog,
  inferFromFilename,
  lookupCatalogByFilenameStem,
  matchToCatalog,
  type CatalogEntry,
  type CatalogIndex,
  type CatalogMatchResult,
} from './catalogMatch'
import { productHasImage, imageFileStem } from './productImage'
import { fileToObjectUrl, parallelMap, throttle } from './parallel'
import { normalizeMatchKey, normalizeStr } from './utils'

export type ImageMatchStatus = 'sku_matched' | 'code_matched' | 'unmatched' | 'manual' | 'pending'

/** 并行处理并发数 */
const IMPORT_CONCURRENCY = 12

export interface ImageImportItem {
  id: string
  imageUrl: string
  imageName: string
  sku: string
  productCode: string
  productName: string
  supplierProductNo: string
  quantity: string
  unitPrice: string
  totalAmount: string
  currency: string
  deliveryDate: string
  packingInfo: string
  remark: string
  uncertainFields: string[]
  matchStatus: ImageMatchStatus
  matchedProductId?: string
  matchedDemandId?: string
  matchedInventoryId?: string
  matchedPILineId?: string
  matchSource?: CatalogEntry['source']
  matchLabel: string
}

export interface ImageMatchOptions {
  products?: ProductMaster[]
  demands?: OrderDemand[]
  inventory?: InventoryItem[]
  piLines?: PILine[]
  /** 当前 PI id：同键冲突时优先匹配当前 PI 行 */
  preferredPiId?: string
  /** PI 图片导入：匹配全部 PI 明细 + 产品明细（PI 优先） */
  matchTarget?: 'catalog' | 'pi'
}

export function buildImageMatchCatalog(options: ImageMatchOptions): CatalogIndex {
  if (options.matchTarget === 'pi') {
    return buildPIImageImportCatalog(
      options.products ?? [],
      options.piLines ?? [],
      options.preferredPiId,
    )
  }
  return buildCatalogIndex(options.products ?? [], options.demands ?? [], options.inventory ?? [])
}

function fieldsFromCatalogMatch(
  match: CatalogMatchResult,
  base: Omit<ImageImportItem, 'id' | 'imageUrl' | 'imageName' | 'matchStatus' | 'matchLabel' | 'matchedProductId' | 'matchedDemandId' | 'matchedInventoryId' | 'matchedPILineId' | 'matchSource' | 'uncertainFields'>,
  matchStatus: ImageMatchStatus,
  matchLabel: string,
  uncertainFields: string[] = [],
): Omit<ImageImportItem, 'id' | 'imageUrl' | 'imageName'> {
  return {
    ...base,
    sku: match.sku || base.sku,
    productCode: match.productCode || base.productCode,
    productName: match.productName || base.productName,
    supplierProductNo: match.supplierProductNo || base.supplierProductNo,
    uncertainFields,
    matchStatus,
    matchLabel,
    matchedProductId: match.matchedProductId,
    matchedDemandId: match.matchedDemandId,
    matchedInventoryId: match.matchedInventoryId,
    matchedPILineId: match.matchedPILineId,
    matchSource: match.matchSource,
  }
}

const IMAGE_IMPORT_FIELDS = [
  'sku',
  'productCode',
  'productName',
  'supplierProductNo',
  'quantity',
  'unitPrice',
  'totalAmount',
  'currency',
  'deliveryDate',
  'packingInfo',
  'remark',
] as const

/** OCR 接口预留 — 文件名已匹配时跳过 OCR；接入真实 OCR 时在此实现 */
async function extractFieldsFromImageOCR(
  _file: File,
): Promise<{ sku: string; productCode: string; uncertainFields: string[] }> {
  return { sku: '', productCode: '', uncertainFields: ['sku', 'productCode'] }
}

function resolveImageItem(
  file: File,
  index: number,
  catalog: CatalogIndex,
  ocr: { sku: string; productCode: string; uncertainFields: string[] },
  isPiImageImport = false,
): Omit<ImageImportItem, 'id' | 'imageUrl' | 'imageName'> {
  const fromFilename = inferFromFilename(file.name, catalog)

  if (fromFilename) {
    const match = matchToCatalog(fromFilename.sku, fromFilename.productCode, catalog)
    const status: ImageMatchStatus =
      match.matchStatus === 'sku_matched' || match.matchStatus === 'code_matched'
        ? match.matchStatus
        : fromFilename.matchBy === 'sku'
          ? 'sku_matched'
          : 'code_matched'
    return fieldsFromCatalogMatch(
      match,
      {
        sku: fromFilename.sku,
        productCode: fromFilename.productCode,
        productName: fromFilename.productName,
        supplierProductNo: fromFilename.supplierProductNo,
        quantity: '',
        unitPrice: '',
        totalAmount: '',
        currency: 'CNY',
        deliveryDate: '',
        packingInfo: '',
        remark: '',
      },
      status,
      match.matchStatus === 'sku_matched' || match.matchStatus === 'code_matched'
        ? match.matchLabel
        : fromFilename.label,
    )
  }

  const stem = imageFileStem(file.name)
  const stemNorm = normalizeStr(stem)
  if (stemNorm) {
    const byStem = lookupCatalogByFilenameStem(stem, catalog)
    if (byStem) {
      return fieldsFromCatalogMatch(
        byStem,
        {
          sku: byStem.sku,
          productCode: byStem.productCode,
          productName: byStem.productName || `图片 ${index + 1}`,
          supplierProductNo: byStem.supplierProductNo,
          quantity: '',
          unitPrice: '',
          totalAmount: '',
          currency: 'CNY',
          deliveryDate: '',
          packingInfo: '',
          remark: '',
        },
        byStem.matchStatus,
        byStem.matchLabel,
      )
    }
    return {
      sku: '',
      productCode: stem,
      productName: `图片 ${index + 1}`,
      supplierProductNo: '',
      quantity: '',
      unitPrice: '',
      totalAmount: '',
      currency: 'CNY',
      deliveryDate: '',
      packingInfo: '',
      remark: '',
      uncertainFields: ['sku'],
      matchStatus: 'pending',
      matchLabel: isPiImageImport
        ? `文件名作为产品编号: ${stem}（待匹配 PI 明细或产品明细）`
        : `文件名作为产品编号: ${stem}`,
    }
  }

  const sku = ocr.sku.trim()
  const productCode = ocr.productCode.trim()
  if (sku || productCode) {
    const match = matchToCatalog(sku, productCode, catalog)
    if (match.matchStatus === 'sku_matched' || match.matchStatus === 'code_matched') {
      return fieldsFromCatalogMatch(
        match,
        {
          sku: match.sku,
          productCode: match.productCode,
          productName: match.productName,
          supplierProductNo: match.supplierProductNo,
          quantity: '',
          unitPrice: '',
          totalAmount: '',
          currency: 'CNY',
          deliveryDate: '',
          packingInfo: '',
          remark: '',
        },
        match.matchStatus,
        match.matchLabel,
      )
    }
    return {
      sku,
      productCode,
      productName: `图片 ${index + 1}`,
      supplierProductNo: '',
      quantity: '',
      unitPrice: '',
      totalAmount: '',
      currency: 'CNY',
      deliveryDate: '',
      packingInfo: '',
      remark: '',
      uncertainFields: ocr.uncertainFields,
      matchStatus: 'unmatched',
      matchLabel: match.matchLabel,
    }
  }

  return {
    sku: '',
    productCode: '',
    productName: `图片 ${index + 1}`,
    supplierProductNo: '',
    quantity: '',
    unitPrice: '',
    totalAmount: '',
    currency: 'CNY',
    deliveryDate: '',
    packingInfo: '',
    remark: '',
    uncertainFields: ['sku', 'productCode'],
    matchStatus: 'pending',
    matchLabel:
      catalog.byKey.size === 0
        ? isPiImageImport
          ? '请先导入 PI 明细或产品明细，再上传图片（文件名含 SKU 或产品编号）'
          : '请先导入产品明细 / 下单需求 / 库存，再上传图片（文件名含 SKU 或产品编号可自动匹配）'
        : isPiImageImport
          ? '未匹配到 PI 明细或产品明细，请核对 SKU / 产品编号或手动选择'
          : '未能从文件名或 OCR 识别 SKU / 产品编号，请手动选择',
  }
}

export function matchImageItem(
  item: Pick<ImageImportItem, 'sku' | 'productCode' | 'imageName'>,
  options: ImageMatchOptions,
): Pick<
  ImageImportItem,
  | 'matchStatus'
  | 'matchLabel'
  | 'matchedProductId'
  | 'matchedDemandId'
  | 'matchedInventoryId'
  | 'matchedPILineId'
  | 'matchSource'
  | 'productName'
  | 'supplierProductNo'
  | 'sku'
  | 'productCode'
> {
  const catalog = buildImageMatchCatalog(options)
  let match = matchToCatalog(item.sku, item.productCode, catalog)

  if (match.matchStatus !== 'sku_matched' && match.matchStatus !== 'code_matched' && item.imageName) {
    const fromName = lookupCatalogByFilenameStem(imageFileStem(item.imageName), catalog)
    if (fromName) match = fromName
  }

  if (match.matchStatus === 'sku_matched' || match.matchStatus === 'code_matched') {
    return {
      sku: match.sku,
      productCode: match.productCode,
      productName: match.productName,
      supplierProductNo: match.supplierProductNo,
      matchStatus: match.matchStatus,
      matchLabel: match.matchLabel,
      matchedProductId: match.matchedProductId,
      matchedDemandId: match.matchedDemandId,
      matchedInventoryId: match.matchedInventoryId,
      matchedPILineId: match.matchedPILineId,
      matchSource: match.matchSource,
    }
  }

  return {
    sku: item.sku,
    productCode: item.productCode,
    productName: '',
    supplierProductNo: '',
    matchStatus: match.matchStatus === 'pending' ? 'pending' : 'unmatched',
    matchLabel: match.matchLabel,
  }
}

export async function processImageFiles(
  files: File[],
  options: ImageMatchOptions,
  onProgress?: (progress: ImageImportProgress) => void,
): Promise<{ items: ImageImportItem[]; fileByItemId: Map<string, File> }> {
  const catalog = buildImageMatchCatalog(options)
  const isPiImageImport = options.matchTarget === 'pi'
  const total = files.length
  const baseId = Date.now()
  const fileByItemId = new Map<string, File>()

  const emit = throttle((p: ImageImportProgress) => onProgress?.(p), 50)

  // 第一轮：同步文件名匹配，分出需 OCR 的文件
  const filenameMatched = new Set<number>()
  for (let i = 0; i < files.length; i++) {
    if (inferFromFilename(files[i].name, catalog)) filenameMatched.add(i)
  }

  emit({ phase: 'reading', currentIndex: 0, total, fileName: '批量加载图片...', percent: 5 })

  // 并行：生成预览 URL（blob，即时）+ 按需 OCR
  const processed = await parallelMap(
    files,
    IMPORT_CONCURRENCY,
    async (file, i) => {
      const imageUrl = fileToObjectUrl(file)
      const skipOcr = filenameMatched.has(i)
      const ocr = skipOcr ? { sku: '', productCode: '', uncertainFields: [] as string[] } : await extractFieldsFromImageOCR(file)
      const resolved = resolveImageItem(file, i, catalog, ocr, isPiImageImport)
      const id = `img_${baseId}_${i}`

      emit({
        phase: skipOcr ? 'matching' : 'recognizing',
        currentIndex: i + 1,
        total,
        fileName: file.name,
        percent: Math.round(((i + 1) / total) * 95),
      })

      return { id, file, imageUrl, ...resolved }
    },
    (done, t) => {
      emit({
        phase: 'matching',
        currentIndex: done,
        total: t,
        fileName: files[done - 1]?.name ?? '',
        percent: Math.round((done / t) * 95),
      })
    },
  )

  const items: ImageImportItem[] = processed.map((p) => {
    fileByItemId.set(p.id, p.file)
    return {
      id: p.id,
      imageUrl: p.imageUrl,
      imageName: p.file.name,
      sku: p.sku,
      productCode: p.productCode,
      productName: p.productName,
      supplierProductNo: p.supplierProductNo,
      quantity: p.quantity,
      unitPrice: p.unitPrice,
      totalAmount: p.totalAmount,
      currency: p.currency,
      deliveryDate: p.deliveryDate,
      packingInfo: p.packingInfo,
      remark: p.remark,
      uncertainFields: p.uncertainFields,
      matchStatus: p.matchStatus,
      matchLabel: p.matchLabel,
      matchedProductId: p.matchedProductId,
      matchedDemandId: p.matchedDemandId,
      matchedInventoryId: p.matchedInventoryId,
      matchedPILineId: p.matchedPILineId,
      matchSource: p.matchSource,
    }
  })

  emit({ phase: 'complete', currentIndex: total, total, fileName: '', percent: 100 })

  const rematched = items.map((item) => {
    if (item.matchStatus === 'sku_matched' || item.matchStatus === 'code_matched' || item.matchStatus === 'manual') {
      return item
    }
    return rematchImageItem(item, options)
  })

  return { items: rematched, fileByItemId }
}

export function rematchImageItem(item: ImageImportItem, options: ImageMatchOptions): ImageImportItem {
  const match = matchImageItem(item, options)
  const matched = match.matchStatus === 'sku_matched' || match.matchStatus === 'code_matched'
  return {
    ...item,
    ...match,
    productName: match.productName || item.productName,
    supplierProductNo: match.supplierProductNo || item.supplierProductNo,
    uncertainFields: matched
      ? item.uncertainFields.filter((f) => f !== 'sku' && f !== 'productCode')
      : item.uncertainFields,
  }
}

export function imageItemsToRows(items: ImageImportItem[]): Record<string, string | number>[] {
  return items.map((item) => {
    const row: Record<string, string | number> = {
      productImage: item.imageUrl,
      imageName: item.imageName,
      matchedProductId: item.matchedProductId ?? '',
      matchedDemandId: item.matchedDemandId ?? '',
      matchedPILineId: item.matchedPILineId ?? '',
    }
    for (const field of IMAGE_IMPORT_FIELDS) {
      row[field] = item[field as keyof typeof item] as string
    }
    return row
  })
}

export const IMAGE_PRIMARY_FIELDS = ['sku', 'productCode'] as const

export function getImageImportHint(sourceType: DataSourceType, catalogCount: number): string {
  const tip =
    catalogCount > 0
      ? `当前可匹配 ${catalogCount} 条记录。建议文件名包含 SKU 或产品编号，如 SKU-A001.jpg`
      : '请先导入 Excel 数据，再上传图片以便自动匹配'
  switch (sourceType) {
    case 'product':
      return `上传图片后将按文件名自动匹配产品明细的 SKU / 产品编号。${tip}`
    case 'pi':
      return catalogCount > 0
        ? `上传图片后将按文件名自动匹配全部 PI 明细或产品明细的 SKU / 产品编号（共 ${catalogCount} 个可匹配键，当前 PI 同键优先）。建议文件名与产品编号一致，如 956002.jpg。已有图片的将自动跳过`
        : '请先导入 PI 明细或产品明细，再上传图片以便按文件名自动匹配'
    default:
      return tip
  }
}

export const MATCH_STATUS_LABELS: Record<ImageMatchStatus, string> = {
  sku_matched: 'SKU 已匹配',
  code_matched: '编号已匹配',
  unmatched: '未匹配',
  manual: '手动确认',
  pending: '待填写',
}

export const MATCH_STATUS_COLORS: Record<ImageMatchStatus, string> = {
  sku_matched: 'bg-green-100 text-green-800 ring-green-200',
  code_matched: 'bg-emerald-100 text-emerald-800 ring-emerald-200',
  unmatched: 'bg-red-100 text-red-800 ring-red-200',
  manual: 'bg-indigo-100 text-indigo-800 ring-indigo-200',
  pending: 'bg-amber-100 text-amber-800 ring-amber-200',
}

export type ImageImportPhase = 'reading' | 'recognizing' | 'matching' | 'complete'

export interface ImageImportProgress {
  phase: ImageImportPhase
  currentIndex: number
  total: number
  fileName: string
  percent: number
}

export const PHASE_LABELS: Record<ImageImportPhase, string> = {
  reading: '读取图片',
  recognizing: 'OCR 识别',
  matching: 'SKU / 编号匹配',
  complete: '处理完成',
}

export function isImageItemMatched(item: ImageImportItem): boolean {
  return item.matchStatus === 'sku_matched' || item.matchStatus === 'code_matched' || item.matchStatus === 'manual'
}

/** 待核对：未自动匹配且未手动确认 */
export function isImageItemUnmatched(item: ImageImportItem): boolean {
  return item.matchStatus === 'unmatched' || item.matchStatus === 'pending'
}

/** PI 图片导入：PI 行或产品明细已有图片则跳过 */
export function shouldSkipImageForPIImport(
  item: ImageImportItem,
  piLines: PILine[],
  products: ProductMaster[],
): boolean {
  return (
    shouldSkipImageForExistingPILine(item, piLines) ||
    shouldSkipImageForExistingProduct(item, products)
  )
}

/** PI 明细行是否已有图片 */
export function shouldSkipImageForExistingPILine(
  item: ImageImportItem,
  piLines: PILine[],
): boolean {
  if (item.matchedPILineId) {
    const line = piLines.find((l) => l.id === item.matchedPILineId)
    if (line?.productImage) return true
  }
  const skuNorm = normalizeMatchKey(item.sku)
  const codeNorm = normalizeMatchKey(item.productCode)
  return piLines.some(
    (l) =>
      l.productImage &&
      ((skuNorm && normalizeMatchKey(l.sku) === skuNorm) ||
        (codeNorm && normalizeMatchKey(l.productCode) === codeNorm)),
  )
}

/** 目标产品是否已有图片（按 SKU / 编号 / 文件名） */
export function shouldSkipImageForExistingProduct(
  item: ImageImportItem,
  products: ProductMaster[],
): boolean {
  if (item.matchedProductId) {
    const p = products.find((x) => x.id === item.matchedProductId)
    if (p?.productImage) return true
  }
  return productHasImage(item.sku, item.productCode, item.imageName, products)
}
