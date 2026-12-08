const path = require('node:path')
const { pathToFileURL } = require('node:url')

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label}`)
  return value
}
function requireString(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Invalid ${label}`)
  return value
}
function createTrustedUrlCheck({ isDev, indexPath }) {
  const expectedFile = isDev ? null : pathToFileURL(indexPath).href
  return (eventOrUrl) => {
    const raw = typeof eventOrUrl === 'string' ? eventOrUrl : eventOrUrl?.senderFrame?.url
    try {
      const url = new URL(raw)
      if (isDev) return url.protocol === 'http:' && url.hostname === 'localhost' && url.port === '5173'
      url.hash = ''; url.search = ''
      return url.href === expectedFile
    } catch { return false }
  }
}
function installNavigationGuard(webContents, isTrustedUrl) {
  webContents.on('will-navigate', (event, url) => { if (!isTrustedUrl(url)) event.preventDefault() })
}
function registerSyncIpc({ ipcMain, service, dialog, isTrustedSender, restartWatcher }) {
  let selectedSyncFolder = null
  const handle = (channel, callback) => ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sync IPC sender')
    return callback(...args)
  })
  handle('sync:getSettings', () => service.getSettings())
  handle('sync:chooseFolder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    selectedSyncFolder = result.canceled ? null : path.resolve(result.filePaths[0])
    return selectedSyncFolder
  })
  handle('sync:saveSettings', async (value) => {
    const payload = requireObject(value, 'settings')
    if (Object.hasOwn(payload, 'folderPath')) {
      if (typeof payload.folderPath !== 'string') throw new Error('Invalid sync folder')
      const current = await service.getSettings()
      const requested = payload.folderPath ? path.resolve(payload.folderPath) : ''
      const currentPath = current.folderPath ? path.resolve(current.folderPath) : ''
      if (requested !== currentPath && requested !== selectedSyncFolder) throw new Error('Sync folder must be selected with the folder picker')
      payload.folderPath = requested
    }
    const result = await service.saveSettings(payload)
    selectedSyncFolder = null
    restartWatcher()
    return result
  })
  handle('sync:createWorkspace', (password) => service.createWorkspace(requireString(password, 'password')))
  handle('sync:joinWorkspace', (password) => service.joinWorkspace(requireString(password, 'password')))
  handle('sync:verifyPassword', (password) => service.verifyPassword(requireString(password, 'password')))
  handle('sync:changePassword', (value) => {
    const payload = requireObject(value, 'password change')
    if (!Number.isSafeInteger(payload.expectedRevision)) throw new Error('Invalid config revision')
    return service.changePassword(requireString(payload.oldPassword, 'old password'), requireString(payload.newPassword, 'new password'), payload.expectedRevision)
  })
  handle('sync:publish', (value) => service.publish(requireObject(value, 'snapshot')))
  handle('sync:scan', () => service.scan())
  handle('sync:readSnapshot', (id) => service.readSnapshot(requireString(id, 'device ID')))
  handle('sync:writeBackup', (value) => service.writeBackup(requireObject(value, 'backup')))
  handle('sync:getState', () => service.getState())
  handle('sync:updateState', (value) => service.updateState(requireObject(value, 'state')))
  handle('sync:scanPackages', () => service.scanSyncPackages())
  handle('sync:readPackage', (filePath) => service.readSyncPackage(requireString(filePath, 'sync package path')))
  handle('sync:markPackageImported', (value) => {
    const payload = requireObject(value, 'package import')
    return service.markSyncPackageImported(
      requireString(payload.filePath, 'sync package path'),
      requireString(payload.fingerprint, 'sync package fingerprint'),
    )
  })
}
module.exports = { registerSyncIpc, createTrustedUrlCheck, installNavigationGuard }
