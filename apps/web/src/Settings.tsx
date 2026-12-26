import {
  CHAT_ACCESS,
  CHAT_HISTORY,
  type ChatAccess,
  DEFAULT_FOLDER,
  type MachineState,
  type Settings as SettingsType,
  type TaskState,
} from '@machinefish/protocol'
import { Fragment, useEffect, useState } from 'react'
import { CleanUp } from './CleanUp'
import { CloudSetup } from './CloudSetup'
import s from './Dialog.module.css'
import { hub } from './hub'
import type { Run } from './Machines'
import { checkUpdate, installUpdate, restartLater, running, useUpdate } from './UpdateNotice'

/** Whether this browser or app shows system notifications for chats (on unless turned off): its own setting, not the
 * hub's, since each needs its own permission. */
export const notifying = () =>
  localStorage.getItem('notify') !== 'off' &&
  typeof Notification !== 'undefined' &&
  Notification.permission === 'granted'

/** What a machine's chats may do, with what the level chosen means. */
function AccessSelect({ machine, saved = 'sandboxed' }: { machine: string; saved?: ChatAccess }) {
  const [level, setLevel] = useState(saved)
  return (
    <label>
      Chat access on {machine}
      <select name={`access:${machine}`} value={level} onChange={e => setLevel(e.target.value as ChatAccess)}>
        {Object.entries(CHAT_ACCESS).map(([value, [name]]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
      <span className={s.muted}>{CHAT_ACCESS[level][1]}</span>
    </label>
  )
}

/** How many of its events a chat loads at a time. */
function HistorySlider({ saved = 200 }: { saved?: number }) {
  const [at, setAt] = useState(Math.max(0, CHAT_HISTORY.indexOf(saved)))
  const n = CHAT_HISTORY[at]
  return (
    <label>
      Chat history to load at a time: {n ? `${n.toLocaleString()} events` : 'all events'}
      <input
        type="range"
        name="history"
        min={0}
        max={CHAT_HISTORY.length - 1}
        value={at}
        onChange={e => setAt(Number(e.target.value))}
      />
      <span className={s.muted}>
        When you open a chat, and again each time you scroll to its top; a page stops at about 2 MB either way.
      </span>
    </label>
  )
}

/** Keeps this Mac awake for chats and clusters, lid closed too; macOS asks for the password when it's changed. */
function KeepAwake() {
  const [on, setOn] = useState<boolean>()
  const [error, setError] = useState('')
  useEffect(() => {
    window.machinefish?.awake?.().then(setOn)
  }, [])
  async function change(want: boolean) {
    setOn(undefined)
    setError('')
    await window.machinefish?.setAwake?.(want).then(setOn, async () => {
      setError('Not changed: the password was declined or it failed')
      setOn(await window.machinefish?.awake?.())
    })
  }
  return (
    <>
      <label className={s.check}>
        <input type="checkbox" checked={!!on} disabled={on === undefined} onChange={e => change(e.target.checked)} />
        Keep this computer awake
      </label>
      <p className={s.muted}>
        Stops it sleeping when idle or with the lid closed, so chats and clusters keep running. It asks for your
        password, and drains the battery if left on.
      </p>
      {error && <span className={s.error}>{error}</span>}
    </>
  )
}

/** Retention: how long finished chats are kept, here and (opted in) in Claude Code on every machine; whether restored
 * terminals resume their Claude sessions; notifications; how much of a chat loads at a time; and the folder the start
 * form begins with and what chats may do on each machine. Then cleaning up worktrees, and the cloud's setup. */
export function Settings({
  settings,
  machines,
  tasks,
  onRun,
}: {
  settings: SettingsType
  machines: MachineState[]
  tasks: TaskState[]
  onRun: Run
}) {
  // Only the desktop app knows its version; a browser on the hub has none to show.
  const [version, setVersion] = useState('')
  useEffect(() => {
    window.machinefish?.version().then(setVersion)
  }, [])
  const { update, progress, busy, waiting } = useUpdate()
  const [checking, setChecking] = useState('')
  async function checkUpdates() {
    setChecking('Checking…')
    await checkUpdate(true).then(
      () => setChecking("You're up to date"),
      () => setChecking("Couldn't reach GitHub"),
    )
  }
  function save(form: FormData) {
    localStorage.setItem('notify', form.get('notify') ? 'on' : 'off')
    // A browser asks once; the desktop app allows them.
    if (form.get('notify') && typeof Notification !== 'undefined') Notification.requestPermission()
    const days = Number(form.get('days'))
    // Machines not connected right now keep theirs.
    const folders = { ...settings.folders }
    const access = { ...settings.access }
    for (const m of machines) {
      const folder = String(form.get(`folder:${m.id}`) ?? '').trim()
      if (folder) folders[m.id] = folder
      else delete folders[m.id]
      const level = form.get(`access:${m.id}`) as ChatAccess | null
      if (level && level !== 'sandboxed') access[m.id] = level
      else delete access[m.id]
    }
    hub.send({
      t: 'settings',
      settings: {
        ...settings,
        retentionDays: form.get('retain') ? days : undefined,
        claudeCleanup: !!form.get('claude'),
        folders,
        access,
        resumeClaude: !!form.get('resume'),
        history: CHAT_HISTORY[Number(form.get('history'))],
      },
    })
  }

  return (
    <section className={s.start}>
      <h2>Settings</h2>
      {/* Keyed by the saved values so the form resets to them when they change. */}
      <form key={JSON.stringify(settings)} action={save} className={s.form}>
        <label className={s.check}>
          <input type="checkbox" name="retain" defaultChecked={!!settings.retentionDays} />
          Delete finished chats idle for more than
          <input
            type="number"
            name="days"
            min={1}
            max={3650}
            required
            defaultValue={settings.retentionDays ?? 30}
            aria-label="Days"
          />
          days
        </label>
        <label className={s.check}>
          <input type="checkbox" name="claude" defaultChecked={settings.claudeCleanup} />
          Also set Claude Code to delete its transcripts after as many days, on every machine
        </label>
        <p className={s.muted}>
          Claude Code&apos;s setting (cleanupPeriodDays) covers all of its chats, including ones you run yourself.
          Running chats are never deleted.
        </p>
        <label className={s.check}>
          <input type="checkbox" name="resume" defaultChecked={settings.resumeClaude !== false} />
          Resume a terminal&apos;s Claude session when the terminal comes back after a restart
        </label>
        <label className={s.check}>
          <input type="checkbox" name="notify" defaultChecked={notifying()} />
          Notify me when a chat finishes, fails or needs me while machinefish is in the background
        </label>
        <HistorySlider saved={settings.history} />
        {window.machinefish?.awake && <KeepAwake />}
        {machines.map(m => (
          <Fragment key={m.id}>
            <label>
              Default folder on {m.id}
              <input name={`folder:${m.id}`} defaultValue={settings.folders?.[m.id]} placeholder={DEFAULT_FOLDER} />
            </label>
            {/* A paired computer's agent runs this hub's chats sandboxed, whatever is set here. */}
            {!m.peer && <AccessSelect machine={m.id} saved={settings.access?.[m.id]} />}
          </Fragment>
        ))}
        <footer>
          {version && (
            <div className={s.choices}>
              <span className={s.muted}>machinefish {version}</span>
              {update?.staged ? (
                waiting ? (
                  <span className={s.muted}>Restarts into {update.version} once nothing is running</span>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`${s.slim} ${busy && running(busy) ? s.alert : ''}`}
                      onClick={() => window.machinefish?.restartUpdate()}
                    >
                      Restart now
                    </button>
                    <button type="button" className={`${s.slim} ${s.primary}`} onClick={restartLater}>
                      Restart when idle
                    </button>
                  </>
                )
              ) : typeof progress === 'number' ? (
                <>
                  <progress className={s.meter} max={100} value={progress} aria-label="Update download" />
                  <span className={s.muted}>{progress < 100 ? `${progress}%` : 'Unpacking…'}</span>
                </>
              ) : update ? (
                <button type="button" className={`${s.slim} ${s.primary}`} onClick={installUpdate}>
                  Update to {update.version}
                </button>
              ) : (
                <>
                  <button type="button" className={s.slim} disabled={checking === 'Checking…'} onClick={checkUpdates}>
                    Check for updates
                  </button>
                  <span className={s.muted}>{checking}</span>
                </>
              )}
              {typeof progress === 'object' && <span className={s.error}>{progress.error}</span>}
            </div>
          )}
          <button type="submit" className={s.primary}>
            Save
          </button>
        </footer>
      </form>
      <CleanUp machines={machines} tasks={tasks} />
      <CloudSetup machines={machines} onRun={onRun} />
    </section>
  )
}
