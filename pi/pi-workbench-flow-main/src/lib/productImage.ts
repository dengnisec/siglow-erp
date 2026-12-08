import type { InventoryItem, PILine, ProductMaster } from '../types'
import { normalizeStr } from './utils'

export function imageFileStem(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim()
}

/** PI 的 SKU / 产品编号 与 产品明细的 SKU / 产品编号 交叉匹配 */
export function findProductBySkuOrCode(
  sku: string,
  productCode: string,
  products: ProductMaster[],
): ProductMaster | undefined {
  const needles = new Set(
    [sku, productCode].map(normalizeStr).filter((key) => key.length > 0),
  )
  if (needles.size === 0) return undefined

  return products.find((product) => {
    const keys = [product.sku, product.productCode].map(normalizeStr).filter(Boolean)
    return keys.some((key) => needles.has(key))
  })
}

/** 按 SKU / 产品编号 / 图片文件名查找产品（编号可与对方 SKU 或产品编号匹配） */
export function findProductBySkuCodeOrImageName(
  sku: string,
  productCode: string,
  imageName: string,
  products: ProductMaster[],
): ProductMaster | undefined {
  const byKeys = findProductBySkuOrCode(sku, productCode, products)
  if (byKeys) return byKeys

  const stem = normalizeStr(imageFileStem(imageName))
  if (stem) return findProductBySkuOrCode(stem, stem, products)

  return undefined
}

export function resolveProductImage(
  sku: string,
  productCode: string,
  products: ProductMaster[],
): string | undefined {
  const product = findProductBySkuCodeOrImageName(sku, productCode, '', products)
  return product?.productImage
}

export function productHasImage(
  sku: string,
  productCode: string,
  imageName: string,
  products: ProductMaster[],
): boolean {
  return Boolean(findProductBySkuCodeOrImageName(sku, productCode, imageName, products)?.productImage)
}

export type InventoryWithImage = InventoryItem & { productImage?: string }

export function enrichInventoryWithImages(
  inventory: InventoryItem[],
  products: ProductMaster[],
): InventoryWithImage[] {
  return inventory.map((item) => ({
    ...item,
    productImage: resolveProductImage(item.sku, item.productCode, products),
  }))
}

/** 为 PI 明细行补全产品主数据中的图片（按 SKU / 产品编号） */
export function enrichPILinesWithProductImages(
  lines: PILine[],
  products: ProductMaster[],
): { lines: PILine[]; updated: PILine[] } {
  const updated: PILine[] = []
  const next = lines.map((line) => {
    if (line.productImage) return line
    const img = resolveProductImage(line.sku, line.productCode, products)
    if (!img) return line
    const enriched = { ...line, productImage: img }
    updated.push(enriched)
    return enriched
  })
  return { lines: next, updated }
}

export function resolvePILineImage(
  line: Pick<PILine, 'sku' | 'productCode' | 'productImage'>,
  products: ProductMaster[],
): string | undefined {
  return line.productImage ?? resolveProductImage(line.sku, line.productCode, products)
}
