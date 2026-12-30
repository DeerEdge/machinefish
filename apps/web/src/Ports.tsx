import type { MachineState, Port, TaskState } from '@machinefish/protocol'
import { Check, Copy, ExternalLink, Globe, MessageSquare, Monitor, SquareTerminal } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { firstLine, titleOf } from './activity'
import { nameOf, type Copy as Shared } from './copies'
import { hub } from './hub'
import { browse, carriedFrom, localUrl } from './local'
import { duration } from './Machines'
import s from './Ports.module.css'
import type { Network } from './useMachinefish'

const POLL_MS = 3000
// How long why a stop failed stays shown; the lists keep coming meanwhile.
const ERROR_MS = 10_000
const LOOPBACK = ['127.0.0.1', '::1']

type Listed = { ports: Port[]; host?: string; error?: string; failed?: number }
/** A machine as the hub that has it knows it: this one, or a joined hub. */
type Source = { machine: MachineState; network?: Network; key: string }

const sourceOf = ({ m, n }: Shared): Source => ({ machine: m, network: n, key: n ? `${n.key}/${m.id}` : m.id })

/** Where this computer opens the server: the machine's own host, at an address the server listens at. */
function urlOf({ port, addresses }: Port, host?: string) {
  const at =
    host === 'localhost'
      ? addresses.some(a => a === '*' || LOOPBACK.includes(a))
        ? host
        : addresses[0]
      : host && (addresses.includes('*') || addresses.includes(host))
        ? host
        : undefined
  return at && `http://${at.includes(':') ? `[${at}]` : at}:${port}`
}

const listensAt = (addresses: string[]) =>
  addresses.includes('*')
    ? 'all interfaces'
    : addresses.every(a => LOOPBACK.includes(a))
      ? 'localhost'
      : addresses.join(', ')

type Props = {
  copies: Map<string, Shared[]>
  tasks: TaskState[]
  onOpenTask: (id: string, network?: string) => void
  onOpenTerminal: (machineId: string, key: string) => void
  /** Opens a page in a browser block; absent outside the desktop app, which alone has them. */
  onBrowse?: (url: string) => void
}

