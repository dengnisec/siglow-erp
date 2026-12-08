const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { checkAppUpdate } = require('./updateCheck.cjs')
const { downloadAndInstallUpdate } = require('./autoUpdate.cjs')
const { resolveUpdateManifestUrl } = require('./updateConfig.cjs')
const { SyncFileService } = require('./syncFileService.cjs')
const { SharedImageService } = require('./sharedImageService.cjs')
const { AuthService } = require('./authService.cjs')
const { registerSyncIpc, createTrustedUrlCheck, installNavigationGuard } = require('./syncIpc.cjs')

const SYNC_PACKAGE_PREFIX = 'PI工作台同步包_'
const NUTSTORE_LATEST_SYNC_PACKAGE = 'PI工作台同步包_最新.json'

function loadDotEnv() {
  const candidates = [path.join(__dirname, '..', '.env'), path.join(process.cwd(), '.env')]
  const seen = new Set()
  for (const file of candidates) {
    if (seen.has(file)) continue
    seen.add(file)
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
      if (/SERVICE_ROLE|SECRET|PRIVATE/i.test(key)) continue
      if (process.env[key]) continue
      let value = trimmed.slice(eq + 1).trim()
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      process.env[key] = value
    }
  }
}

loadDotEnv()

const NUTSTORE_SYNC_ENABLED = process.env.ENABLE_NUTSTORE_SYNC === 'true'

function sanitizeExportFileName(name, fallback) {
  const base = path
    .basename(String(name ?? ''))
    .replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_')
    .trim()
  if (!base || base === '.' || base === '..' || base.includes('..')) return fallback
  return base.slice(0, 180)
}

function cleanupOldSyncPackages(exportDir, keepFileName) {
  let names
  try {
    names = fs.readdirSync(exportDir)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(SYNC_PACKAGE_PREFIX) || !name.endsWith('.json')) continue
    if (name === keepFileName) continue
    try {
      fs.unlinkSync(path.join(exportDir, name))
    } catch {
      /* ignore */
    }
  }
}

const LOCAL_EXPORT_BACKUP_KEEP = 30

function buildLocalExportBackupName(suggestedName) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const fallback = `${SYNC_PACKAGE_PREFIX}${stamp}.json`
  return sanitizeExportFileName(suggestedName, fallback)
}

function cleanupOldLocalExportBackups(backupsDir, keepCount) {
  let names
  try {
    names = fs.readdirSync(backupsDir)
  } catch {
    return
  }
  const candidates = names
    .filter((name) => name.startsWith(SYNC_PACKAGE_PREFIX) && name.endsWith('.json'))
    .map((name) => {
      const filePath = path.join(backupsDir, name)
      try {
        return { name, mtimeMs: fs.statSync(filePath).mtimeMs }
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  for (const item of candidates.slice(keepCount)) {
    try {
      fs.unlinkSync(path.join(backupsDir, item.name))
    } catch {
      /* ignore */
    }
  }
}

function writeLocalExportBackup(userDataPath, jsonText, suggestedName) {
  const backupsDir = path.join(userDataPath, 'sync', 'backups')
  fs.mkdirSync(backupsDir, { recursive: true })
  const fileName = buildLocalExportBackupName(suggestedName)
  const filePath = path.join(backupsDir, fileName)
  fs.writeFileSync(filePath, jsonText, 'utf8')
  cleanupOldLocalExportBackups(backupsDir, LOCAL_EXPORT_BACKUP_KEEP)
  return filePath
}

const isDev = !app.isPackaged
let appVersion = '1.0.0'
let syncService = null
let sharedImageService = null
let authService = null

function getSyncService() {
  if (!syncService) throw new Error('Sync service is not ready')
  return syncService
}

function getSharedImageService() {
  if (!sharedImageService) {
    sharedImageService = new SharedImageService({
      getSyncFolderPath: async () => {
        if (!NUTSTORE_SYNC_ENABLED) {
          return path.join(resolveDocumentsDir(), 'PI流程工作台')
        }
        const settings = await getSyncService().getSettings()
        return settings.folderPath?.trim() || ''
      },
    })
  }
  return sharedImageService
}

function getAuthService() {
  if (!authService) {
    authService = new AuthService({
      userDataPath: app.getPath('userData'),
      getSyncFolderPath: async () => {
        const settings = await getSyncService().getSettings()
        return settings.folderPath?.trim() || ''
      },
    })
  }
  return authService
}

function notifySyncUpdate(update) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('sync:updateAvailable', update)
  }
}

try {
  appVersion = require('../package.json').version
} catch {
  /* packaged fallback */
}

function resolveDocumentsDir() {
  return app.getPath('documents')
}

function resolveAppDataDir() {
  return path.join(resolveDocumentsDir(), 'PI流程工作台', '数据')
}

function dirHasPersistedAppData(dir) {
  try {
    const names = fs.readdirSync(dir)
    return names.some((name) => name === 'IndexedDB' || name === 'sync' || name === 'auth')
  } catch {
    return false
  }
}

function dirSizeBytes(dir) {
  let total = 0
  let stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    let names
    try {
      names = fs.readdirSync(current)
    } catch {
      continue
    }
    for (const name of names) {
      const fullPath = path.join(current, name)
      let stat
      try {
        stat = fs.statSync(fullPath)
      } catch {
        continue
      }
      if (stat.isDirectory()) stack.push(fullPath)
      else total += stat.size
    }
  }
  return total
}

