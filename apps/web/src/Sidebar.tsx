import type { MachineState, Settings, Task, TaskState, TerminalSession } from '@machinefish/protocol'
import {
  ChevronDown,
  ChevronRight,
  FolderGit2,
  Gauge,
  Link2,
  ListChecks,
  Monitor,
  Search,
  SquareTerminal,
  X,
} from 'lucide-react'
import { useState } from 'react'
import { AddFolder } from './AddFolder'
import { AddMachine, viewOf } from './AddMachine'
import { AgentLogo } from './AgentLogo'
import { now, titleOf } from './activity'
import { Hub, hub } from './hub'
import { NewTask, type Props as StartProps } from './NewTask'
import { OpenSession } from './OpenSession'
import { SHORTCUT } from './Search'
import s from './Sidebar.module.css'
import { sessionBlock } from './useLayout'
import type { Network } from './useMachinefish'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

function Spark({ values }: { values: number[] }) {
  const points = values.map((v, i) => `${i * 2},${16 - (v / 100) * 16}`).join(' ')
  return (
    <svg
      className={cx(s.spark, Math.max(...values) > 80 && s.hot)}
      viewBox="0 0 58 16"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline points={points} />
    </svg>
  )
}

// Red and green tell what happened lately: a chat or session idle this long sleeps instead, whatever it last did.
const SLEEPY = 60 * 60_000
/** How a status shows, given `at`, its last activity: `idle` once that's long ago, unless it still runs. */
export const look = (status: Task['status'], at = Date.now()) =>
  status !== 'running' && Date.now() - at > SLEEPY ? 'idle' : status

type DotProps = { status: Task['status']; at?: number; title?: string }
export const Dot = ({ status, at, title }: DotProps) =>
  look(status, at) === 'idle' ? (
    <span className={s.idle} role="img" aria-label="idle" title="idle">
      zᶻ
    </span>
  ) : (
    <i className={cx(s.dot, s[status])} title={title} />
  )

// How long a finished agent its orchestrator hasn't closed stays listed under it; its chat still shows it.
const LINGER = 5 * 60_000
const recent = (t: TaskState) => t.status === 'running' || Date.now() - (t.last ?? 0) < LINGER

/** Marks what's on a joined hub, rather than this one. */
const From = ({ n }: { n: Network }) => {
  const label = `On ${n.name}${n.error ? ', unreachable' : ''}`
  return (
    <span className={cx(s.from, !!n.error && s.offline)} role="img" aria-label={label} title={n.error ?? label}>
      <Link2 />
    </span>
  )
}

// The hub closes a task with the agents it started, once none of them runs.
const finished = (t: TaskState, all: TaskState[]): boolean =>
  t.status !== 'running' && all.filter(c => c.parentId === t.id).every(c => finished(c, all))

type Props = {
  /** A task's id, or another block's. */
  selected: string
  /** `network`: the joined hub the task is on, unless it's this one. */
  onSelect: (taskId: string, network?: string) => void
  onOpenMachine: (machineId: string) => void
  /** A terminal session's chat, or with `worker` one of its subagents or background commands. */
  onOpenSession: (machineId: string, key: string, worker?: string) => void
}

type RowProps = {
  task: TaskState
  all: TaskState[]
  /** The joined hub each of its tasks in `all` is on, if not this one. */
  theirs: Map<TaskState, Network>
  /** Whether its machine is there to clean up its worktree. */
  online: boolean
  host?: string
  selected: string
  onSelect: Props['onSelect']
}

