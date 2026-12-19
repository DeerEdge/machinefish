// Plain CommonJS so the sandboxed preload loads as is, from source and packaged alike.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('machinefish', {
  browsers: () => ipcRenderer.invoke('browsers'),
  openIn: (url, browser) => ipcRenderer.invoke('open-in', url, browser),
  checkUpdate: () => ipcRenderer.invoke('update.check'),
  installUpdate: () => ipcRenderer.invoke('update.install'),
  ...(process.platform === 'darwin' && { dictate: () => ipcRenderer.invoke('dictate') }),
})
