import { FolderGit2, Gauge, GitBranch, ListChecks, Monitor, Plus, Search, SquareTerminal, Workflow } from 'lucide-react'
import { AgentLogo } from './AgentLogo'
import type { Machine, Status } from './data'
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

const Dot = ({ status }: { status: Status }) => <i className={cx(s.dot, s[status])} />

type SelectProps = { selected: string; onSelect: (id: string) => void; onOpenTerminal: (machineId: string) => void }

function MachineTree({ m, selected, onSelect, onOpenTerminal }: SelectProps & { m: Machine }) {
  const projects = m.projects ?? []
  const count = projects.flatMap(p => p.worktrees.flatMap(w => w.sessions)).length
  return (
    <>
      <button
        type="button"
        className={cx(s.row, s.machine, !m.online && s.offline)}
        disabled={!m.online}
        title={`Open a terminal on ${m.id}`}
        onClick={() => onOpenTerminal(m.id)}
      >
        <Monitor /> {m.id} <span className={s.meta}>{m.online ? count : 'offline'}</span>
        {m.online && m.cpu.length > 1 && <Spark values={m.cpu} />}
      </button>
      {projects.map(p => (
        <div key={p.name}>
          <div className={cx(s.row, s.project)}>
            <FolderGit2 /> {p.name}
          </div>
          {p.worktrees.map(w => (
            <div key={w.branch}>
              <div className={cx(s.row, s.worktree)}>
                <GitBranch /> {w.branch}
              </div>
              {w.sessions.map(x => (
                <button
                  type="button"
                  key={x.id}
                  className={cx(s.row, s.session, x.id === selected && s.selected)}
                  onClick={() => onSelect(x.id)}
                >
                  <Dot status={x.status} />
                  {x.agent === 'command' ? <SquareTerminal /> : <AgentLogo agent={x.agent} />}
                  <span className={s.title}>{x.title}</span>
                  <span className={s.meta}>
                    {x.model} {x.age}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      ))}
    </>
  )
}

export function Sidebar({ machines, ...props }: SelectProps & { machines: Machine[] }) {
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
        <MachineTree key={m.id} m={m} {...props} />
      ))}
    </nav>
  )
}
