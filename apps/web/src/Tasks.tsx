import type { Cli, Goal, MachineState, Task, TaskState } from '@machinefish/protocol'
import { Circle, CircleCheck, CircleDot } from 'lucide-react'
import { AgentLogo } from './AgentLogo'
import { firstLine } from './activity'
import { Dot } from './Sidebar'
import s from './Tasks.module.css'

const MARKS = {
  completed: [CircleCheck, 'done'],
  in_progress: [CircleDot, 'in progress'],
  pending: [Circle, 'pending'],
} as const

export const progress = (goals: Goal[]) => `${goals.filter(g => g.status === 'completed').length}/${goals.length}`

/** A goal list as a checklist: what's done, what's in progress, what's left. */
export function GoalList({ goals }: { goals: Goal[] }) {
  return (
    <ul className={s.goals}>
      {goals.map(g => {
        const [Icon, label] = MARKS[g.status]
        return (
          <li key={g.id} className={s[g.status]}>
            <Icon role="img" aria-label={label} />
            {g.text}
          </li>
        )
      })}
    </ul>
  )
}

type Orchestrator = {
  key: string
  title: string
  status: Task['status']
  cli: Cli
  machine: string
  goals: Goal[]
  at: number
  /** Its last activity. */
  last?: number
  open: () => void
}

type Props = {
  tasks: TaskState[]
  machines: MachineState[]
  onOpen: (id: string) => void
  onOpenSession: (machineId: string, key: string) => void
}

/** Every orchestrator, task chats and terminal Claude sessions alike, with the goals it set itself, newest first. */
export function Tasks({ tasks, machines, onOpen, onOpenSession }: Props) {
  const list: Orchestrator[] = [
    // A terminal session is live, so it comes first.
    ...machines
      .filter(m => m.online)
      .flatMap(m =>
        (m.sessions ?? []).map(t => ({
          key: t.sessionId,
          title: t.name,
          status: t.status === 'busy' || t.status === 'shell' ? ('running' as const) : ('done' as const),
          cli: t.cli,
          machine: m.id,
          goals: t.goals ?? [],
          at: Number.POSITIVE_INFINITY,
          last: t.at,
          open: () => onOpenSession(m.id, t.key),
        })),
      ),
    ...tasks
      .filter(t => t.role === 'orchestrator')
      .map(t => ({
        key: t.id,
        title: firstLine(t.prompt),
        status: t.status,
        cli: t.cli ?? 'claude',
        machine: t.machineId,
        goals: t.goals ?? [],
        at: t.events[0]?.at ?? 0, // its first prompt's
        last: t.events.at(-1)?.at ?? 0,
        open: () => onOpen(t.id),
      })),
  ].sort((a, b) => b.at - a.at)
  return (
    <div className={s.tasks}>
      {list.map(o => (
        <section key={o.key} className={s.orchestrator}>
          <button type="button" className={s.row} onClick={o.open}>
            <Dot status={o.status} at={o.last} />
            <AgentLogo agent={o.cli} />
            <span className={s.title}>{o.title}</span>
            <span className={s.meta}>{o.machine}</span>
            <span className={s.meta}>{o.goals.length ? progress(o.goals) : 'no goal list'}</span>
          </button>
          {o.goals.length > 0 && <GoalList goals={o.goals} />}
        </section>
      ))}
    </div>
  )
}
