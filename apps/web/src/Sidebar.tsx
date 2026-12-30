import {
  CHATS_FOLDER,
  type Cli,
  folderKey,
  type Handshake,
  type MachineState,
  type PastSession,
  type Settings,
  type Task,
  type TaskState,
  type TerminalSession,
} from '@machinefish/protocol'
import {
  ChevronDown,
  ChevronRight,
  Cloud,
  Ellipsis,
  FolderGit2,
  Gauge,
  Link2,
  ListChecks,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Repeat,
  Search,
  SquareTerminal,
  X,
} from 'lucide-react'
import { createContext, type MouseEvent, useContext, useEffect, useState } from 'react'
import { AddFolder } from './AddFolder'
import { AddMachine } from './AddMachine'
import { AgentLogo } from './AgentLogo'
import { loopLine, loopNext, now, rollup, titleOf } from './activity'
import { CloudTerminal, type Launch } from './CloudTerminal'
import { type Copy, copiesOf, nameOf } from './copies'
import { Hub, hub, onPhone } from './hub'
import { Menu, type Option } from './Menu'
import { NewTask, type Props as StartProps } from './NewTask'
import { OpenSession } from './OpenSession'
import { MAC, SHORTCUT } from './Search'
import s from './Sidebar.module.css'
import { type Block, sessionBlock } from './useLayout'
import { type Network, Now } from './useMachinefish'

const Waiting = createContext<Handshake[]>([])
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
const look = (status: Task['status'], now: number, at = now) =>
  status !== 'running' && now - at > SLEEPY ? 'idle' : status

type DotProps = { status: Task['status']; at?: number; title?: string }
export const Dot = ({ status, at, title }: DotProps) =>
  look(status, useContext(Now), at) === 'idle' ? (
    <span className={s.idle} role="img" aria-label="idle" title="idle">
      zᶻ
    </span>
  ) : (
    <i className={cx(s.dot, s[status])} title={title} />
  )

