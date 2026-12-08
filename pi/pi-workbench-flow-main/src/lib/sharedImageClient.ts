import {
  isDataImageUrl,
  isSharedImageRef,
  looksLikeEmbeddedImage,
  normalizeSharedImageRef,
  shouldPersistImage,
} from './sharedImage'

export async function resolveImageDisplaySrc(value?: string | null): Promise<string> {
  const text = String(value || '').trim()
  if (!text) return ''
  if (isDataImageUrl(text) || text.startsWith('file:') || text.startsWith('blob:') || text.startsWith('http')) {
    return text
  }
  if (!window.desktop?.resolveSharedImageUrl) return ''
  const ref = isSharedImageRef(text) ? normalizeSharedImageRef(text) : ''
  if (!ref) return ''
  return window.desktop.resolveSharedImageUrl(ref)
}

export async function persistProductImage(
  sku: string,
  productCode: string,
  imageValue: string,
): Promise<string> {
  const trimmed = String(imageValue || '').trim()
  if (!trimmed) return ''
  if (isSharedImageRef(trimmed)) return normalizeSharedImageRef(trimmed)
  if (!shouldPersistImage(trimmed) || !window.desktop?.writeSharedImage) return trimmed

  if (isDataImageUrl(trimmed)) {
    return window.desktop.writeSharedImage({ sku, productCode, dataUrl: trimmed })
  }

  if (trimmed.startsWith('blob:')) {
    const response = await fetch(trimmed)
    const blob = await response.blob()
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'))
      reader.readAsDataURL(blob)
    })
    if (!isDataImageUrl(dataUrl)) return trimmed
    return window.desktop.writeSharedImage({ sku, productCode, dataUrl })
  }

  return trimmed
}

export async function migrateStoredImageValue(
  sku: string,
  productCode: string,
  productImage?: string | null,
): Promise<string | undefined> {
  const trimmed = String(productImage || '').trim()
  if (!trimmed) return undefined
  if (isSharedImageRef(trimmed)) return normalizeSharedImageRef(trimmed)
  if (!looksLikeEmbeddedImage(trimmed)) return undefined
  if (!window.desktop?.migrateSharedImage) return undefined
  const ref = await window.desktop.migrateSharedImage({ sku, productCode, productImage: trimmed })
  return ref || undefined
}

export async function findSharedImageForProduct(
  sku: string,
  productCode: string,
): Promise<string | null> {
  if (!window.desktop?.findSharedImageRef) return null
  return window.desktop.findSharedImageRef({ sku, productCode })
}
