import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import d from './Dialog.module.css'

/** Asks to turn on macOS Dictation, which the mic button relies on in the desktop app, when it's off. */
export function DictationOff({
  open,
  onSettings,
  onClose,
}: {
  open: boolean
  onSettings: () => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal()
  }, [open])
  return createPortal(
    <dialog ref={dialog} className={d.dialog} closedby="any" onClose={onClose}>
      <div className={d.form}>
        <h2>Turn on Dictation</h2>
        <p className={d.muted}>
          Voice input uses macOS Dictation, which is off on this Mac. Turn it on in System Settings › Keyboard ›
          Dictation, then press the mic again.
        </p>
        <footer>
          <button type="button" onClick={() => dialog.current?.close()}>
            Not now
          </button>
          <button
            type="button"
            className={d.primary}
            onClick={() => {
              onSettings()
              dialog.current?.close()
            }}
          >
            Open Settings
          </button>
        </footer>
      </div>
    </dialog>,
    document.body,
  )
}
