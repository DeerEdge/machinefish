import type { DirectoryEntry, MachineState } from '@machinefish/protocol'
import { useEffect, useRef, useState } from 'react'
import { type CatalogItem, catalog } from './catalog'
import { hub } from './hub'
import s from './Plugins.module.css'

type Result = { pending?: boolean; repo?: string; error?: string }

function describe(machine: string, r: Result) {
  if (r.pending) return `Installing on ${machine}…`
  if (r.error) return `${machine}: ${r.error}`
  return `Installed on ${machine}${r.repo ? ` in ${r.repo}` : ''}`
}

const MAX_RESULTS = 50
const plain = (text: string) => text.toLowerCase().replaceAll('-', ' ').trim()

type Row = CatalogItem & { source?: string }

/** Directory plugins matching `query`: exact name, then name, then description matches, each most installed first. */
function search(directory: DirectoryEntry[], query: string) {
  const q = plain(query)
  const rank = ({ id, description }: DirectoryEntry) => {
    const name = plain(id.split('@')[0])
    return name === q ? 0 : name.includes(q) ? 1 : plain(description).includes(q) ? 2 : 3
  }
  return directory
    .map(p => ({ ...p, rank: rank(p) }))
    .filter(p => p.rank < 3)
    .sort((a, b) => a.rank - b.rank || (b.installs ?? 0) - (a.installs ?? 0))
    .slice(0, MAX_RESULTS)
    .map(({ id, description, installs }): Row => {
      const [name, marketplace] = id.split('@')
      const source = installs ? `${marketplace} · ${installs.toLocaleString()} installs` : marketplace
      return { id, name, description, plugin: id, source }
    })
}

/** The curated plugins, or a search of every marketplace plugin; where each is installed, and installs on one
 * machine (optionally one repo) or all. */
export function Plugins({ machines }: { machines: MachineState[] }) {
  const online = machines.filter(m => m.online)
  const [target, setTarget] = useState('')
  const [repo, setRepo] = useState('')
  const [offline, setOffline] = useState(false)
  // plugin → machine → its latest install.
  const [results, setResults] = useState<Record<string, Record<string, Result>>>({})
  const [query, setQuery] = useState('')
  const [directory, setDirectory] = useState<DirectoryEntry[]>()
  const machineId = online.some(m => m.id === target) ? target : ''

  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t === 'plugins.directory') return setDirectory(msg.plugins)
      if (msg.t !== 'plugin.result') return
      const r = { repo: msg.repo, error: msg.error }
      setResults(all => ({ ...all, [msg.plugin]: { ...all[msg.plugin], [msg.machineId]: r } }))
    })
    hub.send({ t: 'plugins.directory' })
    return off
  }, [])
  const searching = query.trim() !== ''
  const rows: Row[] = searching ? search(directory ?? [], query) : catalog
  const table = useRef<HTMLDivElement>(null)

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
        <input
          type="search"
          className={s.search}
          value={query}
          onChange={e => {
            setQuery(e.target.value)
            table.current?.scrollTo({ top: 0 })
          }}
          placeholder="Search every plugin, skill and MCP server"
          aria-label="Search plugins"
        />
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
      <div className={s.table} ref={table}>
        <div className={s.head}>
          {['Plugin', 'Description', 'Installed on', 'Status', ''].map(h => (
            <span key={h}>{h}</span>
          ))}
        </div>
        {searching && !rows.length && (
          <p className={s.note}>{directory ? 'No plugins match.' : 'Loading the plugin directory…'}</p>
        )}
        {rows.map(item => (
          <div key={item.id} className={s.row}>
            <span className={s.stack}>
              <span className={s.line}>{item.name}</span>
              {item.source && <span className={`${s.line} ${s.muted}`}>{item.source}</span>}
            </span>
            <span className={s.stack}>
              <span className={s.description}>{item.description}</span>
              {item.needs && <span className={`${s.line} ${s.muted}`}>Needs {item.needs}</span>}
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
