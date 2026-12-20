// Plain CommonJS so the sandboxed preload loads as is, from source and packaged alike.
const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('machinefish', {
  browsers: () => ipcRenderer.invoke('browsers'),
  openIn: (url, browser) => ipcRenderer.invoke('open-in', url, browser),
  checkUpdate: force => ipcRenderer.invoke('update.check', force),
  installUpdate: () => ipcRenderer.invoke('update.install'),
  onUpdateProgress: listener => {
    const forward = (_e, percent) => listener(percent)
    ipcRenderer.on('update.progress', forward)
    return () => ipcRenderer.off('update.progress', forward)
  },
  restartUpdate: () => ipcRenderer.invoke('update.restart'),
  onUpdateBusy: listener => {
    const forward = (_e, busy) => listener(busy)
    ipcRenderer.on('update.busy', forward)
    return () => ipcRenderer.off('update.busy', forward)
  },
  pathForFile: file => webUtils.getPathForFile(file),
  pickFolder: machine => ipcRenderer.invoke('folder.pick', machine),
  focus: () => ipcRenderer.invoke('focus'),
  version: () => ipcRenderer.invoke('version'),
  ...(process.platform === 'darwin' && {
    dictate: () => ipcRenderer.invoke('dictate'),
    dictationSettings: () => ipcRenderer.invoke('dictation.settings'),
  }),
})
