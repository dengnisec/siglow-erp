import { db } from '../db'
import type { DatabaseBackupFile } from './databaseBackup'
import type { PILine, ProductMaster } from '../types'
import { isSharedImageRef, looksLikeEmbeddedImage, normalizeSharedImageRef } from './sharedImage'
import { migrateStoredImageValue } from './sharedImageClient'

function exportableProductImage(value?: string | null): string | undefined {
  const text = String(value || '').trim()
  if (!text || looksLikeEmbeddedImage(text)) return undefined
  if (!isSharedImageRef(text)) return undefined
  return normalizeSharedImageRef(text)
}

async function migrateProductImageForExport(product: ProductMaster): Promise<ProductMaster> {
  const current = String(product.productImage || '').trim()
  if (!current) {
    return { ...product, productImage: undefined }
  }

  if (looksLikeEmbeddedImage(current)) {
    try {
      const ref = await migrateStoredImageValue(product.sku, product.productCode, current)
      const productImage = exportableProductImage(ref)
      await db.products.update(product.id, { productImage })
      return { ...product, productImage }
    } catch {
      await db.products.update(product.id, { productImage: undefined })
      return { ...product, productImage: undefined }
    }
  }

  const productImage = exportableProductImage(current)
  if (productImage !== product.productImage) {
    await db.products.update(product.id, { productImage })
  }
  return { ...product, productImage }
}

async function migratePiLineImageForExport(line: PILine): Promise<void> {
  const current = String(line.productImage || '').trim()
  if (!current || !looksLikeEmbeddedImage(current)) return
  try {
    const ref = await migrateStoredImageValue(line.sku, line.productCode, current)
    const productImage = exportableProductImage(ref)
    await db.piLines.update(line.id, { productImage })
  } catch {
    await db.piLines.update(line.id, { productImage: undefined })
  }
}

function scrubEmbeddedImagesDeep<T>(value: T): T {
  if (typeof value === 'string') {
    if (looksLikeEmbeddedImage(value) || value.includes('data:image')) {
      return undefined as T
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubEmbeddedImagesDeep(item)) as T
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'productImage') {
        out[key] = exportableProductImage(typeof child === 'string' ? child : undefined)
        continue
      }
      const scrubbed = scrubEmbeddedImagesDeep(child)
      if (scrubbed !== undefined) out[key] = scrubbed
    }
    return out as T
  }
  return value
}

function finalizeBackupForExport(backup: DatabaseBackupFile): DatabaseBackupFile {
  const withoutLineImages: DatabaseBackupFile = {
    ...backup,
    data: {
      ...backup.data,
      products: backup.data.products.map((product) => ({
        ...product,
        productImage: exportableProductImage(product.productImage),
      })),
      piLines: backup.data.piLines.map((line) => {
        const { productImage: _removed, ...rest } = line
        return rest as PILine
      }),
    },
  }
  return scrubEmbeddedImagesDeep(withoutLineImages)
}

export async function prepareBackupForSyncExport(backup: DatabaseBackupFile): Promise<DatabaseBackupFile> {
  const needsImageFolder = backup.data.products.some((product) =>
    looksLikeEmbeddedImage(product.productImage),
  ) || backup.data.piLines.some((line) => looksLikeEmbeddedImage(line.productImage))

  if (needsImageFolder && window.desktop?.sync) {
    const settings = await window.desktop.sync.getSettings()
    if (!settings.folderPath?.trim()) {
      throw new Error('检测到内嵌图片，请先在同步设置中配置坚果云目录后再导出。')
    }
  }

  const products = await Promise.all(backup.data.products.map((product) => migrateProductImageForExport(product)))
  await Promise.all(backup.data.piLines.map((line) => migratePiLineImageForExport(line)))

  return finalizeBackupForExport({
    ...backup,
    data: {
      ...backup.data,
      products,
      piLines: backup.data.piLines,
    },
  })
}

export async function migrateLegacyEmbeddedImages(): Promise<{ products: number; piLines: number }> {
  if (!window.desktop?.migrateSharedImage) return { products: 0, piLines: 0 }

  let products = 0
  let piLines = 0

  const allProducts = await db.products.toArray()
  for (const product of allProducts) {
    if (!looksLikeEmbeddedImage(product.productImage)) continue
    try {
      const ref = await migrateStoredImageValue(product.sku, product.productCode, product.productImage)
      const productImage = exportableProductImage(ref)
      if (productImage) {
        await db.products.update(product.id, { productImage })
        products += 1
      } else {
        await db.products.update(product.id, { productImage: undefined })
      }
    } catch {
      await db.products.update(product.id, { productImage: undefined })
    }
  }

  const allLines = await db.piLines.toArray()
  for (const line of allLines) {
    if (!looksLikeEmbeddedImage(line.productImage)) continue
    try {
      const ref = await migrateStoredImageValue(line.sku, line.productCode, line.productImage)
      const productImage = exportableProductImage(ref)
      await db.piLines.update(line.id, { productImage })
      piLines += 1
    } catch {
      await db.piLines.update(line.id, { productImage: undefined })
    }
  }

  return { products, piLines }
}

export function isSharedImageReady(): boolean {
  return Boolean(window.desktop?.writeSharedImage && window.desktop?.migrateSharedImage)
}
