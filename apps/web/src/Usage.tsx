import {
  CATALOG,
  costBasis,
  type Limit,
  type MachineState,
  PROVIDERS,
  type Provider,
  type Settings,
  type Spent,
  type TokenDay,
  type ToolUsage,
  unavailable,
} from '@machinefish/protocol'
import { Monitor } from 'lucide-react'
import { useContext } from 'react'
import { AgentLogo } from './AgentLogo'
import { hub, onPhone } from './hub'
import { AccountsList, duration, type Run } from './Machines'
import m from './Machines.module.css'
import { Menu } from './Menu'
import { modelOptions } from './ModelOptions'
import s from './Usage.module.css'
import { Now } from './useMachinefish'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

const DAYS = 14
const kinds = { input: 'Input', output: 'Output', cacheRead: 'Cache read', cacheWrite: 'Cache write' }
const kindKeys = Object.keys(kinds) as (keyof typeof kinds)[]
const tools = { claude: 'Claude Code', codex: 'Codex' }
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format
const total = (d: Pick<TokenDay, keyof typeof kinds>) => kindKeys.reduce((n, k) => n + d[k], 0)
const ago = (at: number, now: number) => `${duration(Math.max(0, (now - at) / 1000))} ago`

// The agent names days by its own local date; the last DAYS of them here, oldest first.
function lastDays(now: number) {
  const day = new Date(now)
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

/** How much of a window is used; a reading taken before it reset says nothing about the new one. */
const isReset = (l: Limit, now: number) => l.resetsAt !== undefined && l.resetsAt <= now
const usedOf = (l: Limit, now: number) => (isReset(l, now) ? 0 : Math.round(l.usedPercent))

function Limits({ tool, usage }: { tool: keyof typeof tools; usage: ToolUsage }) {
  const now = useContext(Now)
  if (!usage.limits?.length)
    return (
      <p className={m.meta}>
        {tool === 'claude'
          ? 'Plan limits: none yet. Claude Code tells them for a subscription, or once a chat runs on this machine.'
          : 'Plan limits: none yet. Codex records them once it runs on this machine.'}
      </p>
    )
  return (
    <>
      {usage.limits.map(l => {
        const reset = isReset(l, now)
        const used = usedOf(l, now)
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
                  ? `resets in ${duration((l.resetsAt - now) / 1000)}`
                  : 'reset time unknown'}
            </span>
          </div>
        )
      })}
      <p className={m.meta}>
        {usage.plan && `${usage.plan} plan · `}
        {usage.limitsAt && `reported ${ago(usage.limitsAt, now)}`}
      </p>
    </>
  )
}

/** Tokens per day, stacked by kind, with totals by kind and by model. */
function Tokens({ days }: { days: TokenDay[] }) {
  const now = useContext(Now)
  if (!days.length) return <p className={m.meta}>No sessions in the last {DAYS} days.</p>
  const dates = lastDays(now)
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

type Props = { machines: MachineState[]; settings: Settings; spent: Spent }

/** A monthly cap on each provider an API key pays for on some machine, beside what it paid this month. One with a cap
 * or a spend already stays listed, so it can be changed after the key goes. */
function Budgets({ machines, settings, spent }: Props) {
  const billed = (p: Provider) =>
    CATALOG.some(m => m.provider === p && machines.some(on => !unavailable(m, on) && costBasis(m, on) === 'api'))
  const providers = (Object.keys(PROVIDERS) as Provider[]).filter(
    p => 'key' in PROVIDERS[p] && (billed(p) || settings.budgets?.[p] !== undefined || spent[p]),
  )
  if (!providers.length) return null
  const set = (p: Provider, value: string) => {
    const cap = Number(value) > 0 ? Number(value) : undefined
    if (cap !== settings.budgets?.[p])
      hub.send({ t: 'settings', settings: { ...settings, budgets: { ...settings.budgets, [p]: cap } } })
  }
  return (
    <div className={s.budgets}>
      <span>Monthly budgets for API keys</span>
      {providers.map(p => {
        const cap = settings.budgets?.[p]
        const used = spent[p] ?? 0
        return (
          <label key={p} className={s.budget} data-over={cap !== undefined && used >= cap}>
            <b>{PROVIDERS[p].label}</b> ${used.toFixed(2)} of
            <span>
              {cap !== undefined && '$'}
              <input
                key={cap}
                type="number"
                min="0"
                step="any"
                placeholder="no cap"
                aria-label={`${PROVIDERS[p].label} monthly budget in USD`}
                defaultValue={cap}
                onBlur={e => set(p, e.target.value)}
                onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
              />
            </span>
            this month
          </label>
        )
      })}
      <small>
        At its cap, a provider&apos;s API-key models start nothing more; plans and local models cost $0 here.
      </small>
    </div>
  )
}

/** The model new chats start on and the API-key budgets, then per machine, the CLIs' accounts with their sign-in, then
 * plan limits and token use per tool as the machine's agent reads them from local files. */
export function Usage({ machines, settings, spent, onRun }: Props & { onRun: Run }) {
  if (!machines.length) return <p className={m.empty}>No machines connected.</p>
  return (
    <div className={m.grid}>
      {!onPhone && (
        <>
          <div className={s.default}>
            Default model for new chats
            <Menu
              label="Default model"
              value={settings.model ?? ''}
              options={modelOptions()}
              onChange={model => hub.send({ t: 'settings', settings: { ...settings, model: model || undefined } })}
            />
            <span className={m.meta}>
              New tasks start on it; on a machine that can&apos;t run it, the form says why.
            </span>
          </div>
          <Budgets machines={machines} settings={settings} spent={spent} />
        </>
      )}
      {machines.map(({ id, online, usage, accounts }) => (
        <section key={id} className={cx(m.card, !online && m.offline)}>
          <h3 className={m.name}>
            <Monitor /> {id}
          </h3>
          {!onPhone && <AccountsList m={{ id, online, accounts }} onRun={onRun} />}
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
