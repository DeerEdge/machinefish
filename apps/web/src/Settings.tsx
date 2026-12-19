import type { Settings as SettingsType } from '@machinefish/protocol'
import s from './Dialog.module.css'
import { hub } from './hub'

/** Retention: how long finished chats are kept, here and (opted in) in Claude Code on every machine. */
export function Settings({ settings }: { settings: SettingsType }) {
  function save(form: FormData) {
    const days = Number(form.get('days'))
    hub.send({
      t: 'settings',
      settings: {
        ...settings,
        retentionDays: form.get('retain') ? days : undefined,
        claudeCleanup: !!form.get('claude'),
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
        <footer>
          <button type="submit" className={s.primary}>
            Save
          </button>
        </footer>
      </form>
    </section>
  )
}
