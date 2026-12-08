const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const IMAGE_SUBDIR = '图片'
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif']
const DATA_URL_RE = /^data:image\/([\w+.-]+);base64,(.+)$/i

function sanitizeFileStem(value) {
  return String(value || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .slice(0, 120)
}

function uniqueStems(sku, productCode) {
  const stems = []
  for (const raw of [sku, productCode]) {
    const stem = sanitizeFileStem(raw)
    if (stem && !stems.includes(stem)) stems.push(stem)
  }
  return stems
}

function extensionFromMime(mime) {
  const normalized = String(mime || '').toLowerCase()
  if (normalized.includes('png')) return '.png'
  if (normalized.includes('webp')) return '.webp'
  if (normalized.includes('gif')) return '.gif'
  return '.jpg'
}

function parseDataUrl(dataUrl) {
  const match = String(dataUrl || '').match(DATA_URL_RE)
  if (!match) return null
  return { mime: match[1], buffer: Buffer.from(match[2], 'base64') }
}

function isDataImageUrl(value) {
  return DATA_URL_RE.test(String(value || ''))
}

function isSharedImageRef(value) {
  const text = String(value || '').trim()
  if (!text || isDataImageUrl(text) || text.startsWith('blob:') || text.startsWith('file:')) return false
  return text.startsWith(`${IMAGE_SUBDIR}/`) || !text.includes('/')
}

function normalizeSharedImageRef(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  if (text.startsWith(`${IMAGE_SUBDIR}/`)) return text
  return `${IMAGE_SUBDIR}/${path.basename(text)}`
}

class SharedImageService {
  constructor({ getSyncFolderPath }) {
    if (typeof getSyncFolderPath !== 'function') {
      throw new Error('getSyncFolderPath is required')
    }
    this.getSyncFolderPath = getSyncFolderPath
  }

  async getImageFolder() {
    const syncFolder = await this.getSyncFolderPath()
    if (!syncFolder) throw new Error('坚果云同步目录未配置')
    return path.join(syncFolder, IMAGE_SUBDIR)
  }

  async ensureImageFolder() {
    const folder = await this.getImageFolder()
    await fsp.mkdir(folder, { recursive: true })
    return folder
  }

  resolveAbsolutePath(relativeRef) {
    const normalized = normalizeSharedImageRef(relativeRef)
    const fileName = path.basename(normalized)
    if (!fileName || fileName === '.' || fileName === '..') {
      throw new Error('Invalid image reference')
    }
    return { normalized, fileName }
  }

  async absolutePathForRef(relativeRef) {
    const syncFolder = await this.getSyncFolderPath()
    if (!syncFolder) throw new Error('坚果云同步目录未配置')
    const { normalized, fileName } = this.resolveAbsolutePath(relativeRef)
    return path.join(syncFolder, IMAGE_SUBDIR, fileName)
  }

  async findImageRef(sku, productCode) {
    const folder = await this.getImageFolder()
    const stems = uniqueStems(sku, productCode)
    for (const stem of stems) {
      for (const ext of IMAGE_EXTENSIONS) {
        const absolute = path.join(folder, `${stem}${ext}`)
        try {
          const stat = await fsp.stat(absolute)
          if (stat.isFile()) return `${IMAGE_SUBDIR}/${stem}${ext}`
        } catch {
          /* try next */
        }
      }
    }
    return null
  }

  async writeImageFromDataUrl(sku, productCode, dataUrl) {
    const parsed = parseDataUrl(dataUrl)
    if (!parsed) throw new Error('Invalid image data')
    const stems = uniqueStems(sku, productCode)
    if (stems.length === 0) throw new Error('SKU or product code is required to save image')
    const folder = await this.ensureImageFolder()
    const ext = extensionFromMime(parsed.mime)
    const primaryName = `${stems[0]}${ext}`
    const primaryPath = path.join(folder, primaryName)
    await fsp.writeFile(primaryPath, parsed.buffer)
    for (const stem of stems.slice(1)) {
      const aliasPath = path.join(folder, `${stem}${ext}`)
      if (aliasPath !== primaryPath) {
        try {
          await fsp.copyFile(primaryPath, aliasPath)
        } catch {
          /* best effort alias */
        }
      }
    }
    return `${IMAGE_SUBDIR}/${primaryName}`
  }

  async resolveFileUrl(relativeRef) {
    const absolute = await this.absolutePathForRef(relativeRef)
    try {
      await fsp.access(absolute)
    } catch {
      return ''
    }
    return pathToFileURL(absolute).href
  }

  async migrateBase64Image(sku, productCode, productImage) {
    if (!isDataImageUrl(productImage)) {
      return isSharedImageRef(productImage) ? normalizeSharedImageRef(productImage) : ''
    }
    return this.writeImageFromDataUrl(sku, productCode, productImage)
  }
}

module.exports = {
  SharedImageService,
  IMAGE_SUBDIR,
  sanitizeFileStem,
  uniqueStems,
  isDataImageUrl,
  isSharedImageRef,
  normalizeSharedImageRef,
}
