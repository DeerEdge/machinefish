import type { MachineState, Settings, Task, TaskState, TerminalSession } from '@machinefish/protocol'
import { FolderGit2, Gauge, ListChecks, Monitor, Search, SquareTerminal, X } from 'lucide-react'
import { AddFolder } from './AddFolder'
import { AddMachine, viewOf } from './AddMachine'
import { AgentLogo } from './AgentLogo'
import { now, titleOf } from './activity'
import { hub } from './hub'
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
const recent = (t: TaskState) => t.status === 'running' || Date.now() - (t.events.at(-1)?.at ?? 0) < LINGER

// The hub closes a task with the agents it started, once none of them runs.
const finished = (t: TaskState, all: TaskState[]): boolean =>
  t.status !== 'running' && all.filter(c => c.parentId === t.id).every(c => finished(c, all))

type Props = {
  /** A task's id, or another block's. */
  selected: string
  onSelect: (taskId: string) => void
  onOpenMachine: (machineId: string) => void
  /** A terminal session's chat, or with `worker` one of its subagents or background commands. */
  onOpenSession: (machineId: string, key: string, worker?: string) => void
}

type RowProps = {
  task: TaskState
  all: TaskState[]
  /** Whether its machine is there to clean up its worktree. */
  online: boolean
  host?: string
  selected: string
  onSelect: (taskId: string) => void
}

/** An agent and, indented under it, the agents it started, wherever they run. */
function AgentRow({ task: t, all, online, host = t.machineId, selected, onSelect }: RowProps) {
  const children = all.filter(c => c.parentId === t.id && recent(c))
  return (
    <>
      <div className={s.item}>
        <button
          type="button"
          className={cx(s.row, s.session, t.id === selected && s.selected)}
          onClick={() => onSelect(t.id)}
        >
          <Dot status={t.status} at={t.events.at(-1)?.at ?? 0} />
          <AgentLogo agent={t.cli ?? 'claude'} />
          <span className={s.text}>
            <span className={s.title}>{titleOf(t)}</span>
            {t.status === 'running' && <span className={s.now}>{now(t, all)}</span>}
          </span>
          {/* One short label so the title keeps its room: where it runs if not with its parent, else what it is. */}
          <span className={s.meta}>
            {t.machineId !== host ? `@${t.machineId}` : t.role === 'orchestrator' ? t.id : t.role}
          </span>
        </button>
        {online && finished(t, all) && (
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
  selected,
  onOpen,
  onSelect,
}: {
  session: TerminalSession
  machineId: string
  /** Whether it's on this hub, where its agents can be closed. */
  local: boolean
  all: TaskState[]
  selected: string
  onOpen: (worker?: string) => void
  onSelect: (taskId: string) => void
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

function MachineTree({
  m,
  all,
  start,
  selected,
  onSelect,
  onOpenMachine,
  onOpenSession,
  sessionKeys,
  view,
}: Props & { m: MachineState; all: TaskState[]; start: StartProps; sessionKeys: Set<string>; view?: string }) {
  const tasks = all.filter(t => t.machineId === m.id)
  // Agents a terminal started show under its Claude session, or without one (or once it's gone) at the top.
  const top = (t: TaskState) => !t.parentId || (!sessionKeys.has(t.parentId) && !all.some(p => p.id === t.parentId))
  const repos = Map.groupBy(tasks.filter(top), t => folderKey(t.repo, m.home))
  // Folders cloned or opened here show before any chat runs in them; another hub's settings aren't this one's.
  for (const folder of view ? [] : (start.settings.added?.[m.id] ?? []))
    if (!repos.has(folderKey(folder, m.home))) repos.set(folderKey(folder, m.home), [])
  return (
    <>
      <div className={s.machineRow}>
        <button
          type="button"
          className={cx(s.row, s.machine, !m.online && s.offline)}
          disabled={!!view && !m.online}
          title={view ? `View ${m.id}, read only` : `Show ${m.id}`}
          onClick={() => onOpenMachine(m.id)}
        >
          <Monitor /> {m.id} <span className={s.meta}>{m.online ? tasks.length : 'offline'}</span>
          {m.online && m.cpu.length > 1 && <Spark values={m.cpu} />}
        </button>
        {m.online && !view && <NewTask className={s.add} machine={m.id} {...start} />}
      </div>
      {m.online &&
        m.sessions?.map(t => (
          <SessionRow
            key={t.sessionId}
            session={t}
            machineId={m.id}
            local={!view}
            all={all}
            selected={selected}
            onOpen={worker => onOpenSession(m.id, t.key, worker)}
            onSelect={onSelect}
          />
        ))}
      {[...repos].map(([repo, list]) => (
        <div key={repo}>
          <div className={s.tasks}>
            <div className={cx(s.row, s.project)} title={repo}>
              <FolderGit2 /> {repo.split('/').pop()}
            </div>
            {m.online && !view && <NewTask className={s.add} machine={m.id} folder={repo} {...start} />}
          </div>
          {list.map(t => (
            <AgentRow
              key={t.id}
              task={t}
              all={all}
              online={m.online && !view}
              selected={selected}
              onSelect={onSelect}
            />
          ))}
        </div>
      ))}
    </>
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
  const sessionKeys = new Set(machines.flatMap(m => (m.online && m.sessions?.map(t => t.key)) || []))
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
      {machines.map(m => (
        <MachineTree
          key={m.id}
          m={m}
          all={tasks}
          start={{ machines, tasks, settings, onStart: onStartTask }}
          sessionKeys={sessionKeys}
          {...props}
        />
      ))}
      {networks.map(n => {
        // Its chats open in that hub's read-only view, in this window.
        const go = () => location.assign(viewOf(n.key))
        return (
          <div key={n.key}>
            <div className={s.section} title={n.error}>
              {n.name}
              <span className={s.meta}>{n.error ? 'unreachable' : 'read only'}</span>
            </div>
            {n.machines.map(m => (
              <MachineTree
                key={m.id}
                m={m}
                all={n.tasks}
                start={{ machines, tasks, settings, onStart: onStartTask }}
                sessionKeys={new Set(n.machines.flatMap(m => (m.online && m.sessions?.map(t => t.key)) || []))}
                view={n.key}
                selected=""
                onSelect={go}
                onOpenMachine={go}
                onOpenSession={go}
              />
            ))}
          </div>
        )
      })}
    </nav>
  )
}
