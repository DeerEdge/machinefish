import type { MachineState } from '@machinefish/protocol'
import { useEffect, useState } from 'react'
import { catalog } from './catalog'
import { hub } from './hub'
import s from './Plugins.module.css'

type Result = { pending?: boolean; repo?: string; error?: string }

function describe(machine: string, r: Result) {
  if (r.pending) return `Installing on ${machine}…`
  if (r.error) return `${machine}: ${r.error}`
  return `Installed on ${machine}${r.repo ? ` in ${r.repo}` : ''}`
}

/** The curated plugins, where each is installed, and installs on one machine (optionally one repo) or all. */
export function Plugins({ machines }: { machines: MachineState[] }) {
  const online = machines.filter(m => m.online)
  const [target, setTarget] = useState('')
  const [repo, setRepo] = useState('')
  const [offline, setOffline] = useState(false)
  // plugin → machine → its latest install.
  const [results, setResults] = useState<Record<string, Record<string, Result>>>({})
  const machineId = online.some(m => m.id === target) ? target : ''

  useEffect(
    () =>
      hub.on(msg => {
        if (msg.t !== 'plugin.result') return
        const r = { repo: msg.repo, error: msg.error }
        setResults(all => ({ ...all, [msg.plugin]: { ...all[msg.plugin], [msg.machineId]: r } }))
      }),
    [],
  )

  function install(plugin: string) {
    const path = machineId ? repo.trim() : ''
    const sent = hub.send({ t: 'plugin.install', plugin, machineId: machineId || undefined, repo: path || undefined })
    setOffline(!sent)
    if (!sent) return
    const targets = machineId ? [machineId] : online.map(m => m.id)
    setResults(all => ({ ...all, [plugin]: Object.fromEntries(targets.map(id => [id, { pending: true }])) }))
  }

  return (
    <div className={s.view}>
      <div className={s.target}>
        <label>
          Install on
          <select value={machineId} onChange={e => setTarget(e.target.value)}>
            <option value="">All machines</option>
            {online.map(m => (
              <option key={m.id}>{m.id}</option>
            ))}
          </select>
        </label>
        {machineId && (
          <label>
            Repository
            <input value={repo} onChange={e => setRepo(e.target.value)} placeholder="All projects" />
          </label>
        )}
        {offline && <span className={s.error}>Not connected</span>}
      </div>
      <div className={s.table}>
        <div className={s.head}>
          {['Plugin', 'Description', 'Installed on', 'Status', ''].map(h => (
            <span key={h}>{h}</span>
          ))}
        </div>
        {catalog.map(item => (
          <div key={item.id} className={s.row}>
            <span>{item.name}</span>
            <span className={s.stack}>
              {item.description}
              {item.needs && <span className={s.muted}>Needs {item.needs}</span>}
            </span>
            <span className={s.badges}>
              {machines
                .filter(m => m.plugins?.includes(item.plugin))
                .map(m => (
                  <span key={m.id} className={s.badge}>
                    {m.id}
                  </span>
                ))}
            </span>
            <span className={s.stack}>
              {Object.entries(results[item.plugin] ?? {}).map(([id, r]) => (
                <span key={id} className={r.pending ? s.muted : r.error ? s.error : s.ok}>
                  {describe(id, r)}
                </span>
              ))}
            </span>
            <button
              type="button"
              aria-label={`Install ${item.name}`}
              disabled={!online.length}
              onClick={() => install(item.plugin)}
            >
              Install
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