function replaceDirFrom(src, dest) {
  if (!fs.existsSync(src)) return false
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.rmSync(dest, { recursive: true, force: true })
  fs.cpSync(src, dest, { recursive: true })
  return true
}

/** 安装版用 file://，开发版用 localhost — IndexedDB 按来源隔离，需复制一份到 dev 来源 */
function maybeMigratePackagedIndexedDbToDev(userDataPath, devPort = 5173) {
  const indexedDbRoot = path.join(userDataPath, 'IndexedDB')
  const packagedDb = path.join(indexedDbRoot, 'file__0.indexeddb.leveldb')
  const packagedBlob = path.join(indexedDbRoot, 'file__0.indexeddb.blob')
  const devDb = path.join(indexedDbRoot, `http_localhost_${devPort}.indexeddb.leveldb`)
  const devBlob = path.join(indexedDbRoot, `http_localhost_${devPort}.indexeddb.blob`)

  if (!fs.existsSync(packagedDb)) return

  const packagedDbSize = dirSizeBytes(packagedDb)
  if (packagedDbSize < 500_000) return

  const devDbSize = fs.existsSync(devDb) ? dirSizeBytes(devDb) : 0
  if (devDbSize >= 500_000) return

  try {
    replaceDirFrom(packagedDb, devDb)
    if (fs.existsSync(packagedBlob)) {
      replaceDirFrom(packagedBlob, devBlob)
    }
    console.log(
      `[PI流程工作台] 已从安装版 IndexedDB 同步到开发版（file:// → localhost:${devPort}）`,
    )
  } catch (error) {
    console.error('[PI流程工作台] 安装版 → 开发版 IndexedDB 同步失败:', error)
  }
}

function copyDirContentsIfMissing(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  let names
  try {
    names = fs.readdirSync(src)
  } catch {
    return
  }
  for (const name of names) {
    const srcPath = path.join(src, name)
    const destPath = path.join(dest, name)
    if (fs.existsSync(destPath)) continue
    const stat = fs.statSync(srcPath)
    if (stat.isDirectory()) {
      copyDirContentsIfMissing(srcPath, destPath)
    } else {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

function maybeMigrateLegacyDevUserData(fromDir, toDir) {
  if (fromDir === toDir) return
  if (dirHasPersistedAppData(toDir)) return
  if (!dirHasPersistedAppData(fromDir)) return
  try {
    copyDirContentsIfMissing(fromDir, toDir)
    console.log(`[PI流程工作台] 已从开发版默认目录迁移数据:\n  ${fromDir}\n  → ${toDir}`)
  } catch (error) {
    console.error('[PI流程工作台] 开发版数据迁移失败:', error)
  }
}

/** 开发版与安装版共用「文档/PI流程工作台/数据」；可用 PI_FLOW_USER_DATA 覆盖 */
function configureDataPath() {
  const envOverride = process.env.PI_FLOW_USER_DATA?.trim()
  if (envOverride) {
    try {
      fs.mkdirSync(envOverride, { recursive: true })
      app.setPath('userData', envOverride)
      if (isDev) {
        console.log(`[PI流程工作台] 开发模式数据目录（环境变量）: ${envOverride}`)
      }
    } catch (error) {
      console.error('[PI流程工作台] 无法设置数据目录:', error)
    }
    return
  }

  const legacyDevUserData = app.getPath('userData')
  const dataDir = resolveAppDataDir()
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    if (isDev) {
      maybeMigrateLegacyDevUserData(legacyDevUserData, dataDir)
    }
    app.setPath('userData', dataDir)
    if (isDev) {
      maybeMigratePackagedIndexedDbToDev(dataDir, 5173)
      console.log(`[PI流程工作台] 开发模式数据目录（与安装版相同）: ${dataDir}`)
    }
  } catch (error) {
    console.error('[PI流程工作台] 无法设置数据目录:', error)
  }
}

configureDataPath()

function resolveIconPath() {
  if (isDev) {
    return path.join(__dirname, '../build/icon.ico')
  }
  return path.join(process.resourcesPath, 'icon.ico')
}

function resolveIndexHtml() {
  return path.join(__dirname, '../dist/index.html')
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: `PI 流程工作台 v${appVersion}`,
    icon: resolveIconPath(),
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#f1f5f9',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  })

  const showWindow = () => {
    if (!win.isDestroyed()) win.show()
  }

  win.once('ready-to-show', showWindow)
  setTimeout(showWindow, 3000)

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error('[PI流程工作台] 页面加载失败:', errorCode, errorDescription)
    showWindow()
  })
  installNavigationGuard(win.webContents, createTrustedUrlCheck({ isDev, indexPath: resolveIndexHtml() }))

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (isDev) {
    void win.loadURL('http://localhost:5173')
    win.webContents.once('did-finish-load', () => {
      win.webContents.openDevTools({ mode: 'detach' })
    })
  } else {
    const indexPath = resolveIndexHtml()
    if (!fs.existsSync(indexPath)) {
      console.error('[PI流程工作台] 找不到页面文件:', indexPath)
    }
    void win.loadFile(indexPath)
  }

  return win
}

