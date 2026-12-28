import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HUB_PORT, triggerIn } from '@machinefish/protocol'
import { app, BrowserWindow, clipboard, dialog, ipcMain, screen, session, shell, systemPreferences } from 'electron'
import { applyUpdate, checkUpdate, stageUpdate, type Update } from './update.ts'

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
let agent: typeof import('../../agent/src/index.ts') | undefined
if (!dev) {
  // Packaged builds ship the UI as a resource and, beside this file, the agent the hub runs to share this computer
  // with a network it joined; from source the hub finds both itself.
  if (app.isPackaged) {
    process.env.MACHINEFISH_UI_DIR ??= path.join(process.resourcesPath, 'ui')
    process.env.MACHINEFISH_AGENT ??= path.join(import.meta.dirname, 'agent.js')
  }
  await import('../../hub/src/index.ts')
  // The hub has read them; terminals the agent opens must not inherit them, or a hub started there serves this UI.
  delete process.env.MACHINEFISH_UI_DIR
  delete process.env.MACHINEFISH_AGENT
  agent = await import('../../agent/src/index.ts')
}

// Browsers a link can be opened in (macOS for now; elsewhere the UI offers the default browser only).
const BROWSERS = ['Google Chrome', 'Safari', 'Firefox', 'Arc', 'Brave Browser', 'Microsoft Edge', 'Chromium', 'Opera']
const browsers = () =>
  mac
    ? BROWSERS.filter(name =>
        ['/Applications', path.join(os.homedir(), 'Applications')].some(dir => existsSync(`${dir}/${name}.app`)),
      )
    : []
ipcMain.handle('browsers', browsers)
ipcMain.handle('open-in', (_e, url: unknown, browser?: unknown) => {
  // The page is ours, but a link comes from terminal output: only web links, only in a browser that's there.
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return
  if (browser === undefined) return shell.openExternal(url)
  if (typeof browser === 'string' && browsers().includes(browser)) execFile('open', ['-a', browser, url])
})

// The native picker only sees this computer, so it answers only for this machine's agent (named as the agent names
// itself); the UI browses any other machine through its agent.
const machine = process.env.MACHINEFISH_MACHINE ?? os.hostname().split('.')[0]
ipcMain.handle('folder.pick', async (e, id: unknown) => {
  if (id !== machine) return
  const win = BrowserWindow.fromWebContents(e.sender)
  const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
  const [picked] = (await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))).filePaths
  const home = os.homedir()
  return { path: picked?.startsWith(home + path.sep) ? `~${picked.slice(home.length)}` : picked }
})

// Dictation records in the page; macOS asks once whether the app may use the microphone, and says if it may.
ipcMain.handle('microphone', () => mac && systemPreferences.askForMediaAccess('microphone'))
// An idle or lid-closed Mac sleeps, which stops its chats and cluster; `pmset disablesleep` prevents both, but only an
// administrator may set it, so macOS asks for the password. The UI shows what `pmset` reports, not what was asked.
const sleepDisabled = () =>
  new Promise<boolean>(done => execFile('pmset', ['-g'], (e, out) => done(!e && /SleepDisabled\s+1/.test(out))))
ipcMain.handle('awake', sleepDisabled)
// What else keeps it from sleeping when idle: the processes `pmset` names, and a display set never to turn off.
ipcMain.handle(
  'awake.why',
  () =>
    new Promise(done =>
      execFile('pmset', ['-g'], (_e, out) =>
        done({
          by: /^ sleep .*\(sleep prevented by (.*)\)/m.exec(out)?.[1].split(', ') ?? [],
          display: /^ displaysleep\s+0\b/m.test(out),
        }),
      ),
    ),
)
ipcMain.handle(
  'awake.set',
  (_e, on: unknown) =>
    new Promise<boolean>((done, fail) =>
      execFile(
        'osascript',
        ['-e', `do shell script "pmset -a disablesleep ${on === true ? 1 : 0}" with administrator privileges`],
        e => (e ? fail(e) : sleepDisabled().then(done)),
      ),
    ),
)
ipcMain.handle('copy', (_e, text: unknown) => clipboard.writeText(String(text)))
// While Claude's cloud is set up the UI waits for its trigger to be copied, and gets only that: never what else is.
const copied = async () => triggerIn(await clipboard.readText())
ipcMain.handle('trigger.read', copied)
ipcMain.handle('trigger.clear', async () => (await copied()).token && clipboard.clear())
ipcMain.handle('version', () => app.getVersion())
// A notification's click brings the app to the front, as the chat it names opens.
ipcMain.handle('focus', e => {
  const win = BrowserWindow.fromWebContents(e.sender)
  if (win?.isMinimized()) win.restore()
  win?.show()
  app.focus({ steal: true })
})

