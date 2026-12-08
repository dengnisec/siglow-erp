const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const { Readable } = require('stream')
const { pipeline } = require('stream/promises')
const { resolveDownloadUrl, compareVersions } = require('./updateCheck.cjs')

const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000
const AUTO_UPDATE_RETRY_HOURS = 24

function emitProgress(onProgress, payload) {
  if (typeof onProgress === 'function') {
    onProgress(payload)
  }
}

function getUpdateStatePath(app) {
  return path.join(app.getPath('userData'), 'auto-update-state.json')
}

function readUpdateState(app) {
  try {
    const raw = fs.readFileSync(getUpdateStatePath(app), 'utf8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function writeUpdateState(app, state) {
  fs.mkdirSync(path.dirname(getUpdateStatePath(app)), { recursive: true })
  fs.writeFileSync(getUpdateStatePath(app), `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

function clearUpdateState(app) {
  try {
    fs.unlinkSync(getUpdateStatePath(app))
  } catch {
    /* ignore */
  }
}

function shouldAutoInstall(app, targetVersion, currentVersion) {
  const state = readUpdateState(app)
  if (!state || state.targetVersion !== targetVersion) return true
  if (compareVersions(currentVersion, targetVersion) >= 0) {
    clearUpdateState(app)
    return false
  }

  const attemptedAt = Date.parse(String(state.attemptedAt ?? ''))
  if (!Number.isFinite(attemptedAt)) return true

  const hoursSince = (Date.now() - attemptedAt) / (1000 * 60 * 60)
  return hoursSince >= AUTO_UPDATE_RETRY_HOURS
}

function recordUpdateAttempt(app, targetVersion) {
  writeUpdateState(app, {
    targetVersion,
    attemptedAt: new Date().toISOString(),
  })
}

function resolveInstallDir(app) {
  if (!app.isPackaged) return null
  const installDir = path.dirname(process.execPath)
  if (!installDir || !fs.existsSync(installDir)) return null
  return installDir
}

function buildInstallerArgs(installDir) {
  const args = ['/S', '--updated', '--force-run', '--keep-shortcuts']
  if (installDir) {
    args.push(`/D=${installDir}`)
  }
  return args
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function hashesMatch(actual, expected) {
  const left = Buffer.from(String(actual).toLowerCase(), 'hex')
  const right = Buffer.from(String(expected).toLowerCase(), 'hex')
  if (left.length === 0 || left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

async function downloadFile(url, destPath, onProgress) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'PI-Workbench-Flow-Update',
      },
    })

    if (!response.ok) {
      throw new Error(`下载失败 (HTTP ${response.status})`)
    }
    if (!String(response.url || url).startsWith('https://')) {
      throw new Error('下载地址必须是 HTTPS')
    }

    const total = Number(response.headers.get('content-length') || 0)
    fs.mkdirSync(path.dirname(destPath), { recursive: true })

    if (!response.body) {
      throw new Error('无法读取安装包数据流')
    }

    const nodeStream = Readable.fromWeb(response.body)
    let received = 0

    nodeStream.on('data', (chunk) => {
      received += chunk.length
      const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null
      emitProgress(onProgress, { received, total, percent })
    })

    await pipeline(nodeStream, fs.createWriteStream(destPath))

    const stat = fs.statSync(destPath)
    if (stat.size < 1024 * 1024) {
      throw new Error('下载的安装包文件异常（体积过小）')
    }
  } finally {
    clearTimeout(timer)
  }
}

function runInstaller(installerPath, app) {
  if (!fs.existsSync(installerPath)) {
    throw new Error('找不到已下载的安装包')
  }

  const installDir = resolveInstallDir(app)
  const args = buildInstallerArgs(installDir)

  const child = spawn(installerPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()

  setImmediate(() => {
    app.exit(0)
  })
}

async function downloadAndInstallUpdate({ downloadUrl, sha256, latestVersion, currentVersion, app, onProgress }) {
  if (!app.isPackaged) {
    throw new Error('开发模式不支持自动安装，请使用正式安装包测试')
  }

  const version = String(latestVersion ?? '').trim() || 'latest'
  const current = String(currentVersion ?? '').trim()

  if (compareVersions(current, version) >= 0) {
    clearUpdateState(app)
    throw new Error('当前已是最新版本')
  }

  if (!shouldAutoInstall(app, version, current)) {
    throw new Error(
      `已尝试过自动更新到 v${version} 但未成功。请手动运行安装包，或确认坚果云上的 version.json 与安装包版本一致。`,
    )
  }

  emitProgress(onProgress, { phase: 'resolving', percent: 0 })

  const expectedHash = String(sha256 ?? '').trim().toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new Error('更新清单缺少 sha256，已拒绝安装')
  }

  const directUrl = await resolveDownloadUrl(downloadUrl)
  const destPath = path.join(app.getPath('temp'), 'pi-flow-updates', 'PI-Flow-Setup.exe')

  emitProgress(onProgress, { phase: 'downloading', percent: 0, received: 0, total: 0 })
  await downloadFile(directUrl, destPath, (progress) => {
    emitProgress(onProgress, {
      phase: 'downloading',
      percent: progress.percent ?? 0,
      received: progress.received,
      total: progress.total,
    })
  })

  const actualHash = await sha256File(destPath)
  if (!hashesMatch(actualHash, expectedHash)) {
    try {
      fs.unlinkSync(destPath)
    } catch {
      /* ignore */
    }
    throw new Error('安装包 SHA-256 与清单不一致，已拒绝安装')
  }

  recordUpdateAttempt(app, version)
  emitProgress(onProgress, { phase: 'installing', percent: 100 })
  runInstaller(destPath, app)
  return { ok: true }
}

module.exports = {
  downloadAndInstallUpdate,
  buildInstallerArgs,
  resolveInstallDir,
  clearUpdateState,
}
