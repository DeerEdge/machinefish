// Plain CommonJS so the sandboxed preload loads as is, from source and packaged alike.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('machinefish', {
  browsers: () => ipcRenderer.invoke('browsers'),
  openIn: (url, browser) => ipcRenderer.invoke('open-in', url, browser),
  checkUpdate: () => ipcRenderer.invoke('update.check'),
  installUpdate: () => ipcRenderer.invoke('update.install'),
  onUpdateProgress: listener => {
    const forward = (_e, percent) => listener(percent)
    ipcRenderer.on('update.progress', forward)
    return () => ipcRenderer.off('update.progress', forward)
  },
  ...(process.platform === 'darwin' && { dictate: () => ipcRenderer.invoke('dictate') }),
})
