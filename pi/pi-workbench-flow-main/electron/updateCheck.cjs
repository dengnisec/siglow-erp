const UPDATE_FETCH_TIMEOUT_MS = 15_000

function parseVersionParts(version) {
  return String(version)
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((part) => {
      const match = part.match(/^\d+/)
      return match ? Number(match[0]) : 0
    })
}

function compareVersions(a, b) {
  const pa = parseVersionParts(a)
  const pb = parseVersionParts(b)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function assertHttpsUrl(url, label) {
  let parsed
  try {
    parsed = new URL(String(url ?? '').trim())
  } catch {
    throw new Error(`${label} 不是有效链接`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} 必须是 HTTPS`)
  }
  return parsed.href
}

function validateManifest(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('version.json 格式无效')
  }
  const version = String(data.version ?? '').trim()
  const downloadUrl = String(data.downloadUrl ?? '').trim()
  if (!version) throw new Error('version.json 缺少 version 字段')
  if (!downloadUrl) throw new Error('version.json 缺少 downloadUrl 字段')
  const sha256 = String(data.sha256 ?? '').trim().toLowerCase()
  if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('version.json 的 sha256 格式无效')
  }
  return {
    version,
    downloadUrl: assertHttpsUrl(downloadUrl, 'downloadUrl'),
    sha256: sha256 || undefined,
    releaseNotes: data.releaseNotes != null ? String(data.releaseNotes) : undefined,
    publishedAt: data.publishedAt != null ? String(data.publishedAt) : undefined,
  }
}

function isManifestUrlConfigured(url) {
  if (!url?.trim()) return false
  return !url.includes('your-folder')
}

function parseJianguoyunShare(url) {
  const match = String(url).match(/jianguoyun\.com\/p\/([^/?#]+)/i)
  if (!match) return null
  return { hash: match[1] }
}

function extractPageInfoName(html) {
  const match = html.match(/name:\s*'([^']+)'/)
  return match?.[1]?.trim() || 'version.json'
}

async function fetchText(url, init) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPDATE_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': 'PI-Workbench-Flow-Update',
        ...(init?.headers ?? {}),
      },
      redirect: 'follow',
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    if (!String(response.url || url).startsWith('https://')) {
      throw new Error('更新清单必须通过 HTTPS 获取')
    }
    return response.text()
  } finally {
    clearTimeout(timer)
  }
}

async function resolveJianguoyunDirectUrl(shareUrl) {
  const share = parseJianguoyunShare(shareUrl)
  if (!share) {
    throw new Error('坚果云分享链接格式无效')
  }

  const pageHtml = await fetchText(shareUrl, { headers: { Accept: 'text/html' } })
  const fileName = extractPageInfoName(pageHtml)
  const linkApi =
    `https://www.jianguoyun.com/d/ajax/fileops/pubFileLink?` +
    new URLSearchParams({ k: share.hash, name: fileName, wm: 'false' }).toString()

  const linkPayload = await fetchText(linkApi, { headers: { Accept: 'application/json' } })
  let linkJson
  try {
    linkJson = JSON.parse(linkPayload)
  } catch {
    throw new Error('坚果云返回的下载信息无效')
  }
  const fileUrl = String(linkJson.url ?? '').trim()
  if (!fileUrl) {
    throw new Error('无法从坚果云获取文件下载地址')
  }
  return { fileUrl, fileName }
}

async function resolveDownloadUrl(url) {
  const trimmed = String(url ?? '').trim()
  if (!trimmed) throw new Error('缺少下载链接')
  if (parseJianguoyunShare(trimmed)) {
    const { fileUrl } = await resolveJianguoyunDirectUrl(trimmed)
    return fileUrl
  }
  return assertHttpsUrl(trimmed, 'downloadUrl')
}

async function fetchJianguoyunManifest(shareUrl) {
  const { fileUrl } = await resolveJianguoyunDirectUrl(shareUrl)
  const manifestText = await fetchText(fileUrl, { headers: { Accept: 'application/json' } })
  let data
  try {
    data = JSON.parse(manifestText)
  } catch {
    throw new Error('version.json 不是有效的 JSON')
  }
  return validateManifest(data)
}

async function fetchManifest(manifestUrl) {
  if (parseJianguoyunShare(manifestUrl)) {
    return fetchJianguoyunManifest(manifestUrl)
  }

  const text = await fetchText(manifestUrl, { headers: { Accept: 'application/json' } })
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('version.json 不是有效的 JSON')
  }
  return validateManifest(data)
}

async function checkAppUpdate({ currentVersion, manifestUrl }) {
  const checkedAt = new Date().toISOString()
  const base = {
    currentVersion,
    latestVersion: currentVersion,
    hasUpdate: false,
    checkedAt,
    manifestUrl,
  }

  try {
    assertHttpsUrl(manifestUrl, '更新清单地址')
  } catch (error) {
    return {
      ...base,
      error: error instanceof Error ? error.message : '更新清单地址无效',
    }
  }

  if (!isManifestUrlConfigured(manifestUrl)) {
    return {
      ...base,
      notConfigured: true,
      error: '尚未配置更新清单地址，请设置 APP_UPDATE_MANIFEST_URL',
    }
  }

  try {
    const manifest = await fetchManifest(manifestUrl)
    const hasUpdate = compareVersions(manifest.version, currentVersion) > 0
    return {
      ...base,
      latestVersion: manifest.version,
      hasUpdate,
      downloadUrl: manifest.downloadUrl,
      sha256: manifest.sha256,
      releaseNotes: manifest.releaseNotes,
      publishedAt: manifest.publishedAt,
    }
  } catch (error) {
    return {
      ...base,
      error: error instanceof Error ? error.message : '检查更新失败',
    }
  }
}

module.exports = {
  checkAppUpdate,
  compareVersions,
  parseJianguoyunShare,
  resolveDownloadUrl,
  fetchJianguoyunManifest,
  assertHttpsUrl,
  validateManifest,
}
