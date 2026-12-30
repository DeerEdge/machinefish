import type { MachineState, PastSession, TaskState } from '@machinefish/protocol'
import { History, Search } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AgentLogo } from './AgentLogo'
import { hub } from './hub'
import o from './OpenSession.module.css'
import s from './Search.module.css'
import { ago } from './Timeline'
import { Now } from './useMachinefish'

type Props = {
  className: string
  machines: MachineState[]
  tasks: TaskState[]
  /** A chat was opened, which the app shows once the hub has it. */
  onStart: () => void
}

/** A sidebar row whose dialog lists the Claude Code and Codex sessions on the online machines, newest first, and opens
 * the one picked as a chat that carries it on. */
export function OpenSession({ className, machines, tasks, onStart }: Props) {
  const now = useContext(Now)
  const dialog = useRef<HTMLDialogElement>(null)
  // By machine, as each answers; asked anew each time the dialog opens.
  const [found, setFound] = useState<Record<string, PastSession[]>>({})
  const [query, setQuery] = useState('')
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'sessions.list') setFound(all => ({ ...all, [msg.machineId]: msg.sessions }))
      }),
    [],
  )
  function open() {
    setFound({})
    setQuery('')
    hub.send({ t: 'sessions.list' })
    dialog.current?.showModal()
  }
  function pick(machineId: string, { cli, id, cwd, title }: PastSession) {
    hub.send({ t: 'session.import', machineId, cli, session: id, repo: cwd, title })
    onStart()
    dialog.current?.close()
  }

  const q = query.trim().toLowerCase()
  // One already open is a chat in the sidebar.
  const opened = new Set(tasks.map(t => t.session))
  const list = Object.entries(found)
    .flatMap(([machineId, sessions]) => sessions.map(session => ({ machineId, session })))
    .filter(
      ({ machineId, session: { id, title, cwd, cli } }) =>
        !opened.has(id) && [title, cwd, cli, machineId].some(t => t.toLowerCase().includes(q)),
    )
    .sort((a, b) => b.session.at - a.session.at)
  const waiting = machines.some(m => m.online && !found[m.id])
  return (
    <>
      <button type="button" className={className} onClick={open}>
        <History /> Open session
      </button>
      {createPortal(
        <dialog ref={dialog} className={s.search} aria-label="Open a session" closedby="any">
          <div className={s.field}>
            <Search />
            <input
              aria-label="Search sessions"
              placeholder="Sessions by prompt, folder, machine…"
              value={query}
              onChange={e => setQuery(e.target.value)}
              // Enter opens the first match (and isn't passed on to the button that opened this); Tab reaches the rest.
              onKeyDown={e => {
                if (e.key !== 'Enter' || !list[0]) return
                e.preventDefault()
                pick(list[0].machineId, list[0].session)
              }}
            />
          </div>
          <ul className={`${s.results} ${o.sessions}`}>
            {list.map(({ machineId, session }) => (
              <li key={`${machineId} ${session.cli} ${session.id}`}>
                <button type="button" title={session.cwd} onClick={() => pick(machineId, session)}>
                  <AgentLogo agent={session.cli} />
                  <span className={s.label}>{session.title}</span>
                  <span className={s.meta}>
                    {machines.length > 1 && `${machineId}:`}
                    {session.cwd}
                  </span>
                  <time className={s.meta} dateTime={new Date(session.at).toISOString()}>
                    {ago(session.at, now)}
                  </time>
                </button>
              </li>
            ))}
          </ul>
          {!list.length && <p className={s.empty}>{waiting ? 'Looking for sessions…' : 'No sessions found'}</p>}
        </dialog>,
        document.body,
      )}
    </>
  )
}
