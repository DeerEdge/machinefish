import type { MachineState, Storage as Stored, TaskState } from '@machinefish/protocol'
import { RefreshCw } from 'lucide-react'
import { useContext, useState } from 'react'
import { bytes } from './Machines'
import s from './Storage.module.css'
import { ago } from './Timeline'
import { type Network, Now, ownMachine } from './useMachinefish'
import { useStorage, Worktrees } from './Worktrees'

/** A machine on the hub that has it: this one, or a joined hub, whose tasks those are. */
type Source = { machine: MachineState; network?: Network; tasks: TaskState[] }
const keyOf = ({ machine, network }: Source) => (network ? `${network.key}/${machine.id}` : machine.id)

type Props = {
  machines: MachineState[]
  networks: Network[]
  tasks: TaskState[]
  onOpenTask: (id: string, network?: string) => void
}

/** What machinefish keeps on each machine and its worktrees, to see and clean up: this hub's own machines, and those of
 * joined hubs that give this computer full trust. */
export function Storage({ machines, networks, tasks, onOpenTask }: Props) {
  const [picked, setPicked] = useState('')
  const own = ownMachine(machines)
  // This computer first, and those that can't show theirs last.
  const rank = ({ machine: m }: Source) => (m.online && m.storage ? 2 : 0) + Number(m === own)
  const sources: Source[] = [
    ...machines.map(machine => ({ machine, tasks })),
    ...networks
      .filter(n => n.trusted)
      .flatMap(network => network.machines.map(machine => ({ machine, network, tasks: network.tasks }))),
  ]
    .filter(({ machine }) => !machine.peer)
    .toSorted((a, b) => rank(b) - rank(a))
  const source = sources.find(x => keyOf(x) === picked) ?? sources[0]
  return (
    <div className={s.view}>
      {sources.length > 1 && (
        <div className={s.machines}>
          {sources.map(x => (
            <button
              type="button"
              key={keyOf(x)}
              aria-pressed={x === source}
              title={x.network?.name}
              onClick={() => setPicked(keyOf(x))}
            >
              <i className={`${s.dot} ${x.machine.online ? s.online : ''}`} />
              {x.machine.id}
            </button>
          ))}
        </div>
      )}
      {!source ? (
        <p className={s.muted}>No machines connected.</p>
      ) : !source.machine.online ? (
        <p className={s.muted}>{source.machine.id} is offline.</p>
      ) : !source.machine.storage ? (
        <p className={s.muted}>machinefish on {source.machine.id} needs an update to show its storage.</p>
      ) : (
        <Machine key={keyOf(source)} {...source} onOpenTask={onOpenTask} />
      )}
    </div>
  )
}

function Machine({ machine, network, tasks, onOpenTask }: Source & Pick<Props, 'onOpenTask'>) {
  const now = useContext(Now)
  const stored = useStorage(machine.id, network)
  const { storage, asked, error, ask } = stored
  return (
    <>
      <section className={s.summary} aria-busy={asked > 0}>
        {storage ? <Summary storage={storage} /> : <p className={s.muted}>{error ? '' : 'Measuring…'}</p>}
        <div className={s.measured}>
          <button type="button" className={s.refresh} disabled={asked > 0} onClick={() => ask()}>
            <RefreshCw />
            {asked > 0 ? 'Measuring…' : 'Refresh'}
          </button>
          {storage && (
            <span className={s.muted}>
              {ago(storage.at, now) === 'now' ? 'Measured just now' : `Measured ${ago(storage.at, now)} ago`}
            </span>
          )}
          {error && (
            <span className={s.error} role="alert">
              {error}
            </span>
          )}
        </div>
      </section>
      <Worktrees machine={machine} network={network} tasks={tasks} stored={stored} onOpenTask={onOpenTask} />
    </>
  )
}

const HISTORY = 'Chat history'
// How much of the ring, in percent, parts two of its slices, and how little a slice shows at least.
const GAP = 0.8

function Summary({ storage: { total, free, kept, worktrees } }: { storage: Stored }) {
  const sum = (list: { size: number }[]) => list.reduce((n, x) => n + x.size, 0)
  const again = worktrees.reduce((n, w) => n + w.rebuildable, 0)
  const others = kept.filter(k => k.name !== HISTORY)
  const parts = [
    { name: "Worktrees' own files", size: sum(worktrees) - again, color: s.own },
    { name: 'Rebuildable files', size: again, color: s.again, about: 'node_modules and build output' },
    { name: HISTORY, size: sum(kept.filter(k => k.name === HISTORY)), color: s.history },
    {
      name: 'Other',
      size: sum(others),
      color: s.other,
      about: others.map(k => `${k.name} ${bytes(k.size)}`).join(', '),
    },
  ]
  const all = sum(parts)
  const slices = parts.filter(p => p.size > 0)
  const share = (size: number) => (size / (all || 1)) * 100
  return (
    <>
      <svg
        className={s.ring}
        viewBox="0 0 100 100"
        role="img"
        aria-label={`machinefish keeps ${bytes(all)}: ${parts.map(p => `${p.name} ${bytes(p.size)}`).join(', ')}`}
      >
        {slices.map((p, i) => (
          <circle
            key={p.name}
            className={p.color}
            cx="50"
            cy="50"
            r="42"
            pathLength="100"
            strokeDasharray={`${Math.max(GAP, share(p.size) - (slices.length > 1 ? GAP : 0))} 100`}
            strokeDashoffset={-share(sum(slices.slice(0, i)))}
          >
            <title>{`${p.name}: ${bytes(p.size)}`}</title>
          </circle>
        ))}
        <text x="50" y="50">
          {bytes(all)}
        </text>
        <text x="50" y="63" className={s.caption}>
          on disk
        </text>
      </svg>
      <div className={s.legend}>
        <dl>
          {parts.map(p => (
            <div key={p.name}>
              <dt>
                <i className={`${s.swatch} ${p.color}`} />
                {p.name}
                {p.about && <small>{p.about}</small>}
              </dt>
              <dd>{bytes(p.size)}</dd>
            </div>
          ))}
        </dl>
        <p>
          <strong>{bytes(free)}</strong> free of {bytes(total)} on this disk
        </p>
      </div>
    </>
  )
}
