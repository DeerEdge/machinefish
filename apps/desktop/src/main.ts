import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { HUB_PORT } from '@machinefish/protocol'
import { app, BrowserWindow, shell } from 'electron'

const mac = process.platform === 'darwin'
// `pnpm dev` runs the hub, agent and Vite dev server itself, so --dev only opens a window on Vite (hot reload).
// Otherwise the app is standalone: it runs the hub and this machine's agent, and the hub serves the built UI.
const dev = process.argv.includes('--dev')
const UI_URL = dev ? 'http://127.0.0.1:5173' : `http://127.0.0.1:${HUB_PORT}`
if (app.isPackaged && process.platform !== 'win32') {
  // Opened from Finder or the Dock, the app gets a minimal PATH, so the agent couldn't find claude, git or gh.
  // Take the login shell's PATH, as terminal-centric editors do; the marker skips anything rc files print.
  try {
    const out = execFileSync(process.env.SHELL ?? '/bin/zsh', ['-ilc', 'printf "\n__PATH__%s" "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
    })
    process.env.PATH = out.split('__PATH__').at(-1) || process.env.PATH
  } catch {} // keep the inherited PATH
}
if (!dev) {
  // Packaged builds ship the UI as a resource; from source the hub finds apps/web/dist itself.
  if (app.isPackaged) process.env.MACHINEFISH_UI_DIR ??= path.join(process.resourcesPath, 'ui')
  await import('../../hub/src/index.ts')
  await import('../../agent/src/index.ts')
}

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
  // The UI server starts alongside this window, so it may not be listening yet.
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