/** The servers listening on each machine, refreshed while this shows: who started each, and opening or stopping it. */
export function Ports({ copies, tasks, onOpenTask, onOpenTerminal, onBrowse }: Props) {
  const [lists, setLists] = useState<Record<string, Listed>>({})
  const [filter, setFilter] = useState('')
  const [chatsOnly, setChatsOnly] = useState(false)
  const [stopping, setStopping] = useState<string[]>([])
  const [copied, setCopied] = useState('')
  const sources = [...copies.values()].flat().map(sourceOf)
  const latest = useRef(sources)
  latest.current = sources
  const asking = sources.map(x => x.key).join()
  useEffect(() => {
    if (!asking) return
    const from = new Map(latest.current.map(x => [x.network?.hub ?? hub, x.network?.key]))
    const offs = [...from].map(([connection, network]) =>
      connection.on(msg => {
        if (msg.t !== 'ports') return
        const key = network ? `${network}/${msg.machineId}` : msg.machineId
        setLists(l => ({ ...l, [key]: { ...msg, failed: msg.error ? Date.now() : l[key]?.failed } }))
        // A stop's row stays marked until it goes, or the stop failed.
        setStopping(rows =>
          rows.filter(r => !r.startsWith(`${key}:`) || (!msg.error && msg.ports.some(p => r === rowKey(key, p)))),
        )
      }),
    )
    const ask = () => {
      for (const { machine, network } of latest.current)
        if (machine.online) (network?.hub ?? hub).send({ t: 'ports', machineId: machine.id })
    }
    ask()
    const timer = setInterval(ask, POLL_MS)
    return () => {
      clearInterval(timer)
      for (const off of offs) off()
    }
  }, [asking])

  const words = filter.trim().toLowerCase()
  // Each machine once, however many hubs have it; offline ones, which list nothing, after the rest.
  const shown = [...copies.values()]
    .map(group => ({ name: nameOf(group), views: group.map(sourceOf) }))
    .map(({ name, views }) => {
      const online = views.filter(v => v.machine.online)
      const source = online[0] ?? views[0]
      const listed = lists[source.key]
      const rows = (source.machine.online ? (listed?.ports ?? []) : [])
        .map(p => {
          // Each hub's agent there knows only the chats and terminals it started itself.
          const known = online.flatMap(v => {
            const same = lists[v.key]?.ports.find(q => q.pid === p.pid && q.port === p.port)
            return same?.task || same?.terminal ? [{ ...same, by: v }] : []
          })
          const { task: id, terminal, run, by } = known[0] ?? { ...p, by: source }
          const task = (by.network?.tasks ?? tasks).find(t => t.id === id)
          const session = by.machine.sessions?.find(t => terminal && t.key === terminal)
          return { ...p, task: id, terminal, run, by, title: task && firstLine(titleOf(task)), session: session?.name }
        })
        .filter(p => !chatsOnly || p.task || p.terminal)
        .filter(
          p =>
            !words ||
            [p.port, p.pid, p.name, p.about, p.title, p.session, name, ...p.addresses].some(v =>
              String(v ?? '')
                .toLowerCase()
                .includes(words),
            ),
        )
        // The user's servers first, machinefish's own after.
        .sort((a, b) => Number(!!a.own) - Number(!!b.own) || a.port - b.port)
      return { ...source, name, views: online, listed, rows }
    })
    .toSorted((a, b) => Number(b.machine.online) - Number(a.machine.online))

  function stop({ machine, network, key }: Source, p: Port) {
    // A chat's own CLI may listen too; stopping it ends that chat's run.
    const run = p.run ? ` It's the chat's own ${p.name} process: its run ends.` : ''
    if (!confirm(`Stop ${p.name} (process ${p.pid}), listening on port ${p.port} on ${machine.id}?${run}`)) return
    setStopping(rows => [...rows, rowKey(key, p)])
    ;(network?.hub ?? hub).send({ t: 'port.stop', machineId: machine.id, pid: p.pid, port: p.port })
  }
  const copy = (url: string, row: string) => navigator.clipboard.writeText(url).then(() => setCopied(row))

  return (
    <div className={s.view}>
      <div className={s.bar}>
        <input
          className={s.search}
          type="search"
          value={filter}
          onChange={e => setFilter(e.target.value)}
          placeholder="Filter by port, what it is, process, chat or machine"
          aria-label="Filter ports"
        />
        <label>
          <input type="checkbox" checked={chatsOnly} onChange={e => setChatsOnly(e.target.checked)} />
          Only from chats
        </label>
      </div>
      <div className={s.table}>
        <div className={s.head}>
          {['Port', 'About', 'Process', 'Started by', 'Listens on', 'Up', ''].map(h => (
            <span key={h}>{h}</span>
          ))}
        </div>
        {!sources.length && <p className={s.note}>No machines connected.</p>}
        {shown.map(source => {
          const { machine, network, name, views, listed, rows, key } = source
          const carrier = views.find(v => carriedFrom({ m: v.machine, n: v.network }))
          const error = listed?.error && Date.now() - (listed.failed ?? 0) < ERROR_MS ? listed.error : ''
          return (
            <Fragment key={key}>
              <h3 className={s.machine}>
                <Monitor />
                {name}
                <i className={`${s.dot} ${machine.online ? s.online : ''}`} />
                <span className={s.muted}>
                  {network && `${network.name} · `}
                  {!machine.online
                    ? 'offline'
                    : listed
                      ? `${rows.length} ${rows.length === 1 ? 'port' : 'ports'}`
                      : 'looking…'}
                </span>
                {error && <span className={s.error}>{error}</span>}
              </h3>
              {machine.online && listed && !rows.length && (
                <p className={s.note}>{words || chatsOnly ? 'None match.' : 'Nothing listening.'}</p>
              )}
              {rows.map(p => {
                const url = urlOf(p, listed?.host)
                const home = `http://localhost:${p.port}`
                const loopback = p.addresses.some(a => a === '*' || LOOPBACK.includes(a))
                const carried = !url && !p.own && loopback && carrier
                const why = p.own
                  ? "machinefish's own"
                  : !loopback
                    ? `Listens on ${p.addresses.join(', ')} only, on ${machine.id}`
                    : views.some(v => !v.machine.peer && (!v.network || v.network.trusted))
                      ? `machinefish on ${name} needs an update to open its servers here`
                      : `${name} has to give this computer full trust to open its servers here`
                const what = url ?? `${name}'s localhost:${p.port}`
                const row = rowKey(key, p)
                // Its address here: its own if this computer reaches it, else this one's localhost, carried there.
                const then = (use: (url: string) => void) =>
                  carried
                    ? localUrl(home, carried.machine.id, carried.network?.hub).then(use, () => {})
                    : use(url ?? home)
                const state = stopping.includes(row)
                const may = !network || network.trusted
                return (
                  <div key={row} className={`${s.row} ${state ? s.stopping : ''} ${p.own ? s.own : ''}`}>
                    <span className={s.port}>{p.port}</span>
                    <span className={s.line} title={p.about}>
                      {p.own ? 'machinefish itself' : p.about || <span className={s.muted}>—</span>}
                    </span>
                    <span className={s.process}>
                      <span className={s.line}>{p.name || 'unknown'}</span>
                      <span className={s.muted}>{p.pid}</span>
                    </span>
                    <span className={s.process}>
                      {p.own ? (
                        <span className={s.badge}>machinefish</span>
                      ) : p.task && !p.title ? (
                        <span className={s.muted}>chat {p.task}, not on this hub</span>
                      ) : p.task ? (
                        <button
                          type="button"
                          className={s.link}
                          title={p.title ?? p.task}
                          onClick={() => onOpenTask(p.task ?? '', p.by.network?.key)}
                        >
                          <MessageSquare />
                          <span className={s.line}>{p.title}</span>
                        </button>
                      ) : p.terminal && !p.by.network ? (
                        <button
                          type="button"
                          className={s.link}
                          onClick={() => onOpenTerminal(p.by.machine.id, p.terminal ?? '')}
                        >
                          <SquareTerminal />
                          <span className={s.line}>{p.session ?? 'Terminal'}</span>
                        </button>
                      ) : (
                        <span className={s.muted}>—</span>
                      )}
                      {p.run && <span className={s.badge}>the chat's own process</span>}
                    </span>
                    <span className={`${s.line} ${s.muted}`} title={p.addresses.join(', ')}>
                      {listensAt(p.addresses)}
                    </span>
                    <span className={s.muted}>{p.up === undefined ? '' : p.up < 60 ? `${p.up}s` : duration(p.up)}</span>
                    <span className={s.actions}>
                      {onBrowse && (
                        <button
                          type="button"
                          aria-label={`Open port ${p.port}`}
                          title={url || carried ? `Open ${what} here` : why}
                          disabled={!url && !carried}
                          onClick={() => then(onBrowse)}
                        >
                          <Globe />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Open port ${p.port} in the system browser`}
                        title={url || carried ? `Open ${what} in the system browser` : why}
                        disabled={!url && !carried}
                        onClick={() => then(browse)}
                      >
                        <ExternalLink />
                      </button>
                      <button
                        type="button"
                        aria-label={`Copy the URL of port ${p.port}`}
                        title={
                          url
                            ? `Copy ${url}`
                            : carried
                              ? `Copy an address that opens ${what} on this computer`
                              : `Copy ${home}, its address on ${machine.id}`
                        }
                        onClick={() => then(url => copy(url, row))}
                      >
                        {copied === row ? <Check /> : <Copy />}
                      </button>
                      {!p.own && (
                        <button
                          type="button"
                          className={s.stop}
                          aria-label={`Stop port ${p.port}`}
                          title={
                            state
                              ? 'Stopping…'
                              : may
                                ? `Stop ${p.name} (process ${p.pid})`
                                : `${network?.name} doesn't trust this computer to stop processes`
                          }
                          disabled={state || !may}
                          onClick={() => stop(source, p)}
                        >
                          {state ? 'Stopping…' : 'Stop'}
                        </button>
                      )}
                    </span>
                  </div>
                )
              })}
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}

const rowKey = (key: string, p: Port) => `${key}:${p.pid}:${p.port}`
