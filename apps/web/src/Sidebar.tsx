import { FolderGit2, Gauge, GitBranch, ListChecks, Monitor, Plus, Search, SquareTerminal, Workflow } from 'lucide-react'
import { AgentLogo } from './AgentLogo'
import { machines, type Machine, type Status } from './data'

function Spark({ values }: { values: number[] }) {
  const points = values.map((v, i) => `${i * 2},${16 - (v / 100) * 16}`).join(' ')
  return (
    <svg className="spark" viewBox="0 0 58 16" preserveAspectRatio="none">
      <polyline points={points} data-hot={Math.max(...values) > 80} />
    </svg>
  )
}

const Dot = ({ status }: { status: Status }) => <i className={`dot ${status}`} />

function MachineTree({ m, selected, onSelect }: { m: Machine; selected: string; onSelect: (id: string) => void }) {
  const count = m.projects.flatMap(p => p.worktrees.flatMap(w => w.sessions)).length
  return (
    <>
      <div className={`row machine${m.online ? '' : ' off'}`}>
        <Monitor /> {m.id} <small>{m.online ? count : 'offline'}</small>
        {m.online && <Spark values={m.cpu} />}
      </div>
      {m.projects.map(p => (
        <div key={p.name}>
          <div className="row project"><FolderGit2 /> {p.name}</div>
          {p.worktrees.map(w => (
            <div key={w.branch}>
              <div className="row worktree"><GitBranch /> {w.branch}</div>
              {w.sessions.map(s => (
                <div key={s.id} className={`row session${s.id === selected ? ' sel' : ''}`} onClick={() => onSelect(s.id)}>
                  <Dot status={s.status} />
                  {s.agent === 'command' ? <SquareTerminal /> : <AgentLogo agent={s.agent} />}
                  <span className="title">{s.title}</span>
                  <span className="meta">{s.model} {s.age}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </>
  )
}

export function Sidebar({ selected, onSelect }: { selected: string; onSelect: (id: string) => void }) {
  return (
    <nav>
      <div className="row"><Search /> Search <span className="meta">⌘K</span></div>
      <div className="row"><ListChecks /> Tasks</div>
      <div className="row"><Workflow /> Automations</div>
      <div className="row"><Gauge /> Usage</div>
      <div className="section">Machines <button className="ghost"><Plus /> Add</button></div>
      {machines.map(m => <MachineTree key={m.id} m={m} selected={selected} onSelect={onSelect} />)}
    </nav>
  )
}
