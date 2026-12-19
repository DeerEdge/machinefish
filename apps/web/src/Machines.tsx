import type { MachineState } from '@machinefish/protocol'
import { Monitor } from 'lucide-react'
import s from './Machines.module.css'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

const units = ['B', 'KB', 'MB', 'GB', 'TB']
function bytes(n: number) {
  const i = n < 1024 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(n) / 10))
  const v = n / 1024 ** i
  return `${v.toFixed(i && v < 10 ? 1 : 0)} ${units[i]}`
}

export function duration(sec: number) {
  const d = Math.floor(sec / 86400)
  const h = Math.floor(sec / 3600) % 24
  const m = Math.floor(sec / 60) % 60
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

// Thresholds for coloring a core by load, low to high.
const levels = [10, 40, 75]

/** Area chart of named series on a shared 0..max scale; colors come from series order in CSS. */
function Chart({ series, max, small }: { series: Record<string, number[]>; max: number; small?: boolean }) {
  const line = (values: number[]) =>
    values.map((v, i) => `${(i / Math.max(values.length - 1, 1)) * 100},${100 - (Math.min(v, max) / max) * 100}`)
  return (
    <svg
      className={cx(s.chart, !!small && s.small)}
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {Object.entries(series)
        .filter(([, values]) => values.length > 1)
        .map(([name, values]) => (
          <g key={name}>
            <path d={`M0,100 L${line(values).join(' L')} L100,100Z`} />
            <polyline points={line(values).join(' ')} />
          </g>
        ))}
    </svg>
  )
}

function Legend({ items }: { items: [string, string][] }) {
  return (
    <div className={s.legend}>
      {items.map(([label, value]) => (
        <span key={label}>
          <i />
          {label} <b>{value}</b>
        </span>
      ))}
    </div>
  )
}

function MachineCard({ m }: { m: MachineState }) {
  const st = m.stats
  const net = Math.max(1, ...m.netRx, ...m.netTx)
  return (
    <section className={cx(s.card, !m.online && s.offline)}>
      <h3 className={s.name}>
        <Monitor /> {m.id} <i className={cx(s.dot, m.online && s.online)} />
      </h3>
      <p className={s.meta}>
        {m.os} {m.osVersion} · {m.arch} · {m.online ? (st ? `up ${duration(st.uptime)}` : 'connecting') : 'offline'}
      </p>

      <h4 className={s.label}>Compute & memory</h4>
      <Chart series={{ mem: m.mem.map(v => (v / m.memTotal) * 100), cpu: m.cpu }} max={100} />
      <Legend
        items={[
          ['Memory', `${bytes(m.mem.at(-1) ?? 0)} / ${bytes(m.memTotal)}`],
          ['CPU', `${Math.round(m.cpu.at(-1) ?? 0)}%`],
        ]}
      />

      <h4 className={s.label}>Network</h4>
      <Chart series={{ rx: m.netRx, tx: m.netTx }} max={net} small />
      <Legend
        items={[
          ['↓', `${bytes(m.netRx.at(-1) ?? 0)}/s`],
          ['↑', `${bytes(m.netTx.at(-1) ?? 0)}/s`],
        ]}
      />

      {st ? (
        <>
          <h4 className={s.label}>Per core ({st.cores.length})</h4>
          <div className={s.cores}>
            {[...st.cores.entries()].map(([core, v]) => (
              <i
                key={core}
                className={s[`l${levels.filter(t => v >= t).length}`]}
                title={`Core ${core}: ${Math.round(v)}%`}
              />
            ))}
          </div>

          <h4 className={s.label}>Top processes</h4>
          <table className={s.procs}>
            <thead>
              <tr>
                <th>Process</th>
                <th>PID</th>
                <th>CPU</th>
                <th>Mem</th>
                <th>Threads</th>
              </tr>
            </thead>
            <tbody>
              {st.procs.map(p => (
                <tr key={p.pid}>
                  <td title={p.name}>{p.name}</td>
                  <td>{p.pid}</td>
                  <td>{p.cpu.toFixed(1)}%</td>
                  <td>{bytes(p.mem)}</td>
                  <td>{p.threads}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className={s.facts}>
            <div>
              <dt>CPU</dt>
              <dd>
                {m.cpuModel} · {m.cores} cores
              </dd>
            </div>
            <div>
              <dt>Load avg</dt>
              <dd className={s.num}>{st.load.map(l => l.toFixed(2)).join(' ')}</dd>
            </div>
          </dl>
        </>
      ) : (
        <p className={s.meta}>Waiting for the first sample.</p>
      )}
    </section>
  )
}

export function Machines({ machines }: { machines: MachineState[] }) {
  if (!machines.length) return <p className={s.empty}>No machines connected.</p>
  return (
    <div className={s.grid}>
      {machines.map(m => (
        <MachineCard key={m.id} m={m} />
      ))}
    </div>
  )
}
