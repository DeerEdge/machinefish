import type { MachineState, TaskState } from '@machinefish/protocol'
import { LayoutGrid, MessageSquare, Monitor, Search as SearchIcon } from 'lucide-react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import { firstLine } from './activity'
import { hub } from './hub'
import s from './Search.module.css'

/** Cmd+K on a Mac, Ctrl+K elsewhere. */
export const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent)
export const SHORTCUT = MAC ? '⌘K' : 'Ctrl K'
const MAX_RESULTS = 50

type Result = { key: string; icon: ReactNode; label: string; detail?: string; kind: string; open: () => void }
type Hits = { q: string; hits: { id: string; snippet: string }[] }

type Props<View> = {
  open: boolean
  onOpenChange: (open: boolean) => void
  machines: MachineState[]
  tasks: TaskState[]
  views: View[]
  onView: (view: View) => void
  /** Shows the machines. */
  onMachine: () => void
  onTask: (id: string) => void
  onSession: (machineId: string, key: string) => void
}

/** Finds task chats (by title, id or anything said in them), terminal sessions, machines and views, and opens one. */
export function Search<View extends string>({ open, onOpenChange, machines, tasks, views, ...on }: Props<View>) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [said, setSaid] = useState<Hits>()
  const id = useId()

  // Caught before a terminal can take it as its own key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(MAC ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return
      e.preventDefault()
      e.stopPropagation()
      onOpenChange(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onOpenChange])
  useEffect(() => {
    if (!open) return dialog.current?.close()
    setQuery('')
    setActive(0)
    dialog.current?.showModal()
  }, [open])
  // What was said is searched on the hub, which has every chat's events.
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'search') setSaid(msg)
      }),
    [],
  )
  useEffect(() => {
    if (query.trim().length < 2) return
    const timer = setTimeout(() => hub.send({ t: 'search', q: query }), 150)
    return () => clearTimeout(timer)
  }, [query])

  const q = query.trim().toLowerCase()
  const has = (...texts: string[]) => texts.some(t => t.toLowerCase().includes(q))
  const results: Result[] = [
    ...views
      .filter(v => has(v))
      .map(v => ({
        key: `view ${v}`,
        icon: <LayoutGrid />,
        label: v,
        kind: 'view',
        open: () => on.onView(v),
      })),
    ...machines
      .filter(m => has(m.id))
      .map(m => ({
        key: `machine ${m.id}`,
        icon: <Monitor />,
        label: m.id,
        kind: 'machine',
        open: on.onMachine,
      })),
    ...machines.flatMap(m =>
      (m.online ? (m.sessions ?? []) : [])
        .filter(t => has(t.name, t.cwd))
        .map(t => ({
          key: `session ${t.sessionId}`,
          icon: <AgentLogo agent={t.cli} />,
          label: t.name,
          detail: m.id,
          kind: 'session',
          open: () => on.onSession(m.id, t.key),
        })),
    ),
    ...tasks
      .filter(t => has(t.prompt, t.id))
      .map(t => ({
        key: `task ${t.id}`,
        icon: <AgentLogo agent={t.cli ?? 'claude'} />,
        label: firstLine(t.prompt),
        detail: t.id,
        kind: t.role,
        open: () => on.onTask(t.id),
      })),
    ...(said?.q === query ? said.hits : []).flatMap(({ id, snippet }) => {
      const task = tasks.find(t => t.id === id)
      return task
        ? [
            {
              key: `said ${id}`,
              icon: <MessageSquare />,
              label: snippet,
              detail: firstLine(task.prompt),
              kind: 'message',
              open: () => on.onTask(id),
            },
          ]
        : []
    }),
  ].slice(0, MAX_RESULTS)
  const current = Math.min(active, results.length - 1)
  const pick = (result: Result) => {
    dialog.current?.close()
    result.open()
  }

  return (
    <dialog ref={dialog} className={s.search} aria-label="Search" closedby="any" onClose={() => onOpenChange(false)}>
      <div className={s.field}>
        <SearchIcon />
        <input
          role="combobox"
          aria-label="Search"
          aria-expanded={results.length > 0}
          aria-controls={`${id}list`}
          aria-autocomplete="list"
          aria-activedescendant={current < 0 ? undefined : `${id}${current}`}
          placeholder="Chats, sessions, machines, views…"
          value={query}
          onChange={e => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && results[current]) pick(results[current])
            else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && results.length) {
              e.preventDefault()
              setActive((current + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            }
          }}
        />
      </div>
      <div id={`${id}list`} role="listbox" aria-label="Results" className={s.results}>
        {results.map((r, i) => (
          // Not in the tab order: the arrow keys move through the results, as the field says which one is active.
          <button
            type="button"
            key={r.key}
            id={`${id}${i}`}
            role="option"
            aria-selected={i === current}
            tabIndex={-1}
            onClick={() => pick(r)}
            onMouseMove={() => setActive(i)}
          >
            {r.icon}
            <span className={s.label}>{r.label}</span>
            {r.detail && <span className={s.meta}>{r.detail}</span>}
            <span className={s.meta}>{r.kind}</span>
          </button>
        ))}
      </div>
      {!results.length && <p className={s.empty}>Nothing found</p>}
    </dialog>
  )
}
