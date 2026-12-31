import {
  AGENT_LIMITS,
  AGENTS_DEFAULT,
  AGENTS_MAX,
  type AgentLimits,
  CHAT_ACCESS,
  CHAT_HISTORY,
  type ChatAccess,
  DEFAULT_FOLDER,
  type MachineState,
  PLAN_CUTOFF,
  type Settings as SettingsType,
  type TaskState,
} from '@machinefish/protocol'
import { type ReactNode, useEffect, useState } from 'react'
import { CleanUp } from './CleanUp'
import { CloudSetup } from './CloudSetup'
import d from './Dialog.module.css'
import { hub, onPhone } from './hub'
import { Phone } from './Phone'
import s from './Settings.module.css'
import { MODES, PALETTES, type useTheme } from './theme'
import { checkUpdate, installUpdate, restartLater, running, useUpdate } from './UpdateNotice'

const LIMITS = Object.keys(AGENT_LIMITS) as (keyof AgentLimits)[]

/** Whether this browser or app shows system notifications for chats (on unless turned off): its own setting, not the
 * hub's, since each needs its own permission. */
export const notifying = () =>
  localStorage.getItem('notify') !== 'off' &&
  typeof Notification !== 'undefined' &&
  Notification.permission === 'granted'

/** A setting: its name and what it does, then its control. */
function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is its child.
    <label className={s.row}>
      <span>
        {title}
        {hint && <small>{hint}</small>}
      </span>
      {children}
    </label>
  )
}

