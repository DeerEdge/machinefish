import type { Handshake, MachineState, Settings, Spent, TaskEvent, TaskState } from '@machinefish/protocol'
import { useEffect, useState } from 'react'
import { hub } from './hub'

const isPartial = (e: TaskEvent) => e.type === 'partial'

/** Live machines and tasks from the hub. */
export function useMachinefish() {
  const [machines, setMachines] = useState<MachineState[]>([])
  const [tasks, setTasks] = useState<Record<string, TaskState>>({})
  const [requests, setRequests] = useState<Handshake[]>([])
  const [loaded, setLoaded] = useState(false)
  const [settings, setSettings] = useState<Settings>({})
  const [spent, setSpent] = useState<Spent>({})
  const [notice, setNotice] = useState('')
  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t === 'snapshot') {
          setMachines(msg.machines)
          setTasks(Object.fromEntries(msg.tasks.map(t => [t.id, t])))
          setRequests(msg.requests)
          setSettings(msg.settings)
          setLoaded(true)
        } else if (msg.t === 'requests') setRequests(msg.requests)
        else if (msg.t === 'settings') setSettings(msg.settings)
        else if (msg.t === 'spent') setSpent(msg.spent)
        else if (msg.t === 'notice') setNotice(msg.text)
        else if (msg.t === 'tasks.removed')
          setTasks(ts => Object.fromEntries(Object.entries(ts).filter(([id]) => !msg.ids.includes(id))))
        else if (msg.t === 'machine.removed') setMachines(ms => ms.filter(m => m.id !== msg.id))
        else if (msg.t === 'machine') setMachines(ms => [...ms.filter(m => m.id !== msg.machine.id), msg.machine])
        else if (msg.t === 'task')
          setTasks(ts => {
            // A run that stopped mid-reply never sends the message its partial stood for.
            const events = (ts[msg.task.id]?.events ?? []).filter(e => msg.task.status === 'running' || !isPartial(e))
            return { ...ts, [msg.task.id]: { ...msg.task, events } }
          })
        else if (msg.t === 'task.event')
          setTasks(ts => {
            const task = ts[msg.id]
            if (!task) return ts
            // Each partial holds the whole text so far, and the complete message replaces it.
            const replaces = isPartial(msg.event) || msg.event.type === 'assistant'
            const events = replaces ? task.events.filter(e => !isPartial(e)) : task.events
            return { ...ts, [msg.id]: { ...task, events: [...events, msg.event] } }
          })
      }),
    [],
  )
  // Shown for a while, then put away.
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 10_000)
    return () => clearTimeout(timer)
  }, [notice])
  return {
    machines: machines.toSorted((a, b) => a.id.localeCompare(b.id)),
    tasks: Object.values(tasks),
    requests,
    loaded,
    settings,
    spent,
    notice,
  }
}
