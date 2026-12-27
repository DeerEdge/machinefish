import type { MachineState, TaskState } from '@machinefish/protocol'
import { useEffect, useState } from 'react'
import { count, firstLine, titleOf } from './activity'
import c from './CleanUp.module.css'
import s from './Dialog.module.css'
import { hub } from './hub'
import { bytes } from './Machines'
import p from './Settings.module.css'

/** Finished chats' worktrees by what their node_modules and build output take, to remove those of the chosen ones. */
export function CleanUp({ machines, tasks }: { machines: MachineState[]; tasks: TaskState[] }) {
  // By task id; measured only when asked, as it reads every file's size.
  const [sizes, setSizes] = useState<Record<string, number>>()
  const [picked, setPicked] = useState<string[]>([])
  const [asked, setAsked] = useState<string[]>([])
  const [error, setError] = useState('')
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t !== 'worktrees') return
        const { machineId, task, size } = msg
        if (!task) return setAsked(ids => ids.filter(id => id !== machineId))
        if (msg.error) setError(msg.error)
        if (size !== undefined) setSizes(all => ({ ...all, [task]: size }))
      }),
    [],
  )
  const online = machines.filter(m => m.online && !m.peer)
  const busy = online.some(m => asked.includes(m.id))
  const list = tasks
    .filter(t => t.status !== 'running' && sizes?.[t.id] && online.some(m => m.id === t.machineId))
    .toSorted((a, b) => (sizes?.[b.id] ?? 0) - (sizes?.[a.id] ?? 0))
  const chosen = list.filter(t => picked.includes(t.id))
  const total = bytes(chosen.reduce((sum, t) => sum + (sizes?.[t.id] ?? 0), 0))
  function ask(on: MachineState[], clean?: string[]) {
    setError('')
    setAsked(on.map(m => m.id))
    for (const m of on) hub.send({ t: 'worktrees', machineId: m.id, clean })
  }
  function remove() {
    const what = `node_modules and build output (${total}) from ${count(chosen.length, "finished chat's worktree", "finished chats' worktrees")}`
    if (!confirm(`Remove ${what}? Their branches, changes and history stay; carrying one on means installing again.`))
      return
    const on = online.filter(m => chosen.some(t => t.machineId === m.id))
    ask(
      on,
      chosen.map(t => t.id),
    )
    setPicked([])
  }
  return (
    <section className={`${s.form} ${p.card}`}>
      <h3>Clean up</h3>
      <p className={s.muted}>
        Finished chats keep their worktrees. Removing node_modules and build output that git ignores frees most of their
        space; branches, changes and history stay.
      </p>
      {list.length > 0 && (
        <>
          <label className={s.check}>
            <input
              type="checkbox"
              checked={chosen.length === list.length}
              onChange={e => setPicked(e.target.checked ? list.map(t => t.id) : [])}
            />
            All {list.length}
          </label>
          <ul className={c.list}>
            {list.map(t => (
              <li key={t.id}>
                <label className={s.check}>
                  <input
                    type="checkbox"
                    checked={picked.includes(t.id)}
                    onChange={e =>
                      setPicked(ids => (e.target.checked ? [...ids, t.id] : ids.filter(id => id !== t.id)))
                    }
                  />
                  <span className={c.title}>{firstLine(titleOf(t))}</span>
                  {online.length > 1 && <span className={s.muted}>{t.machineId}</span>}
                  <span className={s.muted}>{bytes(sizes?.[t.id] ?? 0)}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {sizes && !busy && !list.length && <p className={s.muted}>Nothing to clean up</p>}
      {error && <span className={s.error}>{error}</span>}
      <footer>
        <button
          type="button"
          disabled={busy || !online.length}
          onClick={() => {
            setSizes({})
            ask(online)
          }}
        >
          {busy ? 'Working…' : 'Find space'}
        </button>
        {list.length > 0 && (
          <button type="button" className={s.primary} disabled={busy || !chosen.length} onClick={remove}>
            Remove {total}…
          </button>
        )}
      </footer>
    </section>
  )
}
