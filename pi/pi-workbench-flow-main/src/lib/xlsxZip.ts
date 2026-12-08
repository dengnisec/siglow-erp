/** 从 xlsx（zip）缓冲区读取条目（浏览器 / Electron） */
export async function readZipEntries(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const entries = new Map<string, Uint8Array>()
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  let offset = 0

  while (offset + 4 <= bytes.length) {
    const sig = view.getUint32(offset, true)
    if (sig !== 0x04034b50) break

    const compMethod = view.getUint16(offset + 8, true)
    const compSize = view.getUint32(offset + 18, true)
    const nameLen = view.getUint16(offset + 26, true)
    const extraLen = view.getUint16(offset + 28, true)
    const nameBytes = bytes.subarray(offset + 30, offset + 30 + nameLen)
    const name = new TextDecoder().decode(nameBytes)
    const dataStart = offset + 30 + nameLen + extraLen
    const compressed = bytes.subarray(dataStart, dataStart + compSize)

    let raw: Uint8Array
    if (compMethod === 0) {
      raw = compressed
    } else if (compMethod === 8) {
      raw = await inflateRaw(compressed)
    } else {
      offset = dataStart + compSize
      continue
    }

    entries.set(name.replace(/\\/g, '/'), raw)
    offset = dataStart + compSize
  }

  return entries
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持 ZIP 解压，请使用较新版本的浏览器或桌面客户端')
  }
  const ds = new DecompressionStream('deflate-raw')
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  const stream = new Blob([ab]).stream().pipeThrough(ds)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function zipEntryText(entries: Map<string, Uint8Array>, path: string): string | undefined {
  const raw = entries.get(path.replace(/\\/g, '/'))
  if (!raw) return undefined
  return new TextDecoder().decode(raw)
}

export function bytesToDataUrl(bytes: Uint8Array, path: string): string {
  const ext = path.split('.').pop()?.toLowerCase()
  const mime =
    ext === 'png'
      ? 'image/png'
      : ext === 'jpeg' || ext === 'jpg'
        ? 'image/jpeg'
        : ext === 'gif'
          ? 'image/gif'
          : ext === 'webp'
            ? 'image/webp'
            : 'application/octet-stream'

  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return `data:${mime};base64,${btoa(binary)}`
}
