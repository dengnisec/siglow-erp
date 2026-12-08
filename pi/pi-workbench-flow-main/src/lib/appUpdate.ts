export interface AppUpdateManifest {
  version: string
  downloadUrl: string
  releaseNotes?: string
  publishedAt?: string
}

export interface AppUpdateCheckResult {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  downloadUrl?: string
  sha256?: string
  releaseNotes?: string
  publishedAt?: string
  manifestUrl?: string
  checkedAt: string
  error?: string
  notConfigured?: boolean
}

export function parseVersionParts(version: string): number[] {
  return version
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((part) => {
      const match = part.match(/^\d+/)
      return match ? Number(match[0]) : 0
    })
}

/** 正数表示 a 新于 b，0 相同，负数 a 旧于 b */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersionParts(a)
  const pb = parseVersionParts(b)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export function isManifestUrlConfigured(url: string | undefined): boolean {
  if (!url?.trim()) return false
  return !url.includes('your-folder')
}

/** 坚果云 /p/ 分享页也可作为检查更新地址 */
export function parseJianguoyunShareUrl(url: string): { hash: string } | null {
  const match = url.match(/jianguoyun\.com\/p\/([^/?#]+)/i)
  if (!match) return null
  return { hash: match[1] }
}

export function validateManifest(data: unknown): AppUpdateManifest {
  if (!data || typeof data !== 'object') {
    throw new Error('version.json 格式无效')
  }
  const record = data as Record<string, unknown>
  const version = String(record.version ?? '').trim()
  const downloadUrl = String(record.downloadUrl ?? '').trim()
  if (!version) throw new Error('version.json 缺少 version 字段')
  if (!downloadUrl) throw new Error('version.json 缺少 downloadUrl 字段')
  if (!/^https?:\/\//i.test(downloadUrl)) {
    throw new Error('downloadUrl 必须是 http(s) 链接')
  }
  return {
    version,
    downloadUrl,
    releaseNotes: record.releaseNotes != null ? String(record.releaseNotes) : undefined,
    publishedAt: record.publishedAt != null ? String(record.publishedAt) : undefined,
  }
}
