import {
  type MachineState,
  type Refused,
  type Storage,
  type StorageAct,
  type TaskState,
  type Worktree,
  worktreeState,
} from '@machinefish/protocol'
import { ArrowDown, ArrowUp, TriangleAlert } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import { count, descendants, firstLine, titleOf } from './activity'
import d from './Dialog.module.css'
import { hub } from './hub'
import { bytes } from './Machines'
import { ago } from './Timeline'
import { type Network, Now } from './useMachinefish'
import s from './Worktrees.module.css'

type Stored = { storage?: Storage; asked: number; going: string[]; refused: Refused[]; error?: string }

/** A machine's storage, measured as this shows and on `ask`, which can also free or remove worktrees (`going`, until
 * it has). */
export function useStorage(machineId: string, network?: Network) {
  const connection = network?.hub ?? hub
  const [stored, setStored] = useState<Stored>({ asked: 1, going: [], refused: [] })
  useEffect(() => {
    const off = connection.on(msg => {
      if (msg.t !== 'storage' || msg.machineId !== machineId) return
      const { storage, more, refused = [], error } = msg
      setStored(was => ({
        storage: storage ?? was.storage,
        asked: more ? was.asked : Math.max(0, was.asked - 1),
        going: more || was.asked > 1 ? was.going : [],
        refused: more ? was.refused : refused,
        error,
      }))
    })
    connection.send({ t: 'storage', machineId })
    return off
  }, [connection, machineId])
  const ask = (act: StorageAct = {}) => {
    const going = act.free ?? act.remove ?? []
    setStored(was => ({ ...was, asked: was.asked + 1, going: [...was.going, ...going], refused: [], error: undefined }))
    connection.send({ t: 'storage', machineId, ...act })
  }
  return { ...stored, ask }
}