/** A machine's default folder and what its chats may do, with what the level chosen means. */
function MachineRow({ machine: { id, peer }, settings }: { machine: MachineState; settings: SettingsType }) {
  const [level, setLevel] = useState(settings.access?.[id] ?? 'sandboxed')
  return (
    <div className={s.machine}>
      <h4>{id}</h4>
      <label>
        Default folder
        <input name={`folder:${id}`} defaultValue={settings.folders?.[id]} placeholder={DEFAULT_FOLDER} />
      </label>
      {/* A paired computer's agent runs this hub's chats sandboxed, whatever is set here. */}
      {peer ? (
        <small>Paired computer: its chat access is set there.</small>
      ) : (
        <label>
          Chat access
          <select name={`access:${id}`} value={level} onChange={e => setLevel(e.target.value as ChatAccess)}>
            {Object.entries(CHAT_ACCESS).map(([value, [name]]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
          <small>{CHAT_ACCESS[level][1]}</small>
        </label>
      )}
    </div>
  )
}

/** How many of its events a chat loads at a time. */
function HistorySlider({ saved = 200 }: { saved?: number }) {
  const [at, setAt] = useState(Math.max(0, CHAT_HISTORY.indexOf(saved)))
  const n = CHAT_HISTORY[at]
  return (
    <Row
      title={`Load ${n ? `${n.toLocaleString()} events` : 'all events'} at a time`}
      hint="When you open a chat, and each time you scroll to its top. A page stops at about 2 MB either way."
    >
      <input
        type="range"
        name="history"
        min={0}
        max={CHAT_HISTORY.length - 1}
        value={at}
        onChange={e => setAt(Number(e.target.value))}
      />
    </Row>
  )
}

/** Keeps this Mac awake for chats and clusters, lid closed too; macOS asks for the password when it's changed. */
function KeepAwake() {
  const [on, setOn] = useState<boolean>()
  const [error, setError] = useState('')
  const [why, setWhy] = useState<{ by: string[]; display: boolean }>()
  useEffect(() => {
    window.machinefish?.awake?.().then(setOn)
    window.machinefish?.awakeWhy?.().then(setWhy)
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
      <Row
        title="Keep this computer awake"
        hint="Chats already keep it awake while they work. This also covers a closed lid and clusters. Asks for your password, and drains the battery if left on."
      >
        <input type="checkbox" checked={!!on} disabled={on === undefined} onChange={e => change(e.target.checked)} />
      </Row>
      {on === false && why?.display && (
        <p>
          Off, but macOS is set never to turn this display off on its current power, so it won't sleep when idle. Change
          that in System Settings › Lock Screen.
        </p>
      )}
      {on === false && !!why?.by.length && (
        <p>
          Off, but kept awake right now by {why.by.join(', ')}.
          {why.by.includes('caffeinate') && ' machinefish and Claude Code run caffeinate while they work.'}
        </p>
      )}
      {error && <span className={d.error}>{error}</span>}
    </>
  )
}

/** The app's version, and its update: found, downloaded or waiting for a restart. */
function Version() {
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
  if (!version) return
  return (
    <div className={d.choices}>
      <span className={d.muted}>machinefish {version}</span>
      {update?.staged ? (
        waiting ? (
          <span className={d.muted}>Restarts into {update.version} once nothing is running</span>
        ) : (
          <>
            <button
              type="button"
              className={`${d.slim} ${busy && running(busy) ? d.alert : ''}`}
              onClick={() => window.machinefish?.restartUpdate()}
            >
              Restart now
            </button>
            <button type="button" className={`${d.slim} ${d.primary}`} onClick={restartLater}>
              Restart when idle
            </button>
          </>
        )
      ) : typeof progress === 'number' ? (
        <>
          <progress className={d.meter} max={100} value={progress} aria-label="Update download" />
          <span className={d.muted}>{progress < 100 ? `${progress}%` : 'Unpacking…'}</span>
        </>
      ) : update ? (
        <button type="button" className={`${d.slim} ${d.primary}`} onClick={installUpdate}>
          Update to {update.version}
        </button>
      ) : (
        <>
          <button type="button" className={d.slim} disabled={checking === 'Checking…'} onClick={checkUpdates}>
            Check for updates
          </button>
          <span className={d.muted}>{checking}</span>
        </>
      )}
      {typeof progress === 'object' && <span className={d.error}>{progress.error}</span>}
    </div>
  )
}

/** Every setting, saved together: chats, how many agents run at once, how long chats are kept, and each machine's
 * folder and chat access. Then the cloud's setup, cleaning up worktrees and phone access, which act at once. */
export function Settings({
  settings,
  machines,
  tasks,
  theme,
}: {
  settings: SettingsType
  machines: MachineState[]
  tasks: TaskState[]
  theme: ReturnType<typeof useTheme>
}) {
  // The form resets to the saved values when they change, but not as the sidebar folds or gets a folder.
  const saved = JSON.stringify({ ...settings, folded: undefined, added: undefined })
  const [edited, setEdited] = useState<string>()
  const [failed, setFailed] = useState(false)
  function save(form: FormData) {
    localStorage.setItem('notify', form.get('notify') ? 'on' : 'off')
    // A browser asks once; the desktop app allows them.
    if (form.get('notify') && typeof Notification !== 'undefined') Notification.requestPermission()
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
    const limits: AgentLimits = {}
    for (const k of LIMITS) limits[k] = Number(form.get(`limit:${k}`)) || undefined
    const sent = hub.send({
      t: 'settings',
      settings: {
        ...settings,
        retentionDays: form.get('retain') ? Number(form.get('days')) : undefined,
        claudeCleanup: !!form.get('claude'),
        folders,
        access,
        limits,
        cutoff: Number(form.get('cutoff')) || undefined,
        resumeClaude: !!form.get('resume'),
        history: CHAT_HISTORY[Number(form.get('history'))],
      },
    })
    setFailed(!sent)
    if (sent) setEdited(undefined)
  }

  return (
    <div className={s.page}>
      <header className={s.header}>
        <h2>Settings</h2>
        <Version />
        {failed && <span className={d.error}>Not saved: no connection to the hub</span>}
        <button type="submit" form="settings" className={d.primary} disabled={edited !== saved}>
          Save
        </button>
      </header>
      <form
        id="settings"
        key={saved}
        // Not an action, which would empty the form even when saving failed.
        onSubmit={e => {
          e.preventDefault()
          save(new FormData(e.currentTarget))
        }}
        className={s.grid}
        // Those without a name act at once.
        onChange={e => (e.target as Partial<HTMLInputElement>).name && setEdited(saved)}
      >
        <section className={`${s.card} ${s.wide} ${s.looks}`}>
          <h3>Theme</h3>
          <div>
            {(Object.keys(PALETTES) as (keyof typeof PALETTES)[]).map(p => (
              <button
                type="button"
                key={p}
                data-palette={p}
                aria-pressed={p === theme.palette}
                onClick={() => theme.change({ palette: p })}
              >
                <i />
                {PALETTES[p]}
              </button>
            ))}
          </div>
          <select
            aria-label="Light or dark"
            value={theme.mode}
            onChange={e => theme.change({ mode: e.target.value as keyof typeof MODES })}
          >
            {Object.entries(MODES).map(([mode, name]) => (
              <option key={mode} value={mode}>
                {name}
              </option>
            ))}
          </select>
        </section>
        <section className={s.card}>
          <h3>Agents</h3>
          {LIMITS.map(k => (
            <Row key={k} title={AGENT_LIMITS[k][0]} hint={AGENT_LIMITS[k][1]}>
              <input
                type="number"
                name={`limit:${k}`}
                min={1}
                max={AGENTS_MAX}
                defaultValue={settings.limits?.[k]}
                placeholder={k === 'chat' ? 'Auto' : String(AGENTS_DEFAULT)}
              />
            </Row>
          ))}
          <Row
            title="Plan usage cutoff (%)"
            hint="Orchestrators skip a subscription, and loops wait, once this much of any of its limits is used. 100 uses it all."
          >
            <input
              type="number"
              name="cutoff"
              min={1}
              max={100}
              defaultValue={settings.cutoff}
              placeholder={String(PLAN_CUTOFF)}
            />
          </Row>
        </section>
        <section className={s.card}>
          <h3>Chats</h3>
          <HistorySlider saved={settings.history} />
          <Row title="Resume Claude in terminals" hint="When a terminal comes back after a restart.">
            <input type="checkbox" name="resume" defaultChecked={settings.resumeClaude !== false} />
          </Row>
          <Row title="Notify me" hint="When a chat finishes, fails or needs me while machinefish is in the background.">
            <input type="checkbox" name="notify" defaultChecked={notifying()} />
          </Row>
          {window.machinefish?.awake && <KeepAwake />}
        </section>
        <section className={s.card}>
          <h3>Old chats</h3>
          <Row title="Delete finished chats" hint="Once idle for the days below. Running chats are never deleted.">
            <input type="checkbox" name="retain" defaultChecked={!!settings.retentionDays} />
          </Row>
          <Row title="Days to keep them">
            <input type="number" name="days" min={1} max={3650} required defaultValue={settings.retentionDays ?? 30} />
          </Row>
          <Row
            title="Delete Claude Code's transcripts too"
            hint="After as many days, on every machine. This is Claude Code's own cleanupPeriodDays, so it covers chats you run yourself."
          >
            <input type="checkbox" name="claude" defaultChecked={settings.claudeCleanup} />
          </Row>
        </section>
        <section className={`${s.card} ${s.wide}`}>
          <h3>Machines</h3>
          {machines.map(m => (
            <MachineRow key={m.id} machine={m} settings={settings} />
          ))}
        </section>
      </form>
      <CloudSetup machines={machines} added={settings.added} />
      <CleanUp machines={machines} tasks={tasks} />
      {!onPhone && <Phone />}
    </div>
  )
}
