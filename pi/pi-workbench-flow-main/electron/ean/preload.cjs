const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  getDataPath: () => ipcRenderer.invoke('desktop:getDataPath'),
  openDataFolder: () => ipcRenderer.invoke('desktop:openDataFolder'),
})
