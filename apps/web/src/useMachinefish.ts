import {
  type ClientMessage,
  type Handshake,
  type MachineState,
  type Pairing,
  type Peer,
  type Settings,
  type Spent,
  STEPS,
  summary,
  type TaskEvent,
  type TaskState,
} from '@machinefish/protocol'
import { createContext, createElement, type ReactNode, useEffect, useMemo, useReducer, useState } from 'react'
import { type Connection, connect, hub } from './hub'

const isPartial = (e: TaskEvent) => e.type === 'partial'

type State = {
  machines: MachineState[]
  tasks: Record<string, TaskState>
  requests: Handshake[]
  pairing: Pairing[]
  loaded: boolean
  settings: Settings
  spent: Spent
  notice: string
  /** This hub's own public key. */
  self?: string
}
const initial: State = {
  machines: [],
  tasks: {},
  requests: [],
  pairing: [],
  loaded: false,
  settings: {},
  spent: {},
  notice: '',
}

function reduce(s: State, msg: ClientMessage | { t: 'closed' }): State {
  if (msg.t === 'closed') return { ...s, loaded: false }
  if (msg.t === 'snapshot')
    return {
      ...s,
      machines: msg.machines,
      // An older hub sends every event (and no count), which then all count as loaded.
      tasks: Object.fromEntries(
        msg.tasks.map(t => [t.id, t.count === undefined ? { ...summary(t), events: t.events, from: 0 } : t]),
      ),
      requests: msg.requests,
      // The hub sends what's asking to pair right after.
      pairing: [],
      settings: msg.settings,
      loaded: true,
    }
  if (msg.t === 'requests') return { ...s, requests: msg.requests }
  if (msg.t === 'peers') return { ...s, pairing: msg.pairing, self: msg.self }
  if (msg.t === 'settings') return { ...s, settings: msg.settings }
  if (msg.t === 'spent') return { ...s, spent: msg.spent }
  if (msg.t === 'notice') return { ...s, notice: msg.text }
  if (msg.t === 'tasks.removed')
    return { ...s, tasks: Object.fromEntries(Object.entries(s.tasks).filter(([id]) => !msg.ids.includes(id))) }
  if (msg.t === 'machine.removed') return { ...s, machines: s.machines.filter(m => m.id !== msg.id) }
  if (msg.t === 'machine') return { ...s, machines: [...s.machines.filter(m => m.id !== msg.machine.id), msg.machine] }
  if (msg.t === 'task') {
    const old = s.tasks[msg.task.id] ?? { events: [] }
    // A run that stopped mid-reply never sends the message its partial stood for.
    const events = old.events.filter(e => msg.task.status === 'running' || !isPartial(e))
    const step = msg.task.status === 'running' ? old.step : undefined
    // Its loop goes when the hub's task has none, which merging alone would keep.
    const task = { ...old, ...msg.task, loop: msg.task.loop, events, step }
    return { ...s, tasks: { ...s.tasks, [msg.task.id]: task } }
  }
  if (msg.t === 'task.event') {
    const old = s.tasks[msg.id]
    if (!old) return s
    const { event: e, n } = msg
    const task = {
      ...old,
      first: old.first ?? e.at,
      last: e.at ?? old.last,
      ran: e.type === 'system' && e.subtype === 'init' && typeof e.model === 'string' ? e.model : old.ran,
      step: STEPS.includes(e.type) ? e : old.step,
    }
    // Its chat isn't loaded: the page it loads will have this.
    if (old.from === undefined) return { ...s, tasks: { ...s.tasks, [msg.id]: task } }
    const next = old.from + old.events.filter(e => !isPartial(e)).length
    // Already in a page that loaded since; after a gap (missed events), the chat loads its latest page again.
    if (n !== undefined && n < next) return s
    if (n !== undefined && n > next)
      return { ...s, tasks: { ...s.tasks, [msg.id]: { ...task, events: [], from: undefined } } }
    // Each partial holds the whole text so far, and the complete message replaces it.
    const replaces = isPartial(e) || e.type === 'assistant'
    const events = replaces ? old.events.filter(e => !isPartial(e)) : old.events
    return { ...s, tasks: { ...s.tasks, [msg.id]: { ...task, events: [...events, e] } } }
  }
  if (msg.t === 'task.events') {
    const task = s.tasks[msg.id]
    const end = msg.from + msg.events.length
    // Pages load older than what's loaded, the first the latest; any newer events came live after it. An empty one
    // where the loaded ones start says there's no more to load.
    if (!task || (task.from !== undefined && (msg.from > task.from || end < task.from))) return s
    const events = [...msg.events.slice(0, (task.from ?? end) - msg.from), ...task.events]
    return { ...s, tasks: { ...s.tasks, [msg.id]: { ...task, events, from: msg.from, more: msg.more } } }
  }
  return s
}

