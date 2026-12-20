import type {
  ClientMessage,
  Handshake,
  MachineState,
  Pairing,
  Peer,
  Settings,
  Spent,
  TaskEvent,
  TaskState,
} from '@machinefish/protocol'
import { useEffect, useReducer, useState } from 'react'
import { connect, hub } from './hub'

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

function reduce(s: State, msg: ClientMessage): State {
  if (msg.t === 'snapshot')
    return {
      ...s,
      machines: msg.machines,
      tasks: Object.fromEntries(msg.tasks.map(t => [t.id, t])),
      requests: msg.requests,
      // The hub sends what's asking to pair right after.
      pairing: [],
      settings: msg.settings,
      loaded: true,
    }
  if (msg.t === 'requests') return { ...s, requests: msg.requests }
  if (msg.t === 'peers') return { ...s, pairing: msg.pairing }
  if (msg.t === 'settings') return { ...s, settings: msg.settings }
  if (msg.t === 'spent') return { ...s, spent: msg.spent }
  if (msg.t === 'notice') return { ...s, notice: msg.text }
  if (msg.t === 'tasks.removed')
    return { ...s, tasks: Object.fromEntries(Object.entries(s.tasks).filter(([id]) => !msg.ids.includes(id))) }
  if (msg.t === 'machine.removed') return { ...s, machines: s.machines.filter(m => m.id !== msg.id) }
  if (msg.t === 'machine') return { ...s, machines: [...s.machines.filter(m => m.id !== msg.machine.id), msg.machine] }
  if (msg.t === 'task') {
    // A run that stopped mid-reply never sends the message its partial stood for.
    const events = (s.tasks[msg.task.id]?.events ?? []).filter(e => msg.task.status === 'running' || !isPartial(e))
    return { ...s, tasks: { ...s.tasks, [msg.task.id]: { ...msg.task, events } } }
  }
  if (msg.t === 'task.event') {
    const task = s.tasks[msg.id]
    if (!task) return s
    // Each partial holds the whole text so far, and the complete message replaces it.
    const replaces = isPartial(msg.event) || msg.event.type === 'assistant'
    const events = replaces ? task.events.filter(e => !isPartial(e)) : task.events
    return { ...s, tasks: { ...s.tasks, [msg.id]: { ...task, events: [...events, msg.event] } } }
  }
  return s
}

const shown = (s: State) => ({
  ...s,
  machines: s.machines.toSorted((a, b) => a.id.localeCompare(b.id)),
  tasks: Object.values(s.tasks),
})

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
  return shown(state)
}

export type Network = Peer & Pick<ReturnType<typeof shown>, 'machines' | 'tasks'>

/** The hubs this computer joined and may view, each with its live machines and tasks. */
export function useNetworks(enabled: boolean) {
  const [joined, setJoined] = useState<Peer[]>([])
  const [states, setStates] = useState<Record<string, State>>({})
  useEffect(() => {
    if (!enabled) return
    const off = hub.on(msg => {
      if (msg.t === 'peers') setJoined(msg.networks.filter(n => n.permission !== 'share'))
    })
    hub.send({ t: 'peers' })
    return off
  }, [enabled])
  const keys = joined.map(n => n.key).join()
  useEffect(() => {
    const views = keys ? keys.split(',').map(key => [key, connect(key)] as const) : []
    for (const [key, view] of views) view.on(msg => setStates(s => ({ ...s, [key]: reduce(s[key] ?? initial, msg) })))
    return () => {
      for (const [, view] of views) view.close()
    }
  }, [keys])
  return joined.map((n): Network => ({ ...n, ...shown(states[n.key] ?? initial) }))
}
