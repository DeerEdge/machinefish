import { type DirectoryEntry, type MachineState, MCP_NAME, type McpServer } from '@machinefish/protocol'
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { AgentLogo } from './AgentLogo'
import { type CatalogItem, catalog } from './catalog'
import { hub } from './hub'
import type { Run } from './Machines'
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

const STATUS: Record<McpServer['status'], [string, string]> = {
  connected: ['Connected', s.ok],
  'signed-in': ['Signed in', s.ok],
  'needs-auth': ['Needs sign-in', s.warning],
  failed: ['Failed to connect', s.error],
  unchecked: ['Not checked', s.muted],
}

type Connection = McpServer & { machine: MachineState }
const host = (server: McpServer) => (server.url ? URL.parse(server.url)?.host : undefined)

/** A plugin's MCP servers on each machine: its own (`plugin:<name>:…`) and others named after it (`supabase-prod`)
 * or at its own's host, so connections to more projects or databases stack under it. */
function connections(plugin: string, machines: MachineState[]): Connection[] {
  const name = plugin.split('@')[0]
  return machines.flatMap(machine => {
    const servers = machine.mcp ?? []
    const own = servers.filter(m => m.name.startsWith(`plugin:${name}:`))
    const hosts = new Set(own.map(host).filter(Boolean))
    return servers
      .filter(m => own.includes(m) || m.name === name || m.name.startsWith(`${name}-`) || hosts.has(host(m)))
      .map(m => ({ ...m, machine }))
  })
}

/** Adds another of a plugin's HTTP servers, under its own name, starting from one the machine has; Supabase's takes a
 * project and whether it's read-only. */
function AddConnection({ name, linked, onDone }: { name: string; linked: Connection[]; onDone: () => void }) {
  const bases = linked.filter(c => c.url && c.machine.online)
  const [machineId, setMachineId] = useState(bases[0].machine.id)
  const base = (bases.find(c => c.machine.id === machineId) ?? bases[0]).url ?? ''
  const supabase = URL.parse(base)?.host === 'mcp.supabase.com'
  const [server, setServer] = useState('')
  const [url, setUrl] = useState(base)
  const [project, setProject] = useState('')
  const [readOnly, setReadOnly] = useState(true)

  function add() {
    const target = new URL(supabase ? base : url)
    if (supabase) {
      target.searchParams.set('project_ref', project.trim())
      if (readOnly) target.searchParams.set('read_only', 'true')
      else target.searchParams.delete('read_only')
    }
    hub.send({ t: 'mcp.add', machineId, name: server, url: target.href })
    onDone()
  }

  return (
    <form
      className={s.add}
      onSubmit={e => {
        e.preventDefault()
        add()
      }}
    >
      <label>
        On
        <select value={machineId} onChange={e => setMachineId(e.target.value)}>
          {[...new Set(bases.map(c => c.machine.id))].map(id => (
            <option key={id}>{id}</option>
          ))}
        </select>
      </label>
      <label>
        Name
        <input
          value={server}
          onChange={e => setServer(e.target.value)}
          placeholder={`${name}-staging`}
          pattern="\w[\w.\-]*"
          title="Letters, digits, dots, hyphens and underscores"
          required
        />
      </label>
      {supabase ? (
        <>
          <label>
            Project ref
            <input value={project} onChange={e => setProject(e.target.value)} required />
          </label>
          <label>
            <input type="checkbox" checked={readOnly} onChange={e => setReadOnly(e.target.checked)} />
            Read-only
          </label>
        </>
      ) : (
        <label className={s.url}>
          URL
          <input type="url" value={url} onChange={e => setUrl(e.target.value)} required />
        </label>
      )}
      <button type="submit">Add</button>
      <button type="button" onClick={onDone}>
        Cancel
      </button>
    </form>
  )
}

/** The curated plugins, or a search of every marketplace plugin; where each is installed, and installs on one
 * machine (optionally one repo) or all. */
export function Plugins({ machines, onRun }: { machines: MachineState[]; onRun: Run }) {
  const online = machines.filter(m => m.online)
  const [target, setTarget] = useState('')
  const [repo, setRepo] = useState('')
  const [offline, setOffline] = useState(false)
  // plugin → machine → its latest install.
  const [results, setResults] = useState<Record<string, Record<string, Result>>>({})
  const [query, setQuery] = useState('')
  const [directory, setDirectory] = useState<DirectoryEntry[]>()
  const [adding, setAdding] = useState('')
  const machineId = online.some(m => m.id === target) ? target : ''
  const shown = machineId ? machines.filter(m => m.id === machineId) : machines

  useEffect(() => {
    const off = hub.on(msg => {
      if (msg.t === 'plugins.directory') return setDirectory(msg.plugins)
      if (msg.t !== 'plugin.result') return
      const r = { repo: msg.repo, error: msg.error }
      setResults(all => ({ ...all, [msg.plugin]: { ...all[msg.plugin], [msg.machineId]: r } }))
    })
    hub.send({ t: 'plugins.directory' })
    // Signed in or out elsewhere, or a token expired, since the machines last looked.
    hub.send({ t: 'mcp.list' })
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
        {rows.map(item => {
          const name = item.plugin.split('@')[0]
          const linked = connections(item.plugin, shown)
          return (
            <Fragment key={item.id}>
              <div className={s.row}>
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
              {linked.map(c => {
                const [label, tone] = STATUS[c.status]
                return (
                  <div key={`${c.machine.id} ${c.cli} ${c.name}`} className={`${s.row} ${s.connection}`}>
                    <span className={s.name}>
                      <AgentLogo agent={c.cli} />
                      <span className={s.line}>{c.name}</span>
                    </span>
                    <span className={`${s.line} ${s.muted}`}>{c.url}</span>
                    <span className={s.badges}>
                      <span className={s.badge}>{c.machine.id}</span>
                    </span>
                    <span className={s.name}>
                      <span className={tone}>{label}</span>
                      {/* Claude Code calls a server that works without an account (as Parallel's does) connected
                          whether or not it's signed in, so it can sign in for what needs one. */}
                      {c.url && (c.status === 'needs-auth' || (c.cli === 'claude' && c.status === 'connected')) && (
                        <button
                          type="button"
                          className={c.status === 'connected' ? s.muted : undefined}
                          title={`Runs ${c.cli} mcp login ${c.name} on ${c.machine.id}, which opens a browser there${c.status === 'connected' ? ', for what needs an account' : ''}`}
                          disabled={!c.machine.online}
                          onClick={() => onRun(c.machine.id, `${c.cli} mcp login ${c.name}`)}
                        >
                          Sign in
                        </button>
                      )}
                    </span>
                    {MCP_NAME.test(c.name) ? (
                      <button
                        type="button"
                        aria-label={`Remove ${c.name} from ${c.machine.id}`}
                        disabled={!c.machine.online}
                        onClick={() =>
                          confirm(`Remove ${c.name} from ${c.machine.id}?`) &&
                          hub.send({ t: 'mcp.remove', machineId: c.machine.id, cli: c.cli, name: c.name })
                        }
                      >
                        Remove
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                )
              })}
              {linked.some(c => c.url && c.machine.online) &&
                (adding === item.id ? (
                  <AddConnection name={name} linked={linked} onDone={() => setAdding('')} />
                ) : (
                  <button type="button" className={s.more} onClick={() => setAdding(item.id)}>
                    Add connection
                  </button>
                ))}
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}
