import { useEffect, useState } from 'react'
import d from './Dialog.module.css'
import s from './UpdateNotice.module.css'

type Update = { version: string; current: string; page: string; staged?: boolean }
type Busy = { runs: number; terminals: string[] }
const HOUR = 3_600_000
const SKIPPED = 'machinefish.skippedUpdate'
/** Sent on window when a check from Settings finds an update. */
export const FOUND = 'machinefish.updateFound'

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
/** "2 agents and 1 terminal (claude) are running", or '' when nothing is. */
function running({ runs, terminals }: Busy) {
  const parts = [
    runs > 0 && count(runs, 'agent'),
    terminals.length > 0 && `${count(terminals.length, 'terminal')} (${[...new Set(terminals)].join(', ')})`,
  ].filter(Boolean)
  return parts.length ? `${parts.join(' and ')} ${runs + terminals.length > 1 ? 'are' : 'is'} running` : ''
}

/** A card at the top right when a newer release is out (desktop app only). */
export function UpdateNotice() {
  const [update, setUpdate] = useState<Update>()
  const [skipped, setSkipped] = useState(() => localStorage.getItem(SKIPPED))
  // A number is the download's percent; at 100 the app unpacks it next to itself.
  const [state, setState] = useState<'idle' | number | { error: string }>('idle')
  const [busy, setBusy] = useState<Busy>()
  // Restarting when idle is what happens anyway, so choosing it only puts the card away.
  const [waiting, setWaiting] = useState(false)
  useEffect(() => {
    const check = () => window.machinefish?.checkUpdate().then(setUpdate, () => {})
    check()
    // Hourly and on coming back to the window; the app asks GitHub at most every 10 minutes.
    const timer = setInterval(check, HOUR)
    window.addEventListener('focus', check)
    const off = window.machinefish?.onUpdateBusy(setBusy)
    // Settings found one: show it even if it was put off.
    const found = () => {
      localStorage.removeItem(SKIPPED)
      setSkipped(null)
      setWaiting(false)
      check()
    }
    window.addEventListener(FOUND, found)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
      window.removeEventListener(FOUND, found)
      off?.()
    }
  }, [])
  if (!update || skipped === update.version || waiting) return null

  const later = () => {
    localStorage.setItem(SKIPPED, update.version)
    setSkipped(update.version)
  }
  const install = () => {
    setState(0)
    const off = window.machinefish?.onUpdateProgress(setState)
    window.machinefish?.installUpdate().then(
      () => {
        off?.()
        setState('idle')
        // Staged now on macOS; elsewhere the release page opened instead.
        window.machinefish?.checkUpdate().then(setUpdate, () => {})
      },
      (e: Error) => {
        off?.()
        setState({ error: e.message })
      },
    )
  }
  if (update.staged) {
    const what = busy && running(busy)
    return (
      <aside className={s.notice} aria-live="polite">
        <strong>machinefish {update.version} is ready</strong>
        <p>
          {what
            ? `${what}. The app restarts into the update once everything has finished; Restart now stops it all.`
            : 'Nothing is running, so the app restarts into the update shortly. Terminals come back.'}
        </p>
        <footer>
          <button
            type="button"
            className={what ? d.alert : undefined}
            onClick={() => window.machinefish?.restartUpdate()}
          >
            Restart now
          </button>
          <button type="button" className={d.primary} onClick={() => setWaiting(true)}>
            Restart when idle
          </button>
        </footer>
      </aside>
    )
  }
  return (
    <aside className={s.notice} aria-live="polite">
      <strong>machinefish {update.version} is available</strong>
      <p>
        You have {update.current}. The app restarts into it once no agent or terminal is running.{' '}
        <button type="button" className={s.link} onClick={() => window.machinefish?.openIn(update.page)}>
          What's new
        </button>
      </p>
      {typeof state === 'number' && (
        <>
          <progress className={s.progress} max={100} value={state} aria-label="Update download" />
          <p>{state < 100 ? `Downloading… ${state}%` : 'Unpacking…'}</p>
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
