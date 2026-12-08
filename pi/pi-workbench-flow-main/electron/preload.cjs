const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  getDataPath: () => ipcRenderer.invoke('desktop:getDataPath'),
  openDataFolder: () => ipcRenderer.invoke('desktop:openDataFolder'),
  saveSyncPackage: (jsonText, suggestedName) =>
    ipcRenderer.invoke('desktop:saveSyncPackage', jsonText, suggestedName),
  getSharedImageFolder: () => ipcRenderer.invoke('desktop:getSharedImageFolder'),
  writeSharedImage: (payload) => ipcRenderer.invoke('desktop:writeSharedImage', payload),
  resolveSharedImageUrl: (relativeRef) => ipcRenderer.invoke('desktop:resolveSharedImageUrl', relativeRef),
  findSharedImageRef: (payload) => ipcRenderer.invoke('desktop:findSharedImageRef', payload),
  migrateSharedImage: (payload) => ipcRenderer.invoke('desktop:migrateSharedImage', payload),
  checkAppUpdate: () => ipcRenderer.invoke('desktop:checkAppUpdate'),
  openDownloadUrl: () => ipcRenderer.invoke('desktop:openDownloadUrl'),
  downloadAndInstallUpdate: (payload) =>
    ipcRenderer.invoke('desktop:downloadAndInstallUpdate', payload),
  onUpdateInstallProgress: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('desktop:updateInstallProgress', listener)
    return () => ipcRenderer.removeListener('desktop:updateInstallProgress', listener)
  },
  auth: {
    needsBootstrap: () => ipcRenderer.invoke('desktop:auth:needsBootstrap'),
    listLoginUsers: () => ipcRenderer.invoke('desktop:auth:listLoginUsers'),
    getSession: () => ipcRenderer.invoke('desktop:auth:getSession'),
    login: (username, password) => ipcRenderer.invoke('desktop:auth:login', username, password),
    logout: () => ipcRenderer.invoke('desktop:auth:logout'),
    bootstrapAdmin: (payload) => ipcRenderer.invoke('desktop:auth:bootstrapAdmin', payload),
    listAccounts: () => ipcRenderer.invoke('desktop:auth:listAccounts'),
    saveAccount: (payload) => ipcRenderer.invoke('desktop:auth:saveAccount', payload),
    deleteAccount: (username) => ipcRenderer.invoke('desktop:auth:deleteAccount', username),
    getAccountsPath: () => ipcRenderer.invoke('desktop:auth:getAccountsPath'),
  },
  sync: {
    getSettings: () => ipcRenderer.invoke('sync:getSettings'),
    chooseFolder: () => ipcRenderer.invoke('sync:chooseFolder'),
    saveSettings: (settings) => ipcRenderer.invoke('sync:saveSettings', settings),
    createWorkspace: (password) => ipcRenderer.invoke('sync:createWorkspace', password),
    joinWorkspace: (password) => ipcRenderer.invoke('sync:joinWorkspace', password),
    verifyPassword: (password) => ipcRenderer.invoke('sync:verifyPassword', password),
    changePassword: (payload) => ipcRenderer.invoke('sync:changePassword', payload),
    publish: (snapshot) => ipcRenderer.invoke('sync:publish', snapshot),
    scan: () => ipcRenderer.invoke('sync:scan'),
    readSnapshot: (deviceId) => ipcRenderer.invoke('sync:readSnapshot', deviceId),
    writeBackup: (value) => ipcRenderer.invoke('sync:writeBackup', value),
    getState: () => ipcRenderer.invoke('sync:getState'),
    updateState: (state) => ipcRenderer.invoke('sync:updateState', state),
    scanPackages: () => ipcRenderer.invoke('sync:scanPackages'),
    readPackage: (filePath) => ipcRenderer.invoke('sync:readPackage', filePath),
    markPackageImported: (payload) => ipcRenderer.invoke('sync:markPackageImported', payload),
    onUpdateAvailable: (callback) => {
      const listener = (_event, data) => callback(data)
      ipcRenderer.on('sync:updateAvailable', listener)
      return () => ipcRenderer.removeListener('sync:updateAvailable', listener)
    },
  },
})
