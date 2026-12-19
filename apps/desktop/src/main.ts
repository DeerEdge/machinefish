import { app, BrowserWindow, shell } from 'electron'

// The Vite dev server for now (hot reload); packaged builds will load the UI from the local hub.
const UI_URL = process.env.FLEET_UI ?? 'http://127.0.0.1:5173'
const mac = process.platform === 'darwin'

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    titleBarStyle: mac ? 'hiddenInset' : 'default',
  })
  win.once('ready-to-show', () => win.show())
  // Links such as a PR URL open in the browser; the app window only ever shows the UI.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(UI_URL)) e.preventDefault()
  })
  // The UI leaves room for the macOS traffic lights and makes its header draggable.
  const load = () => win.loadURL(mac ? `${UI_URL}/?titlebar=inset` : UI_URL)
  // `pnpm dev` starts the UI server alongside this window, so it may not be listening yet.
  // -3 is an aborted navigation (e.g. one blocked above), which must not trigger a reload.
  win.webContents.on('did-fail-load', (_e, code, _desc, _url, mainFrame) => {
    if (mainFrame && code !== -3) setTimeout(load, 500)
  })
  load()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus())
  app.on('window-all-closed', () => mac || app.quit())
  app.on('activate', () => BrowserWindow.getAllWindows().length || createWindow())
  app.whenReady().then(createWindow)
}
