import type { MachineState, Settings, TokenDay, ToolUsage } from '@machinefish/protocol'
import { Monitor } from 'lucide-react'
import { AgentLogo } from './AgentLogo'
import { hub } from './hub'
import { AccountsList, duration, type Run } from './Machines'
import m from './Machines.module.css'
import { Menu } from './Menu'
import { modelOptions } from './ModelOptions'
import s from './Usage.module.css'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

const DAYS = 14
const kinds = { input: 'Input', output: 'Output', cacheRead: 'Cache read', cacheWrite: 'Cache write' }
const kindKeys = Object.keys(kinds) as (keyof typeof kinds)[]
const tools = { claude: 'Claude Code', codex: 'Codex' }
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format
const total = (d: Pick<TokenDay, keyof typeof kinds>) => kindKeys.reduce((n, k) => n + d[k], 0)
const ago = (at: number) => `${duration(Math.max(0, (Date.now() - at) / 1000))} ago`

// The agent names days by its own local date; the last DAYS of them here, oldest first.
function lastDays() {
  const day = new Date()
  day.setDate(day.getDate() - DAYS)
  return Array.from({ length: DAYS }, () => {
    day.setDate(day.getDate() + 1)
    return day.toLocaleDateString('sv')
  })
}

function sum(days: TokenDay[]) {
  const out = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const d of days) for (const k of kindKeys) out[k] += d[k]
  return out
}

function Limits({ tool, usage }: { tool: keyof typeof tools; usage: ToolUsage }) {
  if (!usage.limits?.length)
    return (
      <p className={m.meta}>
        {tool === 'claude'
          ? 'Plan limits: Claude Code keeps none on disk and reports them only while it runs, so they show here after a machinefish chat runs on this machine.'
          : 'Plan limits: none yet. Codex records them once it runs on this machine.'}
      </p>
    )
  return (
    <>
      {usage.limits.map(l => {
        // A reading taken before its window reset says nothing about the new window.
        const reset = l.resetsAt !== undefined && l.resetsAt <= Date.now()
        const used = reset ? 0 : Math.round(l.usedPercent)
        return (
          <div key={l.window} className={s.limit}>
            <span className={s.window}>{l.window}</span>
            <svg className={s.bar} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
              <rect width="100" height="1" />
              <rect className={cx(used >= 75 && s.high, used >= 90 && s.full)} width={used} height="1" />
            </svg>
            <span className={m.num}>{used}%</span>
            <span className={s.reset}>
              {100 - used}% left ·{' '}
              {reset
                ? 'window reset since this reading'
                : l.resetsAt
                  ? `resets in ${duration((l.resetsAt - Date.now()) / 1000)}`
                  : 'reset time unknown'}
            </span>
          </div>
        )
      })}
      <p className={m.meta}>
        {usage.plan && `${usage.plan} plan · `}
        {usage.limitsAt && `reported ${ago(usage.limitsAt)}`}
      </p>
    </>
  )
}

/** Tokens per day, stacked by kind, with totals by kind and by model. */
function Tokens({ days }: { days: TokenDay[] }) {
  if (!days.length) return <p className={m.meta}>No sessions in the last {DAYS} days.</p>
  const dates = lastDays()
  const perDay = dates.map(day => sum(days.filter(d => d.day === day)))
  const max = Math.max(1, ...perDay.map(total))
  const models = [...Map.groupBy(days, d => d.model)]
    .map(([model, list]) => [model, total(sum(list))] as const)
    .sort((a, b) => b[1] - a[1])
  const all = sum(days)
  return (
    <>
      <svg className={s.chart} viewBox={`0 0 ${DAYS * 10} 100`} preserveAspectRatio="none" aria-hidden="true">
        {perDay.map((t, i) => {
          let y = 100
          return (
            <g key={dates[i]}>
              <title>{`${dates[i]}: ${compact(total(t))} tokens`}</title>
              {kindKeys.map(k => {
                const h = (t[k] / max) * 100
                y -= h
                return <rect key={k} className={s[k]} x={i * 10 + 1} y={y} width={8} height={h} />
              })}
            </g>
          )
        })}
      </svg>
      <div className={s.axis}>
        <span>{dates[0]}</span>
        <span>today</span>
      </div>
      <div className={s.legend}>
        {kindKeys.map(k => (
          <span key={k}>
            <i className={s[k]} />
            {kinds[k]} <b>{compact(all[k])}</b>
          </span>
        ))}
      </div>
      <dl className={s.models}>
        {models.map(([model, n]) => (
          <div key={model}>
            <dt>{model}</dt>
            <dd className={m.num}>{compact(n)}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

/** The model new chats start on, then per machine, the CLIs' accounts with their sign-in, then plan limits and token
 * use per tool as the machine's agent reads them from local files. */
export function Usage({ machines, settings, onRun }: { machines: MachineState[]; settings: Settings; onRun: Run }) {
  if (!machines.length) return <p className={m.empty}>No machines connected.</p>
  return (
    <div className={m.grid}>
      <div className={s.default}>
        Default model for new chats
        <Menu
          label="Default model"
          value={settings.model ?? ''}
          options={modelOptions()}
          onChange={model => hub.send({ t: 'settings', settings: { ...settings, model: model || undefined } })}
        />
        <span className={m.meta}>New tasks start on it; on a machine that can&apos;t run it, the form says why.</span>
      </div>
      {machines.map(({ id, online, usage, accounts }) => (
        <section key={id} className={cx(m.card, !online && m.offline)}>
          <h3 className={m.name}>
            <Monitor /> {id}
          </h3>
          <AccountsList m={{ id, online, accounts }} onRun={onRun} />
          {usage ? (
            (Object.keys(tools) as (keyof typeof tools)[]).map(tool => (
              <div key={tool}>
                <h4 className={s.tool}>
                  <AgentLogo agent={tool} /> {tools[tool]}
                </h4>
                <Limits tool={tool} usage={usage[tool]} />
                <h4 className={m.label}>Tokens, last {DAYS} days</h4>
                <Tokens days={usage[tool].days} />
              </div>
            ))
          ) : (
            <p className={m.meta}>Waiting for this machine&apos;s first report.</p>
          )}
        </section>
      ))}
    </div>
  )
}