const byId = (machines: MachineState[]) => machines.toSorted((a, b) => a.id.localeCompare(b.id))
const shown = (s: State) => ({ ...s, machines: byId(s.machines), tasks: Object.values(s.tasks) })

/** The time, for what's shown by how long ago it was. Read here, not from the clock: a component renders again only
 * when something it was given or reads changes. */
export const Now = createContext(0)
export function Clock({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(timer)
  }, [])
  return createElement(Now, { value: now }, children)
}

/** This computer's own machine, not one a paired computer shares or that joined from elsewhere. */
export const ownMachine = (machines: MachineState[]) => machines.find(m => m.online && !m.remote && !m.peer)
/** The online machine to preselect: the one `picked`, else this computer's own, else the first. */
export const startingMachine = (machines: MachineState[], picked?: string) =>
  machines.find(m => m.online && m.id === picked) ?? ownMachine(machines) ?? machines.find(m => m.online)

/** Live machines and tasks from the hub. */
export function useMachinefish() {
  const [state, dispatch] = useReducer(reduce, initial)
  useEffect(() => hub.on(dispatch), [])
  // Shown for a while, then put away.
  useEffect(() => {
    if (!state.notice) return
    const timer = setTimeout(() => dispatch({ t: 'notice', text: '' }), 10_000)
    return () => clearTimeout(timer)
  }, [state.notice])
  // Each by itself, so a chat's events leave what shows the machines alone, and the machines' samples the chats.
  const machines = useMemo(() => byId(state.machines), [state.machines])
  const tasks = useMemo(() => Object.values(state.tasks), [state.tasks])
  return { ...state, machines, tasks }
}

/** `mutual`: each computer shares with the other, so this one may use that hub's chats; `trusted`: that hub fully
 * trusts this computer, so this one may use all of them. */
type Joined = Peer & { mutual: boolean; trusted: boolean }
export type Network = Joined &
  Pick<ReturnType<typeof shown>, 'machines' | 'tasks' | 'settings' | 'loaded'> & { hub: Connection }

/** The hubs this computer joined, each with its live machines and tasks, and its view to talk to it through. */
export function useNetworks() {
  const [joined, setJoined] = useState<Joined[]>([])
  const [states, setStates] = useState<Record<string, State>>({})
  const [views, setViews] = useState<Record<string, Connection>>({})
  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t === 'peers')
        setJoined(
          msg.networks.map(n => ({
            ...n,
            mutual: n.permission !== 'read' && msg.peers.some(p => p.key === n.key && p.permission !== 'read'),
            trusted: n.permission === 'trust',
          })),
        )
    })
    hub.send({ t: 'peers' })
    return off
  }, [])
  const keys = joined.map(n => n.key).join()
  useEffect(() => {
    const take = (key: string, msg: Parameters<typeof reduce>[1]) =>
      setStates(s => ({ ...s, [key]: reduce(s[key] ?? initial, msg) }))
    const views = Object.fromEntries(
      keys ? keys.split(',').map(key => [key, connect(key, () => take(key, { t: 'closed' }))]) : [],
    )
    for (const [key, view] of Object.entries(views)) view.on(msg => take(key, msg))
    setViews(views)
    return () => {
      for (const view of Object.values(views)) view.close()
    }
  }, [keys])
  // One that can be reached again shows at once, not when its view next tries.
  const reachable = joined.flatMap(n => (n.error ? [] : n.key)).join()
  useEffect(() => {
    for (const key of reachable.split(',')) views[key]?.retry()
  }, [reachable, views])
  return joined.flatMap((n): Network[] => {
    const view = views[n.key]
    return view ? [{ ...n, ...shown(states[n.key] ?? initial), hub: view }] : []
  })
}
