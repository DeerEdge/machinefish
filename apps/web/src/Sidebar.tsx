import type { MachineState, Task } from '@machinefish/protocol'
import { FolderGit2, Gauge, ListChecks, Monitor, Plus, Search, Workflow } from 'lucide-react'
import { AgentLogo } from './AgentLogo'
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

const Dot = ({ status }: { status: Task['status'] }) => <i className={cx(s.dot, s[status])} />

type Props = {
  selected: string
  onSelect: (taskId: string) => void
  onOpenTerminal: (machineId: string) => void
}

function MachineTree({ m, tasks, selected, onSelect, onOpenTerminal }: Props & { m: MachineState; tasks: Task[] }) {
  const repos = Map.groupBy(tasks, t => t.repo)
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
            <button
              type="button"
              key={t.id}
              className={cx(s.row, s.session, t.id === selected && s.selected)}
              onClick={() => onSelect(t.id)}
            >
              <Dot status={t.status} />
              <AgentLogo agent="claude" />
              <span className={s.title}>{t.prompt}</span>
              <span className={s.meta}>{t.id}</span>
            </button>
          ))}
        </div>
      ))}
    </>
  )
}

export function Sidebar({ machines, tasks, ...props }: Props & { machines: MachineState[]; tasks: Task[] }) {
  return (
    <nav className={s.nav}>
      <div className={s.row}>
        <Search /> Search <span className={s.meta}>⌘K</span>
      </div>
      <div className={s.row}>
        <ListChecks /> Tasks
      </div>
      <div className={s.row}>
        <Workflow /> Automations
      </div>
      <div className={s.row}>
        <Gauge /> Usage
      </div>
      <div className={s.section}>
        Machines
        <button type="button">
          <Plus /> Add
        </button>
      </div>
      {machines.map(m => (
        <MachineTree key={m.id} m={m} tasks={tasks.filter(t => t.machineId === m.id)} {...props} />
      ))}
    </nav>
  )
}
