import type { TaskState } from '@machinefish/protocol'
import { ChevronRight } from 'lucide-react'
import { useContext, useEffect, useMemo, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import { now as doingNow, titleOf } from './activity'
import s from './Doing.module.css'
import { duration } from './Machines'
import { KINDS, type Kind, modelDoes, progressOf } from './progress'
import { Workspace } from './Subagent'

const LATEST = 6
const time = (ms: number) => {
  const sec = Math.max(0, Math.round(ms / 1000))
  return sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : duration(sec)
}

/** What a running chat is doing and for how long, which opens to where its time has gone: to the model, commands,
 * agents. */
export function Doing({ task }: { task: TaskState }) {
  const { tasks, open } = useContext(Workspace)
  const { events } = task
  const { list, whole, running } = useMemo(() => progressOf(events), [events])
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const current = list.at(-1)
  const what = task.cloud
    ? 'Running in the cloud'
    : !current || current.kind === 'model'
      ? modelDoes(events, task.cli)
      : current.what + (running > 1 ? `, and ${running - 1} more` : '')
  const spent = (x: { from: number; to?: number }) => Math.max(0, (x.to ?? now) - x.from)
  const sums = (Object.keys(KINDS) as Kind[])
    .map(kind => ({ kind, ms: list.filter(x => x.kind === kind).reduce((sum, x) => sum + spent(x), 0) }))
    .filter(x => x.ms)
  const total = sums.reduce((sum, x) => sum + x.ms, 0)
  const agents = tasks.filter(t => t.parentId && t.parentId === task.id && t.status === 'running')
  const done = list.filter(x => x.to && x.kind !== 'model').slice(-LATEST)
  let at = 0
  return (
    <details className={s.doing}>
      <summary title="What it's doing, and where its time has gone">
        <i className={s.dot} />
        <span className={s.what} aria-live="polite">
          {what}
        </span>
        {current && <span className={s.time}>{time(spent(current))}</span>}
        <ChevronRight />
      </summary>
      <div className={s.body}>
        <p>
          {whole ? 'This run so far' : 'Lately'}: {time(total)}
        </p>
        <svg className={s.bar} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
          {sums.map(({ kind, ms }) => {
            const width = (ms / total) * 100
            at += width
            return <rect key={kind} className={s[kind]} x={at - width} width={width} height={1} />
          })}
        </svg>
        <dl>
          {sums.map(({ kind, ms }) => (
            <div key={kind}>
              <dt>
                <i className={`${s.swatch} ${s[kind]}`} /> {KINDS[kind]}
              </dt>
              <dd>
                {time(ms)} <span>{Math.round((ms / total) * 100)}%</span>
              </dd>
            </div>
          ))}
        </dl>
        {agents.length > 0 && (
          <>
            <p>Its agents now</p>
            {agents.map(a => (
              <button type="button" key={a.id} title="Open its chat" onClick={() => open(a.id)}>
                <AgentLogo agent={a.cli ?? 'claude'} />
                <b>{titleOf(a)}</b>
                <span className={s.what}>{doingNow(a, tasks)}</span>
              </button>
            ))}
          </>
        )}
        {done.length > 0 && (
          <>
            <p>Latest steps</p>
            <ol>
              {done.toReversed().map(x => (
                <li key={x.from}>
                  <i className={`${s.swatch} ${s[x.kind]}`} />
                  <span className={s.what}>{x.what}</span>
                  <span className={s.time}>{time(spent(x))}</span>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </details>
  )
}