// How long a finished agent its orchestrator hasn't closed stays listed under it, before it's behind "Show finished".
const LINGER = 5 * 60_000
const recent = (t: TaskState, now: number) => t.status === 'running' || now - (t.last ?? 0) < LINGER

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
  /** `network`, here and for sessions: the joined hub that sees it, unless it's this one. */
  onOpenMachine: (machineId: string, network?: string) => void
  terminals: Block[]
  onTerminal: Launch
  /** A terminal session's chat, or with `worker` one of its subagents or background commands. */
  onOpenSession: (machineId: string, key: string, worker?: string, network?: string) => void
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
function AgentRow({ task: t, all, theirs, online, host: on, selected, onSelect }: RowProps) {
  const host = on ?? t.machineId
  const waiting = useContext(Waiting).some(r => r.taskId === t.id)
  const agents = all.filter(c => c.parentId === t.id)
  const time = useContext(Now)
  const children = agents.filter(c => !c.closed && recent(c, time))
  const older = agents.filter(c => !children.includes(c)).toReversed()
  const [open, setOpen] = useState(false)
  const showOlder = older.length > 0 && (open || t.id === selected || older.some(c => c.id === selected))
  const tree = rollup(t.id, all)
  const from = theirs.get(t)
  const to = from?.hub ?? hub
  const [naming, setNaming] = useState(false)
  // A joined hub's chats as its view may change them: its own, or any once it fully trusts this computer.
  const options: Option[] = !from || (from.mutual && (from.trusted || t.peer)) ? [['rename', 'Rename']] : []
  if (options.length && !t.parentId)
    options.push(['hide', 'Remove from sidebar', t.status === 'running' ? { off: 'Stop it first' } : {}])
  if (onPhone && !from) options.push(['copy', 'Copy link'])
  return (
    <>
      <div className={s.item}>
        {naming ? (
          <input
            ref={selectAll}
            className={cx(s.row, s.session, s.naming)}
            aria-label="Chat name"
            defaultValue={titleOf(t)}
            maxLength={200}
            onKeyDown={e => {
              if (e.key === 'Escape') e.currentTarget.value = titleOf(t)
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
            }}
            onBlur={e => {
              setNaming(false)
              const name = e.currentTarget.value.trim()
              if (name !== titleOf(t)) to.send({ t: 'task.rename', id: t.id, name })
            }}
          />
        ) : (
          <button
            type="button"
            className={cx(s.row, s.session, t.id === selected && s.selected)}
            onClick={() => onSelect(t.id, from?.key)}
            onContextMenu={openMenu}
          >
            {/* A looping chat is waiting for its next run, not asleep. */}
            <Dot status={t.status} at={t.loop ? undefined : (t.last ?? 0)} />
            <AgentLogo agent={t.cli ?? 'claude'} />
            <span className={s.text}>
              <span className={s.title}>{titleOf(t)}</span>
              <span className={waiting ? s.waiting : s.status}>{waiting ? 'Needs you' : t.status}</span>
              {(t.status === 'running' || tree?.running || t.loop) && (
                <span className={s.now} title={t.loop && loopLine(t.loop, t.status === 'running', time)}>
                  {t.loop && <Repeat aria-label="Looping" />}
                  {[tree?.running, t.status === 'running' ? now(t, all) : t.loop && loopNext(t.loop, false, time, true)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              )}
            </span>
            {from && <From n={from} />}
            {t.cloud && (
              <span className={s.from} role="img" aria-label="In the cloud" title="In the cloud">
                <Cloud />
              </span>
            )}
            {/* One short label so the title keeps its room: where it runs if not with its parent, else what it is. */}
            <span className={s.meta}>
              {t.machineId !== host ? `@${t.machineId}` : t.role === 'orchestrator' ? t.id : t.role}
              {tree && <span className={s.cost}>{tree.cost}</span>}
            </span>
          </button>
        )}
        <span className={s.actions}>
          {options.length > 0 && (
            <RowMenu
              label={`More for ${t.role} ${t.id}`}
              options={options}
              onPick={v => {
                if (v === 'rename') return setNaming(true)
                if (v === 'hide') return to.send({ t: 'task.hide', id: t.id })
                navigator.clipboard.writeText(new URL(`#chat-${t.id}`, location.href).href)
              }}
            />
          )}
          {online && !onPhone && !from && !t.closed && finished(t, all) && (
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
        </span>
      </div>
      {(children.length > 0 || showOlder) && (
        <div className={s.children}>
          {[...children, ...(open ? older : [])].map(c => (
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
          {showOlder && (
            <button type="button" className={s.all} aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide' : 'Show'} {older.length} finished
            </button>
          )}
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
  const time = useContext(Now)
  const agents = all.filter(c => c.parentId === t.key && !c.closed && recent(c, time))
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

/** A terminal's Claude session that ended, which carries on as a chat. */
function EndedRow({
  session: p,
  machine,
  onStart,
}: {
  session: PastSession
  machine: MachineState
  onStart: () => void
}) {
  return (
    <div className={s.item}>
      <button
        type="button"
        className={cx(s.row, s.session, s.ended)}
        title={`${p.cwd}: carry on as a chat`}
        disabled={!machine.online}
        onClick={() => continueSession(machine, p, onStart)}
        onContextMenu={openMenu}
      >
        <SquareTerminal />
        <span className={s.text}>
          <span className={s.title}>{p.title}</span>
        </span>
        <span className={s.meta}>ended</span>
      </button>
      <span className={s.actions}>
        <RowMenu
          label={`More for ${p.title}`}
          options={[['forget', 'Remove from sidebar']]}
          onPick={() => hub.send({ t: 'session.forget', machineId: machine.id, id: p.id })}
        />
      </span>
    </div>
  )
}

// Selects a name being edited as it opens, once: a stable ref, not called again on each render.
const selectAll = (input: HTMLInputElement | null) => input?.select()

/** Opens the menu of the row right-clicked (or given the context menu key), if it has one. */
function openMenu(e: MouseEvent<HTMLElement>) {
  const menu = e.currentTarget.parentElement?.querySelector<HTMLElement>('[role="menu"]')
  if (!menu) return
  e.preventDefault()
  menu.showPopover()
}

type RowMenuProps = { label: string; options: Option[]; onPick: (v: string) => void; className?: string }
/** What can be done with a row, shown with its other buttons on hover or focus. */
const RowMenu = ({ label, options, onPick, className = s.close }: RowMenuProps) => (
  <Menu label={label} value="" options={options} onChange={onPick} trigger={<Ellipsis />} className={className} />
)
/** Whether a chat or session in `folder` is outside any project: in the home folder, or machinefish's for chats. */
export const isChat = (folder: string, home?: string) => ['', '~', CHATS_FOLDER].includes(folderKey(folder, home))

/** Opens an ended terminal session as a chat (session.import), which resumes it with its transcript; one from the home
 * folder in machinefish's folder for chats, as the home folder can't take a worktree. */
export function continueSession(m: MachineState, { cli, id, cwd, title }: PastSession, onStart: () => void) {
  const repo = isChat(cwd, m.home) ? CHATS_FOLDER : cwd
  hub.send({ t: 'session.import', machineId: m.id, cli, session: id, repo, title })
  onStart()
}

// The machines and groups folded away, by `machine`, `machine:folder` or `machine:chats` (`machine` being its key, as
// MachineTree has it), in the hub's settings so every window and restart has them. Each change goes on its own, so
// windows and hubs don't undo each other's, to the hubs that fully trust this computer too, whose sidebars show the
// same machines and folders by the same keys.
function useFolded(settings: Settings, networks: Network[]) {
  const [local, setLocal] = useState(new Set<string>())
  const folded = onPhone ? local : new Set(settings.folded)
  const toggle = (key: string) => {
    if (onPhone) {
      const next = new Set(local)
      if (!next.delete(key)) next.add(key)
      return setLocal(next)
    }
    for (const to of [hub, ...networks.filter(n => n.trusted).map(n => n.hub)])
      to.send({ t: 'folded', key, folded: !folded.has(key) })
  }
  return { folded, toggle }
}
const Chevron = ({ open }: { open: boolean }) => (open ? <ChevronDown /> : <ChevronRight />)

// The newest of a machine's chats outside any project the sidebar shows; the Tasks view has them all.
const MAX_CHATS = 6

/** A machine once, as this hub sees it, else as the first joined hub that does, with every hub's chats on it and the
 * sessions each sees there. A joined hub's own machine starts chats there if each computer shares with the other.
 * `machine`: its key, by the computer whose it is; `name`: what that computer calls it; `tag`: that computer's name,
 * when another's machine has its name. */
function MachineTree({
  machine,
  name,
  tag,
  copies,
  all,
  theirs,
  start,
  selected,
  onSelect,
  onOpenMachine,
  onOpenSession,
  terminals,
  onTerminal,
  onViewChats,
  sessionKeys,
  own,
  opening,
  folded,
  toggle,
}: Props &
  Pick<RowProps, 'all' | 'theirs'> &
  Pick<SidebarProps, 'onViewChats' | 'opening'> &
  ReturnType<typeof useFolded> & {
    machine: string
    name: string
    tag?: string
    copies: Copy[]
    start: StartProps
    sessionKeys: Set<string>
    /** Whether it's this computer's own machine. */
    own: boolean
  }) {
  const [{ m, n }] = copies
  const [cloud, setCloud] = useState<{ cli: Cli; repo?: string; resumeId?: string }>()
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
  const tasks = all.filter(t => !t.closed && copies.some(c => theirs.get(t) === c.n && t.machineId === c.m.id))
  // Agents a terminal started show under its Claude session, or without one (or once it's gone) at the top.
  const top = (t: TaskState) => !t.parentId || (!sessionKeys.has(t.parentId) && !all.some(p => p.id === t.parentId))
  // Chats outside any project go in its Chats group, keyed '' here.
  const repos = Map.groupBy(
    tasks.filter(t => top(t) && !t.hidden),
    t => (isChat(t.repo, m.home) ? '' : folderKey(t.repo, m.home)),
  )
  // Folders cloned or opened here show before any chat runs in them; another hub's settings aren't this one's.
  for (const folder of n ? [] : (start.settings.added?.[m.id] ?? []))
    if (!isChat(folder, m.home) && !repos.has(folderKey(folder, m.home))) repos.set(folderKey(folder, m.home), [])
  const agentRow = (t: TaskState) => (
    <AgentRow
      key={t.id}
      task={t}
      all={all}
      theirs={theirs}
      online={m.online && !n}
      selected={selected}
      onSelect={onSelect}
    />
  )
  const chats = (repos.get('') ?? []).map(t => ({ at: t.last ?? 0, row: agentRow(t) }))
  repos.delete('')
  // Each hub's live sessions here, then the ones this hub saw end that aren't chats already.
  const live = copies.flatMap(c => (c.m.online && c.m.sessions) || [])
  const opened = new Set(all.map(t => t.session))
  const ended = (m.history ?? []).filter(p => !opened.has(p.id) && !live.some(t => t.sessionId === p.id))
  // A session goes in Chats, in the folder its own is in, or (a live one elsewhere, such as a chat's worktree) on top.
  const folderOf = (cwd: string) => {
    const f = folderKey(cwd, m.home)
    return isChat(cwd, m.home) ? '' : repos.has(f) ? f : [...repos.keys()].find(k => f.startsWith(`${k}/`))
  }
  // A joined hub that can't be reached still reports its machines as they last were.
  const up = m.online && !n?.error
  // Its hub's view or its first sample is on the way, or the chat being opened is.
  const loading =
    copies.some(c => c.m.online && (c.n ? !c.n.error && !c.n.loaded : c.m.arriving)) ||
    tasks.some(t => t.id === opening)
  const sessions = [
    ...terminals.flatMap(({ id, target, cwd, command, title }) => {
      if (n || target !== m.id || !cwd || typeof command !== 'object') return []
      const resumeId = command.action === 'start' ? '' : (command.value ?? '')
      return [
        {
          cwd,
          at: 0,
          row: (
            <div key={id} className={s.item}>
              <button
                type="button"
                className={cx(s.row, s.session, id === selected && s.selected)}
                title={title}
                onContextMenu={openMenu}
                onClick={() => onTerminal(m.id, cwd, command, id)}
              >
                <Cloud /> <AgentLogo agent={command.cli} /> <span className={s.title}>{title}</span>
              </button>
              {up && (
                <span className={s.actions}>
                  <RowMenu
                    label={`More for ${title}`}
                    options={[['resume', 'Reattach']]}
                    onPick={() => setCloud({ cli: command.cli, repo: cwd, resumeId })}
                  />
                </span>
              )}
            </div>
          ),
        },
      ]
    }),
    ...copies.flatMap(c =>
      ((c.m.online && c.m.sessions) || []).map(t => ({
        cwd: t.cwd,
        at: t.at ?? 0,
        row: (
          <SessionRow
            key={`${c.n?.key}/${t.sessionId}`}
            session={t}
            machineId={c.m.id}
            local={!c.n}
            all={all}
            theirs={theirs}
            selected={selected}
            onOpen={worker => onOpenSession(c.m.id, t.key, worker, c.n?.key)}
            onSelect={onSelect}
          />
        ),
      })),
    ),
    // An ended one only in Chats or a folder listed already: its own may be a worktree, a subfolder or gone.
    ...ended
      .filter(p => folderOf(p.cwd) !== undefined)
      .map(p => ({
        cwd: p.cwd,
        at: p.at,
        row: <EndedRow key={p.id} session={p} machine={m} onStart={start.onStart} />,
      })),
  ]
  chats.push(...sessions.filter(x => folderOf(x.cwd) === ''))
  chats.sort((a, b) => b.at - a.at)
  const open = !folded.has(machine)
  const options: Option[] =
    !onPhone && up && !n && !m.peer
      ? [
          ['claude', 'Claude cloud session', { group: 'New terminal' }],
          ['codex', 'Codex cloud', { group: 'New terminal' }],
        ]
      : []
  const shut = (repo: string) => folded.has(`${machine}:${repo}`)
  return (
    <Hub value={n?.hub ?? hub}>
      {cloud && (
        <CloudTerminal
          {...cloud}
          machine={m.id}
          repos={[...repos.keys()]}
          onTerminal={(id, cwd, command) => {
            if (!open) toggle(machine)
            if (shut(cwd)) toggle(`${machine}:${cwd}`)
            onTerminal(id, cwd, command)
          }}
          onClose={() => setCloud(undefined)}
        />
      )}
      <div className={s.machineRow}>
        <button
          type="button"
          className={s.fold}
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`}
          onClick={() => toggle(machine)}
        >
          <Chevron open={open} />
        </button>
        <button
          type="button"
          className={cx(s.row, s.machine, !up && s.offline)}
          title={n ? `Show ${name} on ${n.name}, read only` : `Show ${name}${own ? ', this computer' : ''}`}
          onClick={() => (onPhone ? toggle(machine) : onOpenMachine(m.id, n?.key))}
        >
          <Monitor /> <span className={cx(s.title, loading && s.loading)}>{name}</span>{' '}
          {tag && <span className={s.tag}>{tag}</span>} {n && <From n={n} />}
          <span className={s.meta}>{n?.error ? 'unreachable' : m.online ? tasks.length : 'offline'}</span>
          {up && m.cpu.length > 1 && <Spark values={m.cpu} />}
        </button>
        {!!options.length && !!repos.size && (
          <Menu
            label={`New terminal on ${m.id}`}
            value=""
            options={options}
            trigger={<Cloud />}
            className={s.add}
            onChange={cli => setCloud({ cli: cli as Cli })}
          />
        )}
        {up && starts && <NewTask className={s.add} machine={m.id} {...starts} />}
      </div>
      {open && sessions.filter(x => folderOf(x.cwd) === undefined).map(x => x.row)}
      {open && chats.length > 0 && (
        <div>
          <div className={s.tasks}>
            <button
              type="button"
              className={cx(s.row, s.project)}
              aria-expanded={!shut('chats')}
              onClick={() => toggle(`${machine}:chats`)}
            >
              <Chevron open={!shut('chats')} /> <MessageSquare /> Chats
              {shut('chats') && <span className={s.meta}>{chats.length}</span>}
            </button>
            {chats.length > MAX_CHATS && (
              <button type="button" className={s.all} onClick={() => onViewChats(m.id)}>
                View all {chats.length}
              </button>
            )}
            {up && starts && <NewTask className={s.add} machine={m.id} folder={CHATS_FOLDER} {...starts} />}
          </div>
          {!shut('chats') && chats.slice(0, MAX_CHATS).map(c => c.row)}
        </div>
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
                onClick={() => toggle(`${machine}:${repo}`)}
                onContextMenu={openMenu}
              >
                <Chevron open={!shut(repo)} /> <FolderGit2 /> {repo.split('/').pop()}
                {shut(repo) && (
                  <span className={s.meta}>{list.length + sessions.filter(x => folderOf(x.cwd) === repo).length}</span>
                )}
              </button>
              {!onPhone && !n && (
                <RowMenu
                  label={`More for ${repo}`}
                  options={[
                    ...options,
                    [
                      'remove',
                      'Remove from sidebar',
                      // This hub hides only its own chats, so another's would keep the folder listed.
                      list.some(t => theirs.has(t))
                        ? { off: "A paired computer's chats are in it" }
                        : list.some(t => t.status === 'running')
                          ? { off: 'A chat in it is running' }
                          : {},
                    ],
                  ]}
                  onPick={v => {
                    if (v === 'remove') return hub.send({ t: 'folder.remove', machineId: m.id, path: repo })
                    setCloud({ cli: v as Cli, repo })
                  }}
                  className={cx(s.add, s.more)}
                />
              )}
              {up && starts && <NewTask className={s.add} machine={m.id} folder={repo} {...starts} />}
            </div>
            {!shut(repo) && [...sessions.filter(x => folderOf(x.cwd) === repo).map(x => x.row), ...list.map(agentRow)]}
          </div>
        ))}
    </Hub>
  )
}

type SidebarProps = Props & {
  compact: boolean
  hidden: boolean
  requests: Handshake[]
  machines: MachineState[]
  networks: Network[]
  tasks: TaskState[]
  settings: Settings
  /** Whether the hub's snapshot (and its settings) arrived. */
  loaded: boolean
  /** This hub's own key. */
  self?: string
  /** The chat whose events are loading, if any. */
  opening?: string
  onSearch: () => void
  onShowTasks: () => void
  /** Shows the Tasks view with only this machine's chats outside any project. */
  onViewChats: (machineId: string) => void
  onStartTask: StartProps['onStart']
  onUsage: () => void
}

function foldAll(saved: string) {
  try {
    for (const key of JSON.parse(saved)) hub.send({ t: 'folded', key, folded: true })
  } catch {} // not a list kept by an earlier version: dropped
}

export function Sidebar({
  compact,
  hidden,
  requests,
  machines,
  networks,
  tasks,
  settings,
  loaded,
  self = '',
  onSearch,
  onShowTasks,
  onStartTask,
  onUsage,
  ...props
}: SidebarProps) {
  // One list: each machine once, with the chats joined hubs have on it, and the machines only they have.
  const theirs = new Map(networks.flatMap(n => n.tasks.map(t => [t, n] as const)))
  const all = [...tasks, ...theirs.keys()]
  const { list, owner, copies } = copiesOf(machines, networks, self)
  // This computer's own machine, not one a paired computer shares or that joined from elsewhere: listed first.
  const own = machines.find(m => !m.remote && !m.peer)
  const names = [...copies.values()].map(nameOf)
  // Its computer's name, or just that it's a paired computer's when that has the machine's name too.
  const tagOf = (group: Copy[]) => {
    const name = networks.find(n => n.key === owner(group[0]))?.name
    return name && name !== nameOf(group) ? name : owner(group[0]) === self ? undefined : 'paired'
  }
  const fold = useFolded(settings, networks)
  // Kept in this browser before the hub kept them: moved there once.
  useEffect(() => {
    const old = localStorage.getItem('folded')
    if (onPhone || !loaded || !old) return
    localStorage.removeItem('folded')
    if (!settings.folded) foldAll(old)
  }, [loaded, settings.folded])
  // Folded before machines went by their computer and id (`name`, `name:folder`, `name:chats`): moved, here only, to
  // the one machine that has that name, if just one does.
  useEffect(() => {
    if (onPhone || !self) return
    for (const key of settings.folded ?? []) {
      const [name] = key.split(':', 1)
      const to = [...copies].filter(([, group]) => group.some(c => c.m.id === name))
      if (name.includes('/') || to.length !== 1) continue
      hub.send({ t: 'folded', key: to[0][0] + key.slice(name.length), folded: true })
      hub.send({ t: 'folded', key, folded: false })
    }
  }, [self, settings.folded, copies])
  const ownKey = `${self}/${own?.uid ?? own?.id}`
  const sessionKeys = new Set(list.flatMap(({ m }) => (m.online && m.sessions?.map(t => t.key)) || []))
  return (
    <Waiting value={requests}>
      <nav className={s.nav} hidden={hidden}>
        <button type="button" className={cx(s.row, s.link)} onClick={onSearch}>
          <Search /> Search <span className={s.meta}>{SHORTCUT}</span>
        </button>
        {!compact && (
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
        )}
        {(own?.online || compact) && (
          <NewTask
            className={cx(s.row, s.link)}
            machine={own?.id}
            folder={CHATS_FOLDER}
            icon={<MessageSquarePlus />}
            shortcut="n"
            machines={machines}
            tasks={tasks}
            settings={settings}
            onStart={onStartTask}
          >
            New chat <span className={s.meta}>{MAC ? '⌘N' : 'Ctrl N'}</span>
          </NewTask>
        )}
        {!compact && (
          <button type="button" className={cx(s.row, s.link)} onClick={onUsage}>
            <Gauge /> Usage & Accounts
          </button>
        )}
        {!onPhone && (
          <>
            <AddFolder className={cx(s.row, s.link)} machines={machines} settings={settings} clone />
            <AddFolder className={cx(s.row, s.link)} machines={machines} settings={settings} />
            <OpenSession className={cx(s.row, s.link)} machines={machines} tasks={tasks} onStart={onStartTask} />
          </>
        )}
        <div className={s.section}>
          Machines
          {!onPhone && <AddMachine className={s.add} settings={settings} />}
        </div>
        {[...copies]
          .toSorted(([a], [b]) => Number(b === ownKey) - Number(a === ownKey))
          .map(([key, group]) => (
            <MachineTree
              key={key}
              machine={key}
              name={nameOf(group)}
              tag={names.filter(id => id === nameOf(group)).length > 1 ? tagOf(group) : undefined}
              own={key === ownKey}
              copies={group}
              all={all}
              theirs={theirs}
              start={{ machines, tasks, settings, onStart: onStartTask }}
              sessionKeys={sessionKeys}
              {...fold}
              {...props}
            />
          ))}
        {/* A joined computer whose machines are still to come. */}
        {networks
          .filter(n => !n.loaded && !n.error && !list.some(c => owner(c) === n.key))
          .map(n => (
            <div key={n.key} className={s.machineRow}>
              <span className={cx(s.row, s.machine)}>
                <Monitor /> <span className={cx(s.title, s.loading)}>{n.name}</span>
              </span>
            </div>
          ))}
      </nav>
    </Waiting>
  )
}
