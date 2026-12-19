import type { TaskState } from '@machinefish/protocol'
import { useEffect, useState } from 'react'
import s from './Agents.module.css'
import { contentOf, now } from './activity'
import { Dot } from './Sidebar'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

function elapsed(ms: number) {
  const sec = Math.round(ms / 1000)
  const [h, m] = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60]
  return h ? `${h}h ${m}m` : m ? `${m}m ${sec % 60}s` : `${sec}s`
}

/** Tool calls, time since the first event (until the last, once finished) and cost so far. */
function stats(t: TaskState) {
  const stamps = t.events.flatMap(e => (typeof e.timestamp === 'string' ? [Date.parse(e.timestamp)] : []))
  const end = t.status === 'running' ? Date.now() : stamps.at(-1)
  const cost = t.events.reduce((n, e) => n + (typeof e.total_cost_usd === 'number' ? e.total_cost_usd : 0), 0)
  return {
    tools: t.events.reduce((n, e) => n + contentOf(e).filter(c => c.type === 'tool_use').length, 0),
    time: stamps.length && end ? elapsed(end - stamps[0]) : '',
    cost: cost ? `$${cost.toFixed(2)}` : '',
  }
}

type Props = { task: TaskState; all: TaskState[]; child?: boolean; onOpen: (id: string) => void }

function AgentRow({ task: t, all, child, onOpen }: Props) {
  const children = all.filter(c => c.parentId === t.id)
  const { tools, time, cost } = stats(t)
  return (
    <>
      <button type="button" className={s.row} onClick={() => onOpen(t.id)}>
        <span className={cx(s.role, !!child && s.child)}>
          <Dot status={t.status} />
          {t.role}
        </span>
        <span className={s.prompt}>{t.prompt.split('\n')[0]}</span>
        <span className={s.now}>{t.status === 'running' && now(t, all)}</span>
        <span>{t.machineId}</span>
        <span>{t.repo.split('/').pop()}</span>
        <span className={s.num}>{tools}</span>
        <span className={s.num}>{time}</span>
        <span className={s.num}>{cost}</span>
      </button>
      {children.map(c => (
        <AgentRow key={c.id} task={c} all={all} child onOpen={onOpen} />
      ))}
    </>
  )
}

/** Every agent on every machine, orchestrators with the agents they started beneath them. */
export function Agents({ tasks, onOpen }: { tasks: TaskState[]; onOpen: (id: string) => void }) {
  // Tick so running agents' elapsed time moves while they wait quietly.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  const roots = tasks.filter(t => !tasks.some(p => p.id === t.parentId))
  return (
    <div className={s.table}>
      <div className={s.head}>
        {['Agent', 'Prompt', 'Now', 'Machine', 'Repo', 'Tools', 'Time', 'Cost'].map(h => (
          <span key={h}>{h}</span>
        ))}
      </div>
      {roots.map(t => (
        <AgentRow key={t.id} task={t} all={tasks} onOpen={onOpen} />
      ))}
    </div>
  )
}