process.on('uncaughtException', (error) => {
  console.error('[PI流程工作台] 未捕获异常:', error)
})

app.whenReady().then(() => {
  syncService = new SyncFileService({ userDataPath: app.getPath('userData') })
  if (NUTSTORE_SYNC_ENABLED) {
    syncService.startWatcher(notifySyncUpdate)
  }

  const trustedSender = createTrustedUrlCheck({ isDev, indexPath: resolveIndexHtml() })
  const trustedHandle = (channel, callback) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!trustedSender(event)) throw new Error('Untrusted IPC sender')
      return callback(event, ...args)
    })
  }

  registerSyncIpc({
    ipcMain,
    service: getSyncService(),
    dialog,
    isTrustedSender: trustedSender,
    restartWatcher: () => {
      if (!NUTSTORE_SYNC_ENABLED) {
        getSyncService().stopWatcher()
        return
      }
      getSyncService().restartWatcher(notifySyncUpdate)
    },
  })

  trustedHandle('desktop:auth:needsBootstrap', () => getAuthService().needsBootstrap())
  trustedHandle('desktop:auth:listLoginUsers', () => getAuthService().listLoginUsers())
  trustedHandle('desktop:auth:getSession', () => getAuthService().getSession())
  trustedHandle('desktop:auth:login', (_event, username, password) =>
    getAuthService().login(username, password),
  )
  trustedHandle('desktop:auth:logout', () => getAuthService().logout())
  trustedHandle('desktop:auth:bootstrapAdmin', (_event, payload) =>
    getAuthService().bootstrapAdmin(payload ?? {}),
  )
  trustedHandle('desktop:auth:listAccounts', async () => {
    await getAuthService().getSession()
    getAuthService().requireAdminSession()
    return getAuthService().listLoginUsers()
  })
  trustedHandle('desktop:auth:saveAccount', (_event, payload) =>
    getAuthService().saveAccount(payload ?? {}, { existingUsername: payload?.existingUsername }),
  )
  trustedHandle('desktop:auth:deleteAccount', (_event, username) => getAuthService().deleteAccount(username))
  trustedHandle('desktop:auth:getAccountsPath', () => getAuthService().getAccountsPathForDisplay())

  trustedHandle('desktop:getDataPath', () => app.getPath('userData'))
  trustedHandle('desktop:openDataFolder', async () => {
    const dataPath = app.getPath('userData')
    await shell.openPath(dataPath)
    return dataPath
  })

  trustedHandle('desktop:saveSyncPackage', async (_event, jsonText, suggestedName) => {
    if (typeof jsonText !== 'string') throw new Error('无效的导出内容')
    const fallback = `PI流程工作台备份_${new Date().toISOString().slice(0, 10)}.json`
    const safeName = sanitizeExportFileName(suggestedName, fallback)
    if (!safeName.toLowerCase().endsWith('.json')) throw new Error('导出文件名无效')

    let exportDir = path.join(resolveDocumentsDir(), 'PI流程工作台', '导出')
    let usingNutstore = false
    if (NUTSTORE_SYNC_ENABLED) {
      try {
        const settings = await getSyncService().getSettings()
        if (settings.folderPath?.trim()) {
          exportDir = settings.folderPath.trim()
          usingNutstore = true
        }
      } catch {
        /* documents fallback */
      }
    }

    const fileName = usingNutstore ? NUTSTORE_LATEST_SYNC_PACKAGE : safeName
    fs.mkdirSync(exportDir, { recursive: true })
    const filePath = path.resolve(exportDir, fileName)
    const resolvedDir = path.resolve(exportDir)
    if (path.dirname(filePath) !== resolvedDir) throw new Error('导出路径无效')
    fs.writeFileSync(filePath, jsonText, 'utf8')
    const localBackupPath = writeLocalExportBackup(app.getPath('userData'), jsonText, safeName)
    if (usingNutstore) {
      cleanupOldSyncPackages(exportDir, fileName)
      try {
        const fingerprint = crypto.createHash('sha256').update(jsonText, 'utf8').digest('hex')
        await getSyncService().markSyncPackageImported(filePath, fingerprint)
      } catch {
        /* ignore */
      }
    }
    return { savedPath: filePath, localBackupPath }
  })

  trustedHandle('desktop:getSharedImageFolder', async () => {
    return getSharedImageService().ensureImageFolder()
  })

  trustedHandle('desktop:writeSharedImage', async (_event, payload) => {
    const sku = typeof payload?.sku === 'string' ? payload.sku : ''
    const productCode = typeof payload?.productCode === 'string' ? payload.productCode : ''
    const dataUrl = typeof payload?.dataUrl === 'string' ? payload.dataUrl : ''
    return getSharedImageService().writeImageFromDataUrl(sku, productCode, dataUrl)
  })

  trustedHandle('desktop:resolveSharedImageUrl', async (_event, relativeRef) => {
    const ref = typeof relativeRef === 'string' ? relativeRef : ''
    if (!ref) return ''
    return getSharedImageService().resolveFileUrl(ref)
  })

  trustedHandle('desktop:findSharedImageRef', async (_event, payload) => {
    const sku = typeof payload?.sku === 'string' ? payload.sku : ''
    const productCode = typeof payload?.productCode === 'string' ? payload.productCode : ''
    return getSharedImageService().findImageRef(sku, productCode)
  })

  trustedHandle('desktop:migrateSharedImage', async (_event, payload) => {
    const sku = typeof payload?.sku === 'string' ? payload.sku : ''
    const productCode = typeof payload?.productCode === 'string' ? payload.productCode : ''
    const productImage = typeof payload?.productImage === 'string' ? payload.productImage : ''
    return getSharedImageService().migrateBase64Image(sku, productCode, productImage)
  })

  async function loadVerifiedUpdate() {
    return checkAppUpdate({
      currentVersion: appVersion,
      manifestUrl: resolveUpdateManifestUrl(),
    })
  }

  trustedHandle('desktop:checkAppUpdate', async () => {
    const result = await loadVerifiedUpdate()
    if (!result.hasUpdate && !result.error) {
      try {
        const { clearUpdateState } = require('./autoUpdate.cjs')
        clearUpdateState(app)
      } catch {
        /* ignore */
      }
    }
    return result
  })

  trustedHandle('desktop:openDownloadUrl', async () => {
    const result = await loadVerifiedUpdate()
    const target = typeof result.downloadUrl === 'string' ? result.downloadUrl : ''
    if (!target.startsWith('https://')) {
      throw new Error('更新清单没有可用的 HTTPS 下载地址')
    }
    await shell.openExternal(target)
    return target
  })

  trustedHandle('desktop:downloadAndInstallUpdate', async (event) => {
    const result = await loadVerifiedUpdate()
    const downloadUrl = typeof result.downloadUrl === 'string' ? result.downloadUrl : ''
    const latestVersion = typeof result.latestVersion === 'string' ? result.latestVersion : ''
    if (!downloadUrl.startsWith('https://')) {
      throw new Error('更新清单没有可用的 HTTPS 下载地址')
    }

    const sender = event.sender
    const onProgress = (progress) => {
      if (!sender.isDestroyed()) {
        sender.send('desktop:updateInstallProgress', progress)
      }
    }

    try {
      return await downloadAndInstallUpdate({
        downloadUrl,
        sha256: result.sha256,
        latestVersion,
        currentVersion: appVersion,
        app,
        onProgress,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '自动更新失败'
      onProgress({ phase: 'error', error: message })
      throw error
    }
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  if (syncService) syncService.stopWatcher()
})
