import type { MachineState, Settings, Task, TaskState } from '@machinefish/protocol'
import { FolderGit2, Gauge, ListChecks, Monitor, Search } from 'lucide-react'
import { AddMachine } from './AddMachine'
import { AgentLogo } from './AgentLogo'
import { now } from './activity'
import { NewTask } from './NewTask'
import s from './Sidebar.module.css'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

function Spark({ values }: { values: number[] }) {
  const points = values.map((v, i) => `${i * 2},${16 - (v / 100) * 16}`).join(' ')
  return (
    <svg
      className={cx(s.spark, Math.max(...values) > 80 && s.hot)}
      viewBox="0 0 58 16"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline points={points} />
    </svg>
  )
}

export const Dot = ({ status }: { status: Task['status'] }) => <i className={cx(s.dot, s[status])} />

type Props = {
  selected: string
  onSelect: (taskId: string) => void
  onOpenTerminal: (machineId: string) => void
}

type RowProps = {
  task: TaskState
  all: TaskState[]
  host?: string
  selected: string
  onSelect: (taskId: string) => void
}

/** An agent and, indented under it, the agents it started, wherever they run. */
function AgentRow({ task: t, all, host = t.machineId, selected, onSelect }: RowProps) {
  const children = all.filter(c => c.parentId === t.id)
  return (
    <>
      <button
        type="button"
        className={cx(s.row, s.session, t.id === selected && s.selected)}
        onClick={() => onSelect(t.id)}
      >
        <Dot status={t.status} />
        <AgentLogo agent={t.cli ?? 'claude'} />
        <span className={s.text}>
          <span className={s.title}>{t.prompt}</span>
          {t.status === 'running' && <span className={s.now}>{now(t, all)}</span>}
        </span>
        {/* One short label so the title keeps its room: where it runs if not with its parent, else what it is. */}
        <span className={s.meta}>
          {t.machineId !== host ? `@${t.machineId}` : t.role === 'orchestrator' ? t.id : t.role}
        </span>
      </button>
      {children.length > 0 && (
        <div className={s.children}>
          {children.map(c => (
            <AgentRow key={c.id} task={c} all={all} host={t.machineId} selected={selected} onSelect={onSelect} />
          ))}
        </div>
      )}
    </>
  )
}

function MachineTree({ m, all, selected, onSelect, onOpenTerminal }: Props & { m: MachineState; all: TaskState[] }) {
  const tasks = all.filter(t => t.machineId === m.id)
  const repos = Map.groupBy(
    tasks.filter(t => !t.parentId),
    t => t.repo,
  )
  return (
    <>
      <button
        type="button"
        className={cx(s.row, s.machine, !m.online && s.offline)}
        disabled={!m.online}
        title={`Open a terminal on ${m.id}`}
        onClick={() => onOpenTerminal(m.id)}
      >
        <Monitor /> {m.id} <span className={s.meta}>{m.online ? tasks.length : 'offline'}</span>
        {m.online && m.cpu.length > 1 && <Spark values={m.cpu} />}
      </button>
      {[...repos].map(([repo, list]) => (
        <div key={repo}>
          <div className={cx(s.row, s.project)} title={repo}>
            <FolderGit2 /> {repo.split('/').pop()}
          </div>
          {list.map(t => (
            <AgentRow key={t.id} task={t} all={all} selected={selected} onSelect={onSelect} />
          ))}
        </div>
      ))}
    </>
  )
}

type SidebarProps = Props & {
  machines: MachineState[]
  tasks: TaskState[]
  settings: Settings
  onShowTasks: () => void
  onStartTask: () => void
  onUsage: () => void
}

export function Sidebar({ machines, tasks, settings, onShowTasks, onStartTask, onUsage, ...props }: SidebarProps) {
  return (
    <nav className={s.nav}>
      <div className={s.row}>
        <Search /> Search <span className={s.meta}>⌘K</span>
      </div>
      <div className={s.tasks}>
        <button type="button" className={cx(s.row, s.link)} onClick={onShowTasks}>
          <ListChecks /> Tasks <span className={s.meta}>{tasks.length}</span>
        </button>
        <NewTask className={s.add} machines={machines} onStart={onStartTask} />
      </div>
      <button type="button" className={cx(s.row, s.link)} onClick={onUsage}>
        <Gauge /> Usage
      </button>
      <div className={s.section}>
        Machines
        <AddMachine settings={settings} />
      </div>
      {machines.map(m => (
        <MachineTree key={m.id} m={m} all={tasks} {...props} />
      ))}
    </nav>
  )
}