// The UI asks; only the latest check's release can be installed, so the page can't pick what gets downloaded.
let update: Update | undefined
let staging = false
// GitHub allows 60 unauthenticated requests an hour, so a check within 10 minutes of the last gets its answer.
let checked = 0
ipcMain.handle('update.check', async (_e, force?: boolean) => {
  // Once one is staged, it's the one the app restarts into. Asked for (from Settings), it checks now and says why not.
  if (update?.staged || (!force && Date.now() - checked < 10 * 60_000)) return update
  checked = Date.now()
  update = await (force ? checkUpdate() : checkUpdate().catch(() => update))
  return update
})
ipcMain.handle('update.install', async e => {
  // A check may replace `update` while this downloads, so stage what was asked for.
  const release = update
  if (!release || release.staged || staging) return
  if (!mac) return shell.openExternal(release.page)
  staging = true
  let percent = -1
  await stageUpdate(release, done => {
    if (Math.floor(done * 100) === percent) return
    percent = Math.floor(done * 100)
    e.sender.send('update.progress', percent)
  }).finally(() => {
    staging = false
  })
  update = { ...release, staged: true }
  restartWhenIdle()
})
// Quitting swaps in the staged app (see will-quit), so the relaunch starts the new version.
const restart = () => {
  app.relaunch()
  app.quit()
}
ipcMain.handle('update.restart', () => update?.staged && restart())
app.on('will-quit', () => {
  // Terminals reopen after the restart from what this saves; their shells end with the app.
  agent?.saveTerminals()
  if (!update?.staged) return
  update.staged = false
  try {
    applyUpdate()
  } catch (e) {
    console.error('update:', e)
  }
})
// A restart stops every run and busy terminal (terminals come back), so it waits until nothing has run for a while,
// telling the UI what's busy.
const IDLE_MS = 30_000
function restartWhenIdle() {
  let idleSince = Date.now()
  const tick = () => {
    const busy = agent?.busy() ?? { runs: 0, terminals: [] }
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('update.busy', busy)
    if (busy.runs || busy.terminals.length) idleSince = Date.now()
    else if (Date.now() - idleSince >= IDLE_MS) {
      clearInterval(timer)
      restart()
    }
  }
  const timer = setInterval(tick, 5000)
  tick()
}

// The window comes back where it was after a restart (an update included); the UI restores its own layout.
const BOUNDS = path.join(app.getPath('userData'), 'window.json')
const savedBounds = () => {
  try {
    const bounds = JSON.parse(readFileSync(BOUNDS, 'utf8')) as Electron.Rectangle & { maximized?: boolean }
    // Skip a spot on a display that's no longer attached.
    const { x, y, width, height } = screen.getDisplayMatching(bounds).workArea
    const inside = bounds.x >= x && bounds.y >= y && bounds.x < x + width && bounds.y < y + height
    return inside ? bounds : undefined
  } catch {
    return undefined
  }
}

// Browser blocks show any site, so their pages get their own session and nothing of the app's: no camera, microphone,
// notifications or other permission, and (see createWindow) no preload, Node or windows of their own.
const BROWSER = 'persist:browser'
const web = (url: string) => /^https?:\/\//.test(url)

function createWindow() {
  const browser = session.fromPartition(BROWSER)
  browser.setPermissionRequestHandler((_wc, _permission, allow) => allow(false))
  browser.setPermissionCheckHandler(() => false)
  const bounds = savedBounds()
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    ...bounds,
    minWidth: 900,
    minHeight: 600,
    show: false,
    titleBarStyle: mac ? 'hiddenInset' : 'default',
    webPreferences: { preload: path.join(import.meta.dirname, '../src/preload.cjs'), webviewTag: true },
  })
  win.once('ready-to-show', () => {
    if (bounds?.maximized) win.maximize()
    win.show()
  })
  win.on('close', () =>
    writeFileSync(BOUNDS, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })),
  )
  // Links such as a PR URL open in the browser; the app window only ever shows the UI.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(UI_URL)) e.preventDefault()
  })
  // Whatever the page asks for, a browser block's <webview> never gets the bridge, Node or this window's session.
  // Popups are let through (Electron's internal disablePopups, which the allowpopups attribute clears) only so that a
  // link opening a new tab reaches the handler below, which never makes a window.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload
    Object.assign(prefs, {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: BROWSER,
      disablePopups: false,
    })
    // A page can go to about:blank without will-navigate, and a block moved then comes back at it; it shows nothing.
    if (params.src !== 'about:blank' && !web(params.src)) e.preventDefault()
  })
  // A page's new window opens as a tab of its block instead (the UI finds the block by the page's id), staying in that
  // session; a Cmd/Ctrl- or middle-clicked link's opens behind it. It goes only to web pages: a file dropped on it, or
  // a link to file:, about: or blob:, would show what isn't the web, or be saved as one that can't load after a restart.
  win.webContents.on('did-attach-webview', (_e, page) => {
    page.setWindowOpenHandler(({ url, disposition }) => {
      if (web(url)) win.webContents.send('browser.open', page.id, url, disposition === 'background-tab')
      return { action: 'deny' }
    })
    // Keys pressed in a page never reach the UI's own listeners, and Cmd/Ctrl+W would close the window: the block's
    // tab shortcuts go to it instead.
    page.on('before-input-event', (e, input) => {
      const key = input.key.toLowerCase()
      if (input.type !== 'keyDown' || !(mac ? input.meta : input.control) || input.shift || input.alt) return
      if (key !== 't' && key !== 'w') return
      e.preventDefault()
      win.webContents.send('browser.key', page.id, key)
    })
    const webOnly = (e: Electron.Event, url: string) => web(url) || e.preventDefault()
    page.on('will-navigate', webOnly)
    page.on('will-redirect', webOnly)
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

// A copy run from source keeps its own data and single-instance lock, so it opens beside the installed app.
if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'machinefish-dev'))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus())
  app.on('window-all-closed', () => mac || app.quit())
  app.on('activate', () => BrowserWindow.getAllWindows().length || createWindow())
  app.whenReady().then(createWindow)
}