type Row = { w: Worktree; task?: TaskState; title: string; state: ReturnType<typeof worktreeState> }
const FILTERS = { All: undefined, 'Safe to delete': 'safe', 'Has work': 'work', 'In use': 'used' } as const
const SORTS = {
  Worktree: (a, b) => a.title.localeCompare(b.title),
  Repository: (a, b) => (a.w.repo ?? '').localeCompare(b.w.repo ?? ''),
  State: (a, b) => a.state.text.localeCompare(b.state.text, undefined, { numeric: true }),
  Size: (a, b) => b.w.size - a.w.size,
  Changed: (a, b) => b.w.at - a.w.at,
} satisfies Record<string, (a: Row, b: Row) => number>
const sum = (rows: Row[], of: 'size' | 'rebuildable') => rows.reduce((n, r) => n + r.w[of], 0)
const nameOf = (path: string) => path.replace(/.*\//, '')

/** What of its work a worktree has nowhere else. */
const workOf = ({ changes, only }: Worktree) =>
  [changes && count(changes, 'uncommitted change'), only && count(only, 'commit')].filter(Boolean).join(' and ')

/** Why deleting would leave a worktree where it is; its chat's work is kept on its branch, or goes if `discard`. */
function staysFor({ w, task }: Row, discard: boolean) {
  const open = task && !task.closed
  if (w.changes && !open) return `has ${workOf(w)}, which no chat can keep on a branch`
  if (w.only && !w.branch && !(open && discard)) return `has ${count(w.only, 'commit')} on no branch`
}

type Props = {
  machine: MachineState
  network?: Network
  tasks: TaskState[]
  stored: ReturnType<typeof useStorage>
  /** Only this repository's, by its path. */
  repo?: string
  onOpenTask: (id: string, network?: string) => void
}

/** A machine's worktrees, agents' under those of the chats that started them, to free or delete the chosen ones. */
export function Worktrees({ machine, network, tasks, stored, repo, onOpenTask }: Props) {
  const now = useContext(Now)
  const [sort, setSort] = useState<{ by: keyof typeof SORTS; back: boolean }>({ by: 'Size', back: false })
  const [filter, setFilter] = useState<keyof typeof FILTERS>('All')
  const [picked, setPicked] = useState<string[]>([])
  const [discard, setDiscard] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)

  const rows = (stored.storage?.worktrees ?? [])
    .filter(w => !repo || w.repo === repo)
    .map((w): Row => {
      const task = tasks.find(t => t.id === w.id)
      const title = task ? firstLine(titleOf(task)) : (w.branch ?? nameOf(w.path))
      return { w, task, title, state: worktreeState(w, task) }
    })
  const is = FILTERS[filter]
  const shown = rows.filter(r => !is || r.state.is === is)
  const sorted = shown.toSorted((a, b) => SORTS[sort.by](a, b) * (sort.back ? -1 : 1))
  /** The chat it's listed under: the nearest above it that's shown. */
  const above = (r: Row): Row | undefined => {
    for (let t = r.task; t?.parentId; ) {
      const { parentId } = t
      const row = shown.find(o => o.w.id === parentId)
      if (row) return row
      t = tasks.find(o => o.id === parentId)
    }
  }
  const under = (parent: Row | undefined, depth: number): (Row & { depth: number })[] =>
    sorted.filter(r => above(r) === parent).flatMap(r => [{ ...r, depth }, ...under(r, depth + 1)])
  const listed = under(undefined, 0)
  const biggest = Math.max(1, ...rows.map(r => r.w.size))

  /** With the agents it started, as closing a chat closes these. */
  const family = (id: string) => [id, ...descendants(id, tasks).map(t => t.id)]
  const fixed = ({ w, state }: Row) =>
    stored.going.includes(w.id)
      ? 'Working on it…'
      : state.is === 'used' || w.held
        ? `Can't be deleted: ${state.text}`
        : rows.some(r => r.w.id !== w.id && family(w.id).includes(r.w.id) && r.state.is === 'used')
          ? 'An agent it started is working'
          : ''
  function pick(ids: string[], on: boolean) {
    const all = ids.flatMap(family)
    setPicked(was =>
      on
        ? [...new Set([...was, ...all])]
        : // Without one of its agents, a chat can't go either.
          was.filter(id => !all.includes(id) && !ids.some(i => family(id).includes(i))),
    )
  }
  const chosen = rows.filter(r => picked.includes(r.w.id) && !fixed(r))
  const pickable = listed.filter(r => !fixed(r))
  const freeing = chosen.filter(r => r.w.rebuildable)
  const stays = chosen.flatMap(r => staysFor(r, discard) ?? []).length
  const leaving = chosen.filter(r => !staysFor(r, discard))
  const chats = leaving.filter(r => r.task && !r.task.closed)
  const working = chats.filter(r => r.state.is === 'work')

  function free() {
    const what = `node_modules and build output (${bytes(sum(freeing, 'rebuildable'))}) from ${count(freeing.length, 'worktree')}`
    if (!confirm(`Remove ${what}? Branches, changes and chats stay; carrying one on means installing again.`)) return
    stored.ask({ free: freeing.map(r => r.w.id) })
    setPicked([])
  }
  function remove() {
    dialog.current?.close()
    stored.ask({ remove: leaving.map(r => r.w.id), discard, broken: leaving.some(r => r.w.broken) })
    setPicked([])
  }
  /** What becomes of a chosen one's work, if it isn't all elsewhere too. */
  function fate(r: Row) {
    const why = staysFor(r, discard)
    if (why) return `stays: it ${why}.`
    if (r.w.broken) return `${r.w.broken}, so git can't tell what its files hold: they go for good.`
    if (r.state.is !== 'work') return
    const branch = r.w.branch ?? `machinefish/${r.w.id}`
    return working.includes(r) && discard
      ? `${workOf(r.w)} will be lost for good.`
      : `${workOf(r.w)} ${r.w.changes + r.w.only === 1 ? 'stays' : 'stay'} on branch ${branch}.`
  }

  return (
    <>
      <div className={s.bar}>
        {Object.keys(FILTERS).map(name => (
          <button
            type="button"
            key={name}
            className={s.filter}
            aria-pressed={name === filter}
            onClick={() => setFilter(name as keyof typeof FILTERS)}
          >
            {name}
            <span className={s.muted}>
              {rows.filter(r => name === 'All' || r.state.is === FILTERS[name as keyof typeof FILTERS]).length}
            </span>
          </button>
        ))}
      </div>
      {stored.refused.length > 0 && (
        <ul className={s.refused} role="alert">
          {stored.refused.map(({ id, why }) => (
            <li key={id}>
              <TriangleAlert className={s.icon} />
              {rows.find(r => r.w.id === id)?.title ?? id} stays: {why}
            </li>
          ))}
        </ul>
      )}
      <table className={s.table}>
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                aria-label="Select all shown"
                disabled={!pickable.length}
                checked={pickable.length > 0 && pickable.every(r => picked.includes(r.w.id))}
                onChange={e =>
                  pick(
                    pickable.map(r => r.w.id),
                    e.target.checked,
                  )
                }
              />
            </th>
            {(Object.keys(SORTS) as (keyof typeof SORTS)[]).map(by => (
              <th key={by} aria-sort={by !== sort.by ? undefined : sort.back ? 'ascending' : 'descending'}>
                <button type="button" onClick={() => setSort({ by, back: by === sort.by && !sort.back })}>
                  {by}
                  {by === sort.by && (sort.back ? <ArrowUp /> : <ArrowDown />)}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {listed.map(r => {
            const { w, task, title, state, depth } = r
            const why = fixed(r)
            return (
              <tr key={w.id} className={stored.going.includes(w.id) ? s.going : undefined}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Select ${title}`}
                    title={why}
                    disabled={!!why}
                    checked={!why && picked.includes(w.id)}
                    onChange={e => pick([w.id], e.target.checked)}
                  />
                </td>
                <td className={s.name}>
                  {Array.from({ length: depth }, (_, i) => `${w.id}:${i}`).map(key => (
                    <i key={key} className={s.indent} />
                  ))}
                  {task && <AgentLogo agent={task.cli ?? 'claude'} />}
                  {task ? (
                    <button
                      type="button"
                      className={s.link}
                      title={title}
                      onClick={() => onOpenTask(w.id, network?.key)}
                    >
                      <span className={s.line}>{title}</span>
                    </button>
                  ) : (
                    <span className={`${s.line} ${s.mono}`} title={w.path}>
                      {title}
                    </span>
                  )}
                </td>
                <td className={s.line} title={`${w.repo ?? w.path} on ${machine.id}`}>
                  {w.repo ? nameOf(w.repo) : '—'} <span className={s.muted}>{machine.id}</span>
                </td>
                <td className={s.line} title={state.text}>
                  <i className={`${s.dot} ${s[state.is]}`} />
                  {state.text}
                </td>
                <td
                  className={s.size}
                  title={`${bytes(w.rebuildable)} of it is node_modules and build output, which can be made again`}
                >
                  <span className={s.number}>{bytes(w.size)}</span>
                  <svg className={s.meter} viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
                    <rect width="100" height="4" />
                    <rect className={s.again} width={(w.size / biggest) * 100} height="4" />
                    <rect className={s.own} width={((w.size - w.rebuildable) / biggest) * 100} height="4" />
                  </svg>
                </td>
                <td className={s.muted} title={new Date(w.at).toLocaleString()}>
                  {ago(w.at, now)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {stored.storage && !listed.length && (
        <p className={s.note}>{rows.length ? 'None match.' : 'No worktrees here.'}</p>
      )}
      {chosen.length > 0 && (
        <footer className={s.footer}>
          <span className={s.chosen}>{chosen.length} selected</span>
          <button type="button" className={s.action} onClick={() => setPicked([])}>
            Clear
          </button>
          <button type="button" className={s.action} disabled={!freeing.length} onClick={free}>
            Free space · {bytes(sum(freeing, 'rebuildable'))}
          </button>
          <button
            type="button"
            className={s.delete}
            onClick={() => {
              setDiscard(false)
              dialog.current?.showModal()
            }}
          >
            Delete… · {bytes(sum(chosen, 'size'))}
          </button>
        </footer>
      )}
      <dialog ref={dialog} className={d.dialog} closedby="any" aria-label="Delete worktrees">
        <div className={d.form}>
          <h3 className={s.title}>
            Delete {count(leaving.length, 'worktree')}, freeing {bytes(sum(leaving, 'size'))}?
          </h3>
          <p className={s.text}>
            {chats.length > 0 &&
              `${count(chats.length, 'chat')} ${chats.length === 1 ? 'goes too, with its' : 'go too, with their'} history. `}
            Files git ignores, such as .env, go for good.
          </p>
          {chosen.some(r => fate(r)) && (
            <ul className={s.fates}>
              {chosen.map(r => {
                const text = fate(r)
                return (
                  text && (
                    <li key={r.w.id}>
                      <strong className={s.line}>{r.title}</strong>
                      <span className={s.muted}>{text}</span>
                    </li>
                  )
                )
              })}
            </ul>
          )}
          {chosen.some(r => r.task && !r.task.closed && r.state.is === 'work') && (
            <label className={d.check}>
              <input type="checkbox" checked={discard} onChange={e => setDiscard(e.target.checked)} />
              Also delete the chats' branches, with the work above
            </label>
          )}
          <footer>
            <button type="button" className={s.action} onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button type="button" className={s.delete} disabled={!leaving.length} onClick={remove}>
              Delete {leaving.length}
              {stays > 0 && `, keep ${stays}`}
            </button>
          </footer>
        </div>
      </dialog>
    </>
  )
}

/** Those of one repository, measured as this shows. */
export function RepoWorktrees(props: Omit<Props, 'stored'>) {
  const { machine, network } = props
  const stored = useStorage(machine.id, network)
  if (stored.storage) return <Worktrees {...props} stored={stored} />
  return (
    <p className={s.note} role={stored.error ? 'alert' : undefined}>
      {stored.error ?? 'Measuring…'}
    </p>
  )
}
