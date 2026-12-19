import type { DirectoryEntry, MachineState } from '@machinefish/protocol'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { type CatalogItem, catalog } from './catalog'
import { hub } from './hub'
import s from './Plugins.module.css'
import { indexDirectory, search } from './pluginSearch'

type Result = { pending?: boolean; repo?: string; error?: string }

function describe(machine: string, r: Result) {
  if (r.pending) return `Installing on ${machine}…`
  if (r.error) return `${machine}: ${r.error}`
  return `Installed on ${machine}${r.repo ? ` in ${r.repo}` : ''}`
}

const MAX_RESULTS = 50

type Row = CatalogItem & { source?: string }

const toRow = ({ id, description, installs }: DirectoryEntry): Row => {
  const [name, marketplace] = id.split('@')
  const source = installs ? `${marketplace} · ${installs.toLocaleString()} installs` : marketplace
  return { id, name, description, plugin: id, source }
}

/** The Model Context Protocol mark, from Simple Icons (CC0). */
function McpLogo() {
  return (
    <svg viewBox="0 0 24 24" className={s.kind} role="img" aria-label="MCP server">
      <title>MCP server</title>
      <path d="M13.85 0a4.16 4.16 0 0 0-2.95 1.217L1.456 10.66a.835.835 0 0 0 0 1.18.835.835 0 0 0 1.18 0l9.442-9.442a2.49 2.49 0 0 1 3.541 0 2.49 2.49 0 0 1 0 3.541L8.59 12.97l-.1.1a.835.835 0 0 0 0 1.18.835.835 0 0 0 1.18 0l.1-.098 7.03-7.034a2.49 2.49 0 0 1 3.542 0l.049.05a2.49 2.49 0 0 1 0 3.54l-8.54 8.54a1.96 1.96 0 0 0 0 2.755l1.753 1.753a.835.835 0 0 0 1.18 0 .835.835 0 0 0 0-1.18l-1.753-1.753a.266.266 0 0 1 0-.394l8.54-8.54a4.185 4.185 0 0 0 0-5.9l-.05-.05a4.16 4.16 0 0 0-2.95-1.218c-.2 0-.401.02-.6.048a4.17 4.17 0 0 0-1.17-3.552A4.16 4.16 0 0 0 13.85 0m0 3.333a.84.84 0 0 0-.59.245L6.275 10.56a4.186 4.186 0 0 0 0 5.902 4.186 4.186 0 0 0 5.902 0L19.16 9.48a.835.835 0 0 0 0-1.18.835.835 0 0 0-1.18 0l-6.985 6.984a2.49 2.49 0 0 1-3.54 0 2.49 2.49 0 0 1 0-3.54l6.983-6.985a.835.835 0 0 0 0-1.18.84.84 0 0 0-.59-.245" />
    </svg>
  )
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
  const index = useMemo(() => indexDirectory(directory ?? []), [directory])
  const byId = useMemo(() => new Map(directory?.map(e => [e.id, e])), [directory])
  // Typing stays responsive while the results catch up.
  const deferred = useDeferredValue(query)
  const searching = deferred.trim() !== ''
  const rows: Row[] = useMemo(
    () => (searching ? search(index, deferred, MAX_RESULTS).map(toRow) : catalog),
    [index, deferred, searching],
  )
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
              <span className={s.name}>
                <span className={s.line}>{item.name}</span>
                {byId.get(item.plugin)?.mcp && <McpLogo />}
                {byId.get(item.plugin)?.skills && <span className={`${s.badge} ${s.muted}`}>skills</span>}
              </span>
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
