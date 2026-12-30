import type { MachineState } from '@machinefish/protocol'
import { AgentLogo } from './AgentLogo'
import { duration } from './Machines'
import { usedOf } from './Usage'
import s from './UsageBar.module.css'
import { ownMachine } from './useMachinefish'

const tools = { claude: 'Claude', codex: 'Codex' }
const windows: Record<string, string> = { '5h': '5 hours', '7d': 'Week' }

/** How much of each plan's limits are used, along the bottom of the window: this computer's plans, or for one it
 * lacks, another machine's. */
export function UsageBar({ machines, onOpen }: { machines: MachineState[]; onOpen: () => void }) {
  const own = ownMachine(machines)
  const plans = (Object.keys(tools) as (keyof typeof tools)[]).flatMap(tool => {
    const read = (m: MachineState) => m.accounts?.[tool]?.method === 'subscription' && !!m.usage?.[tool].limits?.length
    const first = own?.accounts?.[tool]?.method === 'subscription' ? own : machines.find(read)
    // Machines signed in to one account share its limits: the newest reading of them counts. Codex doesn't name its
    // account, so another machine's stands in only while this one has none.
    const email = first?.accounts?.[tool]?.email
    const same = (m: MachineState) => (email ? m.accounts?.[tool]?.email === email : !!first && !read(first))
    const [m] = machines
      .filter(m => read(m) && (m === first || same(m)))
      .sort((a, b) => (b.usage?.[tool].limitsAt ?? 0) - (a.usage?.[tool].limitsAt ?? 0))
    return m ? [{ tool, on: m.id, limits: m.usage?.[tool].limits ?? [] }] : []
  })
  if (!plans.length) return null
  return (
    <footer className={s.bar}>
      {plans.map(({ tool, on, limits }) => (
        <button key={tool} type="button" onClick={onOpen} title={`${tools[tool]} plan, as ${on} last read it`}>
          <AgentLogo agent={tool} />
          {limits.map(l => {
            const used = usedOf(l)
            const left = l.resetsAt && (l.resetsAt - Date.now()) / 1000
            return (
              <span
                key={l.window}
                className={s.window}
                data-level={used >= 90 ? 'full' : used >= 75 ? 'high' : undefined}
                title={left && left > 0 ? `Resets in ${duration(left)}` : undefined}
              >
                {windows[l.window] ?? l.window}
                <svg className={s.meter} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
                  <rect width="100" height="1" />
                  <rect width={used} height="1" />
                </svg>
                <b>{used}%</b>
              </span>
            )
          })}
        </button>
      ))}
    </footer>
  )
}
