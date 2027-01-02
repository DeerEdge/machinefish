import type { Cli, Goal, MachineState, Task, TaskState } from '@machinefish/protocol'
import { Circle, CircleCheck, CircleDot, GitBranch } from 'lucide-react'
import { Fragment, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import { firstLine, now, rollup } from './activity'
import { hub, onPhone } from './hub'
import { continueSession, Dot, isChat } from './Sidebar'
import s from './Tasks.module.css'
import { BranchActions, whereIs } from './TaskView'
import { useCompact } from './useCompact'

const MARKS = {
  completed: [CircleCheck, 'done'],
  in_progress: [CircleDot, 'in progress'],
  pending: [Circle, 'pending'],
} as const

export const progress = (goals: Goal[]) => `${goals.filter(g => g.status === 'completed').length}/${goals.length}`

/** A goal list as a checklist: what's done, what's in progress, what's left. */
export function GoalList({ goals, compact = false }: { goals: Goal[]; compact?: boolean }) {
  return (
    <ul className={`${s.goals} ${compact ? s.compact : ''}`} tabIndex={compact && goals.length > 5 ? 0 : undefined}>
      {(compact
        ? [...goals.filter(g => g.status !== 'completed'), ...goals.filter(g => g.status === 'completed')]
        : goals
      ).map(g => {
        const [Icon, label] = MARKS[g.status]
        return (
          <li key={g.id} className={s[g.status]}>
            <Icon role="img" aria-label={label} />
            <span title={compact ? g.text : undefined}>{g.text}</span>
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
  /** The agents a task chat or terminal started. */
  workers: TaskState[]
  tree?: ReturnType<typeof rollup>
  /** Whether it's outside any project, as the sidebar's Chats groups have it. */
  chat: boolean
  /** A task chat removed from the sidebar. */
  hidden?: boolean
  loop?: Task['loop']
}

type Props = {
  tasks: TaskState[]
  machines: MachineState[]
  onOpen: (id: string) => void
  onOpenSession: (machineId: string, key: string) => void
  /** A terminal session that ended was opened as a chat. */
  onStart: () => void
  /** A machine to show only the chats outside any project of, at first: a sidebar Chats group in full. */
  chats?: string
}

/** Every orchestrator, task chats and terminal Claude sessions alike (ones that ended too), with the goals it set
 * itself and the agents it started, newest first; then the branches closed tasks kept. On one machine or all, chats
 * outside any project or everything; a machine that's offline can be forgotten. */
export function Tasks({ tasks, machines, onOpen, onOpenSession, onStart, chats }: Props) {
  const compact = useCompact()
  const [picked, setPicked] = useState(chats ?? '')
  const [onlyChats, setOnlyChats] = useState(!!chats)
  const opened = new Set(tasks.map(t => t.session))
  const ids = [...new Set([...machines.map(m => m.id), ...tasks.map(t => t.machineId)])].sort()
  // A machine that's been forgotten shows all again.
  const only = ids.includes(picked) ? picked : ''
  const offline = only && !machines.some(m => m.id === only && m.online)
  // Only online machines' sessions are shown, so an offline one's agents go with the terminal-started ones.
  const parents = new Set([
    ...tasks.map(t => t.id),
    ...machines.flatMap(m => (m.online ? (m.sessions ?? []) : []).map(t => t.key)),
  ])
  // Agents a plain terminal started (with mf, or a CLI it doesn't follow) have no chat to sit under.
  const loose = Map.groupBy(
    tasks.filter(t => t.parentId && !parents.has(t.parentId)),
    t => t.parentId ?? '',
  )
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
          workers: tasks.filter(w => w.parentId === t.key),
          tree: rollup(t.key, tasks),
          chat: isChat(t.cwd, m.home),
        })),
      ),
    ...machines.flatMap(m =>
      (m.history ?? [])
        .filter(p => !opened.has(p.id) && !(m.online && m.sessions?.some(t => t.sessionId === p.id)))
        .map(p => ({
          key: p.id,
          title: p.title,
          status: 'done' as const,
          cli: p.cli,
          machine: m.id,
          goals: [],
          at: p.at,
          last: p.at,
          open: () => continueSession(m, p, onStart),
          workers: [],
          chat: isChat(p.cwd, m.home),
        })),
    ),
    ...[...loose].map(([key, workers]) => ({
      key,
      title: 'Agents started in a terminal',
      status: workers.some(w => w.status === 'running') ? ('running' as const) : ('done' as const),
      cli: workers[0].cli ?? 'claude',
      machine: workers[0].machineId,
      goals: [],
      at: Math.max(...workers.map(w => w.first ?? 0)),
      last: Math.max(...workers.map(w => w.last ?? 0)),
      open: () => onOpen(workers[0].id),
      workers,
      tree: rollup(key, tasks),
      chat: false,
    })),
    ...tasks
      // A sub-orchestrator shows under its parent.
      .filter(t => t.role === 'orchestrator' && !t.parentId)
      .map(t => ({
        key: t.id,
        title: t.name || firstLine(t.prompt),
        status: t.status,
        cli: t.cli ?? 'claude',
        machine: t.machineId,
        goals: t.goals ?? [],
        at: t.first ?? 0, // its first prompt's
        last: t.last ?? 0,
        open: () => onOpen(t.id),
        workers: tasks.filter(w => w.parentId === t.id),
        tree: rollup(t.id, tasks),
        chat: isChat(t.repo, machines.find(m => m.id === t.machineId)?.home),
        hidden: t.hidden,
        loop: t.loop,
      })),
  ]
    .filter(o => (!only || o.machine === only) && (!onlyChats || o.chat))
    .sort((a, b) => b.at - a.at)
  const kept = machines.flatMap(m =>
    m.online && (!only || m.id === only) ? (m.branches ?? []).filter(b => !b.worktree).map(b => ({ m: m.id, b })) : [],
  )
  return (
    <div className={s.tasks}>
      <div className={s.filter}>
        <select aria-label="Machine" value={only} onChange={e => setPicked(e.target.value)}>
          <option value="">All machines</option>
          {ids.map(id => (
            <option key={id}>{id}</option>
          ))}
        </select>
        <label className={s.check}>
          <input type="checkbox" checked={onlyChats} onChange={e => setOnlyChats(e.target.checked)} />
          Only chats outside projects
        </label>
        {!onPhone && offline && (
          <button
            type="button"
            onClick={() =>
              confirm(`Forget ${only}? Its tasks' records go from machinefish; it comes back if it connects again.`) &&
              hub.send({ t: 'machine.forget', id: only })
            }
          >
            Forget this machine
          </button>
        )}
      </div>
      {list.map(o => (
        <section key={o.key} className={s.orchestrator}>
          <button type="button" className={s.row} onClick={o.open}>
            <Dot status={o.status} at={o.last} />
            <AgentLogo agent={o.cli} />
            <span className={s.title}>{o.title}</span>
            {o.tree && <span className={s.meta}>{[o.tree.running, o.tree.cost].filter(Boolean).join(' · ')}</span>}
            <span className={s.meta}>{o.machine}</span>
            {(!compact || o.goals.length > 0) && (
              <span className={s.meta}>{o.goals.length ? progress(o.goals) : 'no goal list'}</span>
            )}
            {o.loop && (
              <span className={s.meta}>
                {o.loop.goals ? `backlog ${o.loop.goals.length}` : `loop ${o.loop.runs}/${o.loop.max}`}
              </span>
            )}
          </button>
          {o.hidden && (
            <div className={s.branch}>
              <span className={`${s.meta} ${s.clip}`}>Removed from the sidebar</span>
              <button type="button" onClick={() => hub.send({ t: 'task.hide', id: o.key, show: true })}>
                Show in sidebar
              </button>
            </div>
          )}
          {o.goals.length > 0 && <GoalList goals={o.goals} />}
          <Workers workers={o.workers} tasks={tasks} machine={o.machine} onOpen={onOpen} />
        </section>
      ))}
      {kept.length > 0 && (
        <section className={s.orchestrator}>
          <h3 className={s.heading}>Branches kept from closed tasks</h3>
          {kept.map(({ m, b }) => (
            <div key={b.id} className={s.branch}>
              <GitBranch />
              machinefish/{b.id}
              <span className={`${s.meta} ${s.clip}`} title={`${m}:${b.repo}`}>
                {whereIs(b)} · {m}:{b.repo}
              </span>
              <BranchActions machineId={m} branch={b} />
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

type WorkersProps = Pick<Props, 'tasks' | 'onOpen'> & { workers: TaskState[]; machine: string }

/** An orchestrator's agents, with each sub-orchestrator's indented under it. */
function Workers({ workers, tasks, machine, onOpen }: WorkersProps) {
  return workers.map(w => {
    const tree = rollup(w.id, tasks)
    const under = tasks.filter(c => c.parentId === w.id)
    return (
      <Fragment key={w.id}>
        <button type="button" className={`${s.row} ${s.worker}`} onClick={() => onOpen(w.id)}>
          <Dot status={w.status} at={w.last} />
          <AgentLogo agent={w.cli ?? 'claude'} />
          <span className={s.title}>{firstLine(w.prompt)}</span>
          <span className={`${s.meta} ${s.clip}`}>
            {[w.status === 'running' ? now(w, tasks) : w.role, tree?.running, tree?.cost].filter(Boolean).join(' · ')}
          </span>
          {w.machineId !== machine && <span className={s.meta}>@{w.machineId}</span>}
        </button>
        {under.length > 0 && (
          <div className={s.nested}>
            <Workers workers={under} tasks={tasks} machine={w.machineId} onOpen={onOpen} />
          </div>
        )}
      </Fragment>
    )
  })
}
