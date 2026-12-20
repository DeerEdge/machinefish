import { useEffect, useState, useSyncExternalStore } from 'react'
import d from './Dialog.module.css'
import s from './UpdateNotice.module.css'

type Update = { version: string; current: string; page: string; staged?: boolean }
type Busy = { runs: number; terminals: string[] }
const HOUR = 3_600_000
const SKIPPED = 'machinefish.skippedUpdate'

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
/** "2 agents and 1 terminal (claude) are running", or '' when nothing is. */
export function running({ runs, terminals }: Busy) {
  const parts = [
    runs > 0 && count(runs, 'agent'),
    terminals.length > 0 && `${count(terminals.length, 'terminal')} (${[...new Set(terminals)].join(', ')})`,
  ].filter(Boolean)
  return parts.length ? `${parts.join(' and ')} ${runs + terminals.length > 1 ? 'are' : 'is'} running` : ''
}

/** The update, shared by the card and Settings. `progress`: a number is the download's percent (at 100 the app
 * unpacks it next to itself). `waiting`: restarting once idle was chosen, which happens anyway, so it only puts the
 * choice away. */
type Store = { update?: Update; progress: 'idle' | number | { error: string }; busy?: Busy; waiting?: boolean }
let store: Store = { progress: 'idle' }
const listeners = new Set<() => void>()
const set = (change: Partial<Store>) => {
  store = { ...store, ...change }
  for (const l of listeners) l()
}
export const useUpdate = () =>
  useSyncExternalStore(
    l => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => store,
  )
/** Looks for a newer release; `force` asks GitHub now, and fails when it can't. */
export const checkUpdate = async (force?: boolean) => set({ update: await window.machinefish?.checkUpdate(force) })
export function installUpdate() {
  set({ progress: 0 })
  const off = window.machinefish?.onUpdateProgress(progress => set({ progress }))
  window.machinefish?.installUpdate().then(
    () => {
      off?.()
      set({ progress: 'idle' })
      // Staged now on macOS; elsewhere the release page opened instead.
      checkUpdate().catch(() => {})
    },
    (e: Error) => {
      off?.()
      set({ progress: { error: e.message } })
    },
  )
}
export const restartLater = () => set({ waiting: true })

/** A card at the top right when a newer release is out (desktop app only). */
export function UpdateNotice() {
  const { update, progress: state, busy, waiting } = useUpdate()
  const [skipped, setSkipped] = useState(() => localStorage.getItem(SKIPPED))
  useEffect(() => {
    const check = () => checkUpdate().catch(() => {})
    check()
    // Hourly and on coming back to the window; the app asks GitHub at most every 10 minutes.
    const timer = setInterval(check, HOUR)
    window.addEventListener('focus', check)
    const off = window.machinefish?.onUpdateBusy(busy => set({ busy }))
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
      off?.()
    }
  }, [])
  if (!update || skipped === update.version || waiting) return null

  const later = () => {
    localStorage.setItem(SKIPPED, update.version)
    setSkipped(update.version)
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
          <button type="button" className={d.primary} onClick={restartLater}>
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
        <button type="button" className={d.primary} disabled={typeof state === 'number'} onClick={installUpdate}>
          {typeof state === 'number' ? 'Updating…' : 'Update'}
        </button>
      </footer>
    </aside>
  )
}
