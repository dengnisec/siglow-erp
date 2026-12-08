const { app, BrowserWindow, shell, ipcMain } = require('electron')
const path = require('path')
const fs = require('fs')
const { spawn } = require('child_process')
const http = require('http')

const isDev = !app.isPackaged
const PORT = 5050
const HOST = '127.0.0.1'
const APP_VERSION = '1.0.0'

let backendProcess = null
let mainWindow = null

function getProjectRoot() {
  return isDev ? path.join(__dirname, '../..') : path.join(process.resourcesPath, 'ean-app')
}

function getDataDir() {
  const dir = path.join(app.getPath('documents'), 'Siglow EAN管理', '数据')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function configurePortablePaths() {
  if (!app.isPackaged) return
  app.setPath('userData', getDataDir())
}

configurePortablePaths()

function resolveIconPath() {
  if (isDev) {
    return path.join(__dirname, '../../build/ean-icon.ico')
  }
  return path.join(process.resourcesPath, 'ean-icon.ico')
}

function waitForServer(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(`http://${HOST}:${PORT}/api/stats`, (res) => {
        res.resume()
        if (res.statusCode === 200) resolve()
        else if (Date.now() >= deadline) reject(new Error('服务启动超时'))
        else setTimeout(check, 200)
      })
      req.on('error', () => {
        if (Date.now() >= deadline) reject(new Error('无法连接 EAN 后端服务'))
        else setTimeout(check, 200)
      })
      req.setTimeout(800, () => {
        req.destroy()
        if (Date.now() >= deadline) reject(new Error('服务启动超时'))
        else setTimeout(check, 200)
      })
    }
    check()
  })
}

function startBackend() {
  const root = getProjectRoot()
  const dataDir = getDataDir()
  const configFile = path.join(dataDir, 'config.json')
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3'

  backendProcess = spawn(pythonCmd, ['-m', 'ean_manager.app'], {
    cwd: root,
    env: {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      EAN_DATA_DIR: dataDir,
      EAN_CONFIG_FILE: configFile,
    },
    stdio: isDev ? 'inherit' : 'ignore',
    windowsHide: true,
  })

  backendProcess.on('error', (err) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(`data:text/html,<h2 style="font-family:sans-serif;padding:24px">无法启动 Python 后端</h2><p>${err.message}</p><p>请确认已安装 Python 3 并执行 pip install -r requirements.txt</p>`)
      mainWindow.show()
    }
  })
}

function stopBackend() {
  if (!backendProcess || backendProcess.killed) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(backendProcess.pid), '/f', '/t'], { windowsHide: true })
    } else {
      backendProcess.kill('SIGTERM')
    }
  } catch {
    backendProcess.kill()
  }
  backendProcess = null
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: `Siglow EAN管理 v${APP_VERSION}`,
    icon: resolveIconPath(),
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#f4f6f9',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  mainWindow.loadURL(`http://${HOST}:${PORT}`)
}

function isTrustedEanSender(event) {
  try {
    const url = new URL(event?.senderFrame?.url || '')
    return (
      url.protocol === 'http:' &&
      (url.hostname === HOST || url.hostname === 'localhost') &&
      url.port === String(PORT)
    )
  } catch {
    return false
  }
}

app.whenReady().then(async () => {
  const trustedHandle = (channel, callback) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedEanSender(event)) throw new Error('Untrusted IPC sender')
      return callback(...args)
    })
  }
  trustedHandle('desktop:getDataPath', () => getDataDir())
  trustedHandle('desktop:openDataFolder', async () => {
    const dataPath = getDataDir()
    await shell.openPath(dataPath)
    return dataPath
  })

  startBackend()
  try {
    await waitForServer()
    createWindow()
  } catch (err) {
    createWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(`data:text/html,<h2 style="font-family:sans-serif;padding:24px">EAN 服务启动失败</h2><p>${err.message}</p>`)
      mainWindow.show()
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  stopBackend()
})

app.on('window-all-closed', () => {
  stopBackend()
  if (process.platform !== 'darwin') app.quit()
})
