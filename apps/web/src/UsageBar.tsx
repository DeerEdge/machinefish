import type { Handshake, Limit, MachineState, Spent, TaskState } from '@machinefish/protocol'
import { memo, useContext } from 'react'
import { AgentLogo } from './AgentLogo'
import { onPhone } from './hub'
import { bytes, duration } from './Machines'
import { Sea } from './Sea'
import s from './UsageBar.module.css'
import { Now, ownMachine } from './useMachinefish'
import { Customize, useWidgets, type View, type WidgetId, widget } from './Widgets'

type Tool = 'claude' | 'codex'
const tools = { claude: 'Claude', codex: 'Codex' }
const windows: Record<string, string> = { '5h': '5 hours', '7d': 'Week' }

/** A plan's limits: this computer's plan, or for one it lacks, another machine's. */
function planOf(machines: MachineState[], tool: Tool) {
  const own = ownMachine(machines)
  const read = (m: MachineState) => m.accounts?.[tool]?.method === 'subscription' && !!m.usage?.[tool].limits?.length
  const first = own?.accounts?.[tool]?.method === 'subscription' ? own : machines.find(read)
  // Machines signed in to one account share its limits: the newest reading of them counts. Codex doesn't name its
  // account, so another machine's stands in only while this one has none.
  const email = first?.accounts?.[tool]?.email
  const same = (m: MachineState) => (email ? m.accounts?.[tool]?.email === email : !!first && !read(first))
  const [m] = machines
    .filter(m => read(m) && (m === first || same(m)))
    .sort((a, b) => (b.usage?.[tool].limitsAt ?? 0) - (a.usage?.[tool].limitsAt ?? 0))
  return { on: m?.id, limits: m?.usage?.[tool].limits ?? [] }
}

/** One label and value of a widget; `used`: percent, shown as a meter too. */
type ReadingProps = { label: string; value: string; used?: number; title?: string; rate?: boolean }
const Reading = memo(({ label, value, used, title, rate }: ReadingProps) => (
  <span
    className={s.window}
    data-level={used === undefined || used < 75 ? undefined : used >= 90 ? 'full' : 'high'}
    data-rate={rate}
    title={title}
  >
    {label}
    {used !== undefined && (
      <svg className={s.meter} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
        <rect width="100" height="1" />
        <rect width={used} height="1" />
      </svg>
    )}
    <b>{value}</b>
  </span>
))

type Props = {
  machines: MachineState[]
  /** Those of the hubs this computer joined. */
  shared: MachineState[]
  tasks: TaskState[]
  requests: Handshake[]
  spent: Spent
  onOpen: (view: View) => void
}

/** The widgets the user picked, along the bottom of the window, over a small sea. */
export function UsageBar({ machines, shared, tasks, requests, spent, onOpen }: Props) {
  const [{ shown, sea }, change] = useWidgets()
  const now = useContext(Now)
  const all = [...machines, ...shared]
  const own = ownMachine(machines)
  const plans = { claude: planOf(all, 'claude'), codex: planOf(all, 'codex') }
  const running = tasks.filter(t => t.status === 'running').length

  const limit = (l: Limit): ReadingProps => {
    const left = l.resetsAt && (l.resetsAt - now) / 1000
    // A reading taken before its window reset says nothing about the new one.
    const used = left !== undefined && left <= 0 ? 0 : Math.round(l.usedPercent)
    return {
      label: windows[l.window] ?? l.window,
      value: `${used}%`,
      used,
      title: left && left > 0 ? `Resets in ${duration(left)}` : undefined,
    }
  }
  const percent = (label: string, used: number, title?: string) => [{ label, value: `${used}%`, used, title }]
  /** What a widget shows, or nothing while its data isn't there. */
  const read = (id: WidgetId): ReadingProps[] => {
    const { label, tool } = widget(id)
    const one = (value: string | number) => [{ label, value: String(value) }]
    if (tool) {
      const { limits } = plans[tool]
      if (id.endsWith('5h')) return limits.filter(l => l.window === '5h').map(limit)
      // A plan's other windows (one model's week, say) come with its week.
      if (id.endsWith('7d')) return limits.filter(l => l.window !== '5h').map(limit)
      const resets = limits.flatMap(l => (l.resetsAt && l.resetsAt > now ? l.resetsAt : []))
      return resets.length ? one(duration((Math.min(...resets) - now) / 1000)) : []
    }
    if (id === 'agents') return one(running)
    if (id === 'requests') return one(requests.length)
    if (id === 'queued') return one(tasks.reduce((n, t) => n + (t.queue?.length ?? 0), 0))
    if (id === 'finished') {
      const midnight = new Date(now).setHours(0, 0, 0, 0)
      return one(tasks.filter(t => t.status === 'done' && (t.last ?? 0) >= midnight).length)
    }
    // One that several hubs have counts once.
    if (id === 'machines') return one(new Set(all.filter(m => m.online).map(m => m.uid ?? m.id)).size)
    if (id === 'spent')
      return one(
        `$${Object.values(spent)
          .reduce((n, usd) => n + usd, 0)
          .toFixed(2)}`,
      )
    if (id === 'cost') return one(`$${tasks.reduce((n, t) => n + (t.spend?.cost ?? 0), 0).toFixed(2)}`)
    if (id === 'clock') return one(new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
    const [cpu, mem, rx, tx] = [own?.cpu.at(-1), own?.mem.at(-1), own?.netRx.at(-1), own?.netTx.at(-1)]
    if (id === 'cpu') return cpu === undefined ? [] : percent(label, Math.round(cpu))
    if (id === 'memory')
      return own && mem !== undefined
        ? percent(label, Math.round((mem / own.memTotal) * 100), `${bytes(mem)} of ${bytes(own.memTotal)}`)
        : []
    return rx === undefined || tx === undefined
      ? []
      : [
          { label: '↓', value: `${bytes(rx)}/s`, rate: true },
          { label: '↑', value: `${bytes(tx)}/s`, rate: true },
        ]
  }

  // Neighbors about one plan share its logo.
  const groups: { id: WidgetId; readings: ReadingProps[] }[] = []
  const missing: WidgetId[] = []
  for (const id of shown) {
    const readings = read(id)
    const { tool } = widget(id)
    const last = groups.at(-1)
    if (!readings.length) missing.push(id)
    else if (tool && last && widget(last.id).tool === tool) last.readings.push(...readings)
    else groups.push({ id, readings })
  }
  return (
    <footer className={s.bar} data-sea={sea}>
      {sea !== 'off' && <Sea running={running} water={sea === 'sea'} />}
      <div className={s.widgets}>
        {groups.map(({ id, readings }) => {
          const { name, tool, icon: Icon, view } = widget(id)
          const title = tool ? `${tools[tool]} plan, as ${plans[tool].on} last read it` : name
          const content = (
            <>
              {tool ? <AgentLogo agent={tool} /> : Icon && <Icon />}
              {readings.map(r => (
                <Reading key={r.label} {...r} />
              ))}
            </>
          )
          // A phone has no Machines view.
          return view && !(onPhone && view === 'Machines') ? (
            <button key={id} type="button" className={s.widget} onClick={() => onOpen(view)} title={title}>
              {content}
            </button>
          ) : (
            <span key={id} className={s.widget} title={title}>
              {content}
            </span>
          )
        })}
      </div>
      <Customize shown={shown} sea={sea} missing={missing.join()} onChange={change} />
    </footer>
  )
}
