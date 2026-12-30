import type { MachineState, TaskEvent, TaskState } from '@machinefish/protocol'
import { useContext, useEffect, useState } from 'react'
import { Chat } from './Chat'
import { Hub } from './hub'
import s from './SessionChat.module.css'

// As many as the hub keeps of a task's chat.
const MAX_EVENTS = 2000

type Props = {
  machineId: string
  machine?: MachineState
  shellKey: string
  worker?: string
  focus: boolean
  readOnly?: string
}

/** A Claude session in one of the machine's terminals as a chat, live from its transcript: a message sent here is
 * typed into the terminal, so the two are views of one session. With `worker`, one of its subagents, read-only, or
 * the output of one of its background commands. `readOnly`: why this computer may only see it, as another hub's. */
export function SessionChat({ machineId, machine, shellKey, worker, focus, readOnly }: Props) {
  const hub = useContext(Hub)
  const [events, setEvents] = useState<TaskEvent[]>([])
  useEffect(() => {
    const ref = crypto.randomUUID()
    let lost = false
    const watch = () => {
      lost = false
      setEvents([])
      hub.send({ t: 'session.watch', ref, machineId, key: shellKey, worker })
    }
    // Watched again once the machine is there after a new hub connection (a snapshot) or a new agent connection.
    const seen = (online = false) => {
      if (!online) lost = true
      else if (lost) watch()
    }
    const off = hub.on(msg => {
      // A command's output comes whole each time.
      if (msg.t === 'session.events' && msg.ref === ref)
        setEvents(es => (msg.events[0]?.type === 'output' ? msg.events : [...es, ...msg.events].slice(-MAX_EVENTS)))
      else if (msg.t === 'snapshot') {
        lost = true
        seen(msg.machines.find(m => m.id === machineId)?.online)
      } else if (msg.t === 'machine' && msg.machine.id === machineId) seen(msg.machine.online)
    })
    watch()
    return () => {
      off()
      hub.send({ t: 'session.unwatch', ref })
    }
  }, [hub, machineId, shellKey, worker])

  const output = events.findLast(e => e.type === 'output')
  if (output) return <pre className={s.output}>{String(output.text)}</pre>
  const session = machine?.sessions?.find(t => t.key === shellKey)
  const status = worker ? session?.workers.find(w => w.id === worker)?.status : session?.status
  // Claude reports `shell` while it waits on a background command, which is working too.
  const running = status === 'running' || status === 'busy' || status === 'shell'
  const task: TaskState = {
    id: '',
    machineId,
    repo: session?.cwd ?? '',
    prompt: session?.name ?? '',
    role: 'orchestrator',
    status: running ? 'running' : 'done',
    goals: worker ? undefined : session?.goals,
    events,
  }
  return (
    <Chat
      task={task}
      focus={focus}
      draft={`${machineId}/${shellKey}`}
      readOnly={readOnly || !!worker || !session}
      onSend={(text, images) => hub.send({ t: 'session.send', machineId, key: shellKey, text, images })}
      onAnswer={(id, answers) => hub.send({ t: 'session.answer', machineId, key: shellKey, id, answers })}
    />
  )
}
