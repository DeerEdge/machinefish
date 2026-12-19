import { useEffect, useState } from 'react'
import d from './Dialog.module.css'
import s from './UpdateNotice.module.css'

type Update = { version: string; current: string; page: string }
const HOUR = 3_600_000
const SKIPPED = 'machinefish.skippedUpdate'

/** A card at the top right when a newer release is out (desktop app only). */
export function UpdateNotice() {
  const [update, setUpdate] = useState<Update>()
  const [skipped, setSkipped] = useState(() => localStorage.getItem(SKIPPED))
  // A number is the download's percent; at 100 the app installs and restarts.
  const [state, setState] = useState<'idle' | number | { error: string }>('idle')
  useEffect(() => {
    const check = () => window.machinefish?.checkUpdate().then(setUpdate, () => {})
    check()
    const timer = setInterval(check, 6 * HOUR)
    return () => clearInterval(timer)
  }, [])
  if (!update || skipped === update.version) return null

  const later = () => {
    localStorage.setItem(SKIPPED, update.version)
    setSkipped(update.version)
  }
  const install = () => {
    setState(0)
    const off = window.machinefish?.onUpdateProgress(setState)
    // On success the app restarts, so only a failure comes back.
    window.machinefish?.installUpdate().catch((e: Error) => {
      off?.()
      setState({ error: e.message })
    })
  }
  return (
    <aside className={s.notice} aria-live="polite">
      <strong>machinefish {update.version} is available</strong>
      <p>
        You have {update.current}. Updating restarts the app, which stops running agents.{' '}
        <button type="button" className={s.link} onClick={() => window.machinefish?.openIn(update.page)}>
          What's new
        </button>
      </p>
      {typeof state === 'number' && (
        <>
          <progress className={s.progress} max={100} value={state} aria-label="Update download" />
          <p>{state < 100 ? `Downloading… ${state}%` : 'Installing and restarting…'}</p>
        </>
      )}
      {typeof state === 'object' && <p className={s.error}>{state.error}</p>}
      <footer>
        <button type="button" disabled={typeof state === 'number'} onClick={later}>
          Later
        </button>
        <button type="button" className={d.primary} disabled={typeof state === 'number'} onClick={install}>
          {typeof state === 'number' ? 'Updating…' : 'Update'}
        </button>
      </footer>
    </aside>
  )
}
