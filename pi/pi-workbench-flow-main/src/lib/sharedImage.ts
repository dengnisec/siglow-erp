export const SHARED_IMAGE_DIR = '图片'

const DATA_URL_RE = /^data:image\//i

export function isDataImageUrl(value?: string | null): boolean {
  return DATA_URL_RE.test(String(value || ''))
}

export function isBlobImageUrl(value?: string | null): boolean {
  return String(value || '').startsWith('blob:')
}

export function isSharedImageRef(value?: string | null): boolean {
  const text = String(value || '').trim()
  if (!text || isDataImageUrl(text) || isBlobImageUrl(text) || text.startsWith('file:')) return false
  return text.startsWith(`${SHARED_IMAGE_DIR}/`) || !text.includes('/')
}

export function normalizeSharedImageRef(value?: string | null): string {
  const text = String(value || '').trim()
  if (!text || isDataImageUrl(text) || isBlobImageUrl(text) || text.includes('data:image')) return ''
  if (text.startsWith(`${SHARED_IMAGE_DIR}/`)) return text
  const fileName = text.replace(/^.*[\\/]/, '')
  if (!fileName || fileName.includes('data:image')) return ''
  return `${SHARED_IMAGE_DIR}/${fileName}`
}

export function shouldPersistImage(value?: string | null): boolean {
  return isDataImageUrl(value) || isBlobImageUrl(value)
}

export function looksLikeEmbeddedImage(value?: string | null): boolean {
  const text = String(value || '').trim()
  if (!text) return false
  if (isDataImageUrl(text) || text.includes('data:image') || text.includes('base64,')) return true
  return text.length > 512 && /^[A-Za-z0-9+/=\r\n]+$/.test(text)
}
