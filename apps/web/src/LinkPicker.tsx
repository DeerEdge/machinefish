import { useEffect, useRef, useState } from 'react'
import d from './Dialog.module.css'
import s from './LinkPicker.module.css'

declare global {
  // Set by the desktop app's preload; absent in a plain browser.
  interface Window {
    machinefish?: {
      browsers(): Promise<string[]>
      openIn(url: string, browser?: string): Promise<void>
      /** Starts macOS Dictation in the focused field; macOS only. */
      dictate?(): Promise<void>
      /** The newer release, if any (packaged app only). */
      checkUpdate(): Promise<{ version: string; current: string; page: string } | undefined>
      /** Installs it and restarts (macOS); elsewhere opens the release page. */
      installUpdate(): Promise<void>
      /** Download progress of an update being installed, 0–100; returns an unsubscribe. */
      onUpdateProgress(listener: (percent: number) => void): () => void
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
