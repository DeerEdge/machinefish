import { useEffect, useRef, useState } from 'react'
import d from './Dialog.module.css'
import s from './LinkPicker.module.css'

declare global {
  // Set by the desktop app's preload; absent in a plain browser.
  interface Window {
    machinefish?: {
      browsers(): Promise<string[]>
      openIn(url: string, browser?: string): Promise<void>
      /** Asks macOS for the microphone (once); whether the app may use it. macOS only. */
      microphone?(): Promise<boolean>
      /** Whether this Mac is kept from sleeping (`pmset disablesleep`); macOS only. */
      awake?(): Promise<boolean>
      /** What else keeps it awake while idle: `by`, the processes; `display`, a display set never to turn off. */
      awakeWhy?(): Promise<{ by: string[]; display: boolean }>
      /** Turns that on or off after macOS asks for the administrator's password; rejects if it's declined or fails. */
      setAwake?(on: boolean): Promise<boolean>
      /** A browser block's page (by its webContents id) asked for a new window, at `url`; returns an unsubscribe. */
      onBrowserOpen(listener: (page: number, url: string, background: boolean) => void): () => void
      /** Cmd/Ctrl+T or W was pressed in a browser block's page; returns an unsubscribe. */
      onBrowserKey(listener: (page: number, key: 't' | 'w') => void): () => void
      /** The local path of a dropped file, or '' if it has none (Electron dropped File.path). */
      pathForFile(file: File): string
      /** The system's folder picker, when `machine` is this computer: the folder picked, if any; else undefined. */
      pickFolder(machine: string): Promise<{ path?: string } | undefined>
      /** Copies text even while another app has the keyboard, which a page can't. */
      copy(text: string): Promise<void>
      /** What the clipboard has of a Claude scheduled task's API trigger, and nothing else it may hold. */
      readTrigger(): Promise<{ url?: string; token?: string }>
      /** Empties the clipboard if it holds that trigger's token. */
      clearTrigger(): Promise<void>
      /** Brings the app's window to the front. */
      focus(): Promise<void>
      /** This app's version. */
      version(): Promise<string>
      /** The newer release, if any (packaged app only); `force` asks GitHub now, and fails when it can't. */
      checkUpdate(
        force?: boolean,
      ): Promise<{ version: string; current: string; page: string; staged?: boolean } | undefined>
      /** Downloads it next to the app, which restarts into it once idle (macOS); elsewhere opens the release page. */
      installUpdate(): Promise<void>
      /** Download progress of an update being installed, 0–100; returns an unsubscribe. */
      onUpdateProgress(listener: (percent: number) => void): () => void
      /** Restarts into the downloaded update now, stopping whatever runs. */
      restartUpdate(): Promise<void>
      /** What a restart would stop, every few seconds once an update is downloaded; returns an unsubscribe. */
      onUpdateBusy(listener: (busy: { runs: number; terminals: string[] }) => void): () => void
    }
  }
}

/** Asks which browser opens a link Cmd/Ctrl+clicked in a terminal. */
export function LinkPicker({ url, onClose }: { url: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [browsers, setBrowsers] = useState<string[]>([])
  useEffect(() => {
    dialog.current?.showModal()
    window.machinefish?.browsers().then(setBrowsers)
  }, [])
  const done = (action: unknown) => {
    Promise.resolve(action).catch(() => {})
    dialog.current?.close()
  }
  const open = (browser?: string) =>
    done(window.machinefish ? window.machinefish.openIn(url, browser) : window.open(url, '_blank', 'noopener'))

  return (
    <dialog ref={dialog} className={`${d.dialog} ${s.picker}`} closedby="any" onClose={onClose}>
      <p className={s.url}>{url}</p>
      <div className={s.list}>
        {browsers.map(b => (
          <button key={b} type="button" onClick={() => open(b)}>
            {b}
          </button>
        ))}
        <button type="button" onClick={() => open()}>
          Default browser
        </button>
        <button type="button" onClick={() => done(navigator.clipboard.writeText(url))}>
          Copy link
        </button>
      </div>
    </dialog>
  )
}