/** An agent and, indented under it, the agents it started, wherever they run. */
function AgentRow({ task: t, all, theirs, online, host = t.machineId, selected, onSelect }: RowProps) {
  const children = all.filter(c => c.parentId === t.id && recent(c))
  const from = theirs.get(t)
  return (
    <>
      <div className={s.item}>
        <button
          type="button"
          className={cx(s.row, s.session, t.id === selected && s.selected)}
          onClick={() => onSelect(t.id, from?.key)}
        >
          <Dot status={t.status} at={t.last ?? 0} />
          <AgentLogo agent={t.cli ?? 'claude'} />
          <span className={s.text}>
            <span className={s.title}>{titleOf(t)}</span>
            {t.status === 'running' && <span className={s.now}>{now(t, all)}</span>}
          </span>
          {from && <From n={from} />}
          {/* One short label so the title keeps its room: where it runs if not with its parent, else what it is. */}
          <span className={s.meta}>
            {t.machineId !== host ? `@${t.machineId}` : t.role === 'orchestrator' ? t.id : t.role}
          </span>
        </button>
        {online && !from && finished(t, all) && (
          <button
            type="button"
            className={s.close}
            aria-label={`Close ${t.role} ${t.id}`}
            title="Close: removes its worktree, and its branch once merged"
            onClick={() => hub.send({ t: 'task.close', id: t.id })}
          >
            <X />
          </button>
        )}
      </div>
      {children.length > 0 && (
        <div className={s.children}>
          {children.map(c => (
            <AgentRow
              key={c.id}
              task={c}
              all={all}
              theirs={theirs}
              online={online}
              host={t.machineId}
              selected={selected}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </>
  )
}

/** A Claude session in one of the machine's terminals, with the subagents and background commands it started, and the
 * machinefish agents its terminal did. */
function SessionRow({
  session: t,
  machineId,
  local,
  all,
  theirs,
  selected,
  onOpen,
  onSelect,
}: Pick<RowProps, 'all' | 'theirs' | 'selected' | 'onSelect'> & {
  session: TerminalSession
  machineId: string
  /** Whether it's on this hub, where its agents can be closed. */
  local: boolean
  onOpen: (worker?: string) => void
}) {
  const agents = all.filter(c => c.parentId === t.key && recent(c))
  return (
    <>
      <button
        type="button"
        className={cx(s.row, s.session, sessionBlock(t.key) === selected && s.selected)}
        title={t.cwd}
        onClick={() => onOpen()}
      >
        {/* Claude reports `shell` while it waits on a background command, which is working too. */}
        <Dot
          status={t.status === 'busy' || t.status === 'shell' ? 'running' : 'done'}
          at={t.at}
          title={t.status === 'shell' ? 'running a background command' : t.status}
        />
        <AgentLogo agent={t.cli} />
        <span className={s.text}>
          <span className={s.title}>{t.name}</span>
        </span>
        <span className={s.meta}>orchestrator</span>
      </button>
      {t.workers.length > 0 && (
        <div className={s.children}>
          {t.workers.map(w => (
            <button
              type="button"
              key={w.id}
              className={cx(s.row, s.session, sessionBlock(t.key, w.id) === selected && s.selected)}
              title={w.job ? 'Show its output' : 'Show its transcript'}
              onClick={() => onOpen(w.id)}
            >
              <Dot status={w.status} />
              {w.job ? <SquareTerminal /> : <AgentLogo agent={t.cli} />}
              <span className={s.text}>
                <span className={s.title}>{w.description}</span>
              </span>
              <span className={s.meta}>{w.job ? 'job' : 'worker'}</span>
            </button>
          ))}
        </div>
      )}
      {agents.length > 0 && (
        <div className={s.children}>
          {agents.map(c => (
            <AgentRow
              key={c.id}
              task={c}
              all={all}
              theirs={theirs}
              online={local}
              host={machineId}
              selected={selected}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </>
  )
}

/** A task's folder as one key: tasks started before the form used its agent's answer may name it in full or with a
 * trailing slash. */
function folderKey(repo: string, home?: string) {
  const p = repo.replace(/(.)\/+$/, '$1')
  return home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p
}

// The machines and folders folded away, by `machine` or `machine:folder`, kept across reloads and restarts.
function useFolded() {
  const [folded, setFolded] = useState(() => new Set<string>(JSON.parse(localStorage.getItem('folded') ?? '[]')))
  const toggle = (key: string) => {
    const next = new Set(folded)
    if (!next.delete(key)) next.add(key)
    localStorage.setItem('folded', JSON.stringify([...next]))
    setFolded(next)
  }
  return { folded, toggle }
}
const Chevron = ({ open }: { open: boolean }) => (open ? <ChevronDown /> : <ChevronRight />)

/** A machine as a hub sees it: `n`, the joined hub, unless it's this one. */
type Copy = { m: MachineState; n?: Network }
// A joined hub's machines and sessions open in its read-only view.
const viewNetwork = (n: Network) => () => location.assign(viewOf(n.key))

/** A machine once, as this hub sees it, else as the first joined hub that does, with every hub's chats on it and the
 * sessions each sees there. A joined hub's own machine starts chats there if each computer shares with the other. */
function MachineTree({
  copies,
  all,
  theirs,
  start,
  selected,
  onSelect,
  onOpenMachine,
  onOpenSession,
  sessionKeys,
  folded,
  toggle,
}: Props &
  Pick<RowProps, 'all' | 'theirs'> &
  ReturnType<typeof useFolded> & {
    copies: Copy[]
    start: StartProps
    sessionKeys: Set<string>
  }) {
  const [{ m, n }] = copies
  const starts = n
    ? n.mutual &&
      !m.peer && {
        // Not a third computer's, which shared with that hub only.
        machines: n.machines.filter(m => !m.peer),
        tasks: n.tasks,
        settings: n.settings,
        onStart: () => {},
      }
    : start
  const tasks = all.filter(t => t.machineId === m.id)
  // Agents a terminal started show under its Claude session, or without one (or once it's gone) at the top.
  const top = (t: TaskState) => !t.parentId || (!sessionKeys.has(t.parentId) && !all.some(p => p.id === t.parentId))
  const repos = Map.groupBy(tasks.filter(top), t => folderKey(t.repo, m.home))
  // Folders cloned or opened here show before any chat runs in them; another hub's settings aren't this one's.
  for (const folder of n ? [] : (start.settings.added?.[m.id] ?? []))
    if (!repos.has(folderKey(folder, m.home))) repos.set(folderKey(folder, m.home), [])
  const open = !folded.has(m.id)
  const shut = (repo: string) => folded.has(`${m.id}:${repo}`)
  return (
    <Hub value={n?.hub ?? hub}>
      <div className={s.machineRow}>
        <button
          type="button"
          className={s.fold}
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${m.id}`}
          onClick={() => toggle(m.id)}
        >
          <Chevron open={open} />
        </button>
        <button
          type="button"
          className={cx(s.row, s.machine, !m.online && s.offline)}
          disabled={!!n && !m.online}
          title={n ? `View ${m.id} on ${n.name}, read only` : `Show ${m.id}`}
          onClick={n ? viewNetwork(n) : () => onOpenMachine(m.id)}
        >
          <Monitor /> {m.id} {n && <From n={n} />}
          <span className={s.meta}>{n?.error ? 'unreachable' : m.online ? tasks.length : 'offline'}</span>
          {m.online && m.cpu.length > 1 && <Spark values={m.cpu} />}
        </button>
        {m.online && starts && <NewTask className={s.add} machine={m.id} {...starts} />}
      </div>
      {open &&
        copies.map(c =>
          c.m.online
            ? c.m.sessions?.map(t => (
                <SessionRow
                  key={`${c.n?.key}/${t.sessionId}`}
                  session={t}
                  machineId={m.id}
                  local={!c.n}
                  all={all}
                  theirs={theirs}
                  selected={selected}
                  onOpen={c.n ? viewNetwork(c.n) : worker => onOpenSession(m.id, t.key, worker)}
                  onSelect={onSelect}
                />
              ))
            : [],
        )}
      {open &&
        [...repos].map(([repo, list]) => (
          <div key={repo}>
            <div className={s.tasks}>
              <button
                type="button"
                className={cx(s.row, s.project)}
                title={repo}
                aria-expanded={!shut(repo)}
                onClick={() => toggle(`${m.id}:${repo}`)}
              >
                <Chevron open={!shut(repo)} /> <FolderGit2 /> {repo.split('/').pop()}
                {shut(repo) && <span className={s.meta}>{list.length}</span>}
              </button>
              {m.online && starts && <NewTask className={s.add} machine={m.id} folder={repo} {...starts} />}
            </div>
            {!shut(repo) &&
              list.map(t => (
                <AgentRow
                  key={t.id}
                  task={t}
                  all={all}
                  theirs={theirs}
                  online={m.online && !n}
                  selected={selected}
                  onSelect={onSelect}
                />
              ))}
          </div>
        ))}
    </Hub>
  )
}

type SidebarProps = Props & {
  machines: MachineState[]
  networks: Network[]
  tasks: TaskState[]
  settings: Settings
  onSearch: () => void
  onShowTasks: () => void
  onStartTask: StartProps['onStart']
  onUsage: () => void
}

export function Sidebar({
  machines,
  networks,
  tasks,
  settings,
  onSearch,
  onShowTasks,
  onStartTask,
  onUsage,
  ...props
}: SidebarProps) {
  // One list: each machine once, with the chats joined hubs have on it, and the machines only they have.
  const theirs = new Map(networks.flatMap(n => n.tasks.filter(t => !t.closed).map(t => [t, n] as const)))
  const all = [...tasks, ...theirs.keys()]
  const copies = Map.groupBy(
    [...machines.map((m): Copy => ({ m })), ...networks.flatMap(n => n.machines.map((m): Copy => ({ m, n })))],
    c => c.m.id,
  )
  const fold = useFolded()
  const sessionKeys = new Set(
    [...copies.values()].flat().flatMap(({ m }) => (m.online && m.sessions?.map(t => t.key)) || []),
  )
  return (
    <nav className={s.nav}>
      <button type="button" className={cx(s.row, s.link)} onClick={onSearch}>
        <Search /> Search <span className={s.meta}>{SHORTCUT}</span>
      </button>
      <div className={s.tasks}>
        <button type="button" className={cx(s.row, s.link)} onClick={onShowTasks}>
          <ListChecks /> Tasks{' '}
          <span className={s.meta}>
            {tasks.filter(t => !t.parentId).length +
              machines.reduce((n, m) => n + ((m.online && m.sessions?.length) || 0), 0)}
          </span>
        </button>
        <NewTask className={s.add} machines={machines} tasks={tasks} settings={settings} onStart={onStartTask} />
      </div>
      <button type="button" className={cx(s.row, s.link)} onClick={onUsage}>
        <Gauge /> Usage & Accounts
      </button>
      <AddFolder className={cx(s.row, s.link)} machines={machines} settings={settings} clone />
      <AddFolder className={cx(s.row, s.link)} machines={machines} settings={settings} />
      <OpenSession className={cx(s.row, s.link)} machines={machines} tasks={tasks} onStart={onStartTask} />
      <div className={s.section}>
        Machines
        <AddMachine className={s.add} settings={settings} />
      </div>
      {[...copies].map(([id, list]) => (
        <MachineTree
          key={id}
          copies={list}
          all={all}
          theirs={theirs}
          start={{ machines, tasks, settings, onStart: onStartTask }}
          sessionKeys={sessionKeys}
          {...fold}
          {...props}
        />
      ))}
    </nav>
  )
}
