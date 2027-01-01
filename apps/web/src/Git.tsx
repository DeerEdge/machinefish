import type { ClientMessage, GitAct, GitCommit, GitFile, GitShown, GitState, MachineState } from '@machinefish/protocol'
import { folderKey, type TaskState } from '@machinefish/protocol'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  GitBranch,
  GitPullRequest,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  RefreshCw,
  Tag,
  Undo2,
  X,
} from 'lucide-react'
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { AgentLogo } from './AgentLogo'
import { count, firstLine, titleOf } from './activity'
import { setDraft, useDraft } from './drafts'
import s from './Git.module.css'
import { type Lane, lanesOf, linesOf, mergedIn, type Row, reachable } from './graph'
import { type Connection, hub } from './hub'
import { Menu, type Option } from './Menu'
import { ago } from './Timeline'
import { type Network, Now } from './useMachinefish'
import { RepoWorktrees } from './Worktrees'

const POLL_MS = 3000
// An answer this late was lost on the way, so it asks again.
const LOST_MS = 30_000
const DONE_MS = 6000
const PAGE = 200
/** --git-row, which the lanes are drawn for. */
const ROW = 30
// The rows kept ready above and below those in view.
const SPARE = 8
const MAX_TREES = 6
// The lines of one file's diff it shows: a generated file's would hold the window up.
const MAX_LINES = 3000
const CHATS = 'machinefish/'

/** The worktree it shows and acts on: chat `task`'s, or the checkout at `repo`. `network`: the joined hub it's on. */
export type GitTarget = { machineId: string; repo: string; task?: string; network?: string }
const FETCH = 'Get what is new on the remote, changing nothing here'
const keyOf = (t: GitTarget) => JSON.stringify([t.network, t.machineId, t.repo, t.task])
const nameOf = (folder: string) => folder.split('/').filter(Boolean).pop() ?? folder
const short = (sha: string) => sha.slice(0, 7)
const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')
const cut = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text)

/** A commit's subject, naming the chat that git's own subject for a merge names by its branch. */
const subjectOf = (c: GitCommit, chats: Map<string, Chat>) => {
  const merged = chats.get(mergedIn(c.subject) ?? '')
  return merged ? `Merge “${merged.title}”` : c.subject
}

/** What the drawer shows of a chat and of a machine. They travel as JSON: chats change ten times a second as agents
 * write, and equal strings keep everything under them from rendering again. */
type Chat = Pick<TaskState, 'id' | 'cli' | 'parentId' | 'role' | 'machineId' | 'closed'> & {
  title: string
  running: boolean
}
type Host = Pick<MachineState, 'id' | 'online' | 'home' | 'branches' | 'repos'>
const chatsJson = (tasks: TaskState[]) =>
  JSON.stringify(
    tasks.map((t): Chat => {
      const { id, cli, parentId, role, machineId, closed } = t
      const title = firstLine(titleOf(t).slice(0, 200))
      return { id, cli, parentId, role, machineId, closed, title, running: t.status === 'running' }
    }),
  )
const hostsJson = (machines: MachineState[]) =>
  JSON.stringify(machines.map(({ id, online, home, branches, repos }): Host => ({ id, online, home, branches, repos })))

type Props = {
  /** The focused chat's worktree. */
  focused?: GitTarget
  machines: MachineState[]
  networks: Network[]
  tasks: TaskState[]
  /** What Push would send and Pull bring ("↑2 ↓1"). */
  onCounts: (counts: string) => void
  onOpen: (id: string, network?: string) => void
  onStart: () => void
  onClose: () => void
}

/** The focused chat's repository: what changed, pulling, pushing and committing it, and the graph of its commits. */
export function Git({ focused, machines, networks, tasks, onCounts, onOpen, onStart, onClose }: Props) {
  const [at, setAt] = useState<GitTarget | undefined>(
    () => focused ?? JSON.parse(localStorage.getItem('git.at') ?? 'null') ?? undefined,
  )
  useEffect(() => {
    if (at) localStorage.setItem('git.at', JSON.stringify(at))
  }, [at])
  const following = focused && keyOf(focused)
  const [followed, setFollowed] = useState(following)
  if (following !== followed) {
    setFollowed(following)
    if (focused) setAt(focused)
  }
  const [wide, setWide] = useState(false)
  const [tab, setTab] = useState<'Graph' | 'Worktrees'>('Graph')
  const [own, setOwn] = useState(false)
  // Both change with every event of a chat, which nothing below should render for.
  const latest = useRef({ onOpen, onStart })
  useEffect(() => {
    latest.current = { onOpen, onStart }
  })
  const open = useCallback((id: string, network?: string) => latest.current.onOpen(id, network), [])
  const started = useCallback(() => latest.current.onStart(), [])

  const from = at?.network ? networks.find(n => n.key === at.network) : undefined
  const all = at?.network ? (from?.tasks ?? []) : tasks
  const there = at?.network ? (from?.machines ?? []) : machines
  const machine = there.find(m => m.id === at?.machineId)
  const chats = chatsJson(all)
  const hosts = hostsJson(there)
  const locked = !from
    ? undefined
    : !from.mutual
      ? `This computer and ${from.name} don't both share`
      : !(from.trusted || all.find(t => t.id === at?.task)?.peer)
        ? `${from.name} hasn't given this computer Full trust`
        : undefined
  const repos: [GitTarget, Option][] = [{ key: undefined, machines }, ...networks].flatMap(n =>
    n.machines
      .filter(m => m.online)
      .flatMap(m =>
        (m.repos ?? []).map(({ path }): [GitTarget, Option] => {
          const to = { machineId: m.id, repo: path, network: n.key }
          return [to, [keyOf(to), nameOf(path), { group: m.id, title: path }]]
        }),
      ),
  )
  const pick = (key: string) => setAt(repos.find(([to]) => keyOf(to) === key)?.[0])
  const options = JSON.stringify(repos.map(([, option]) => option))
  const title = (
    <>
      <b>Git</b>
      {at && <Repos name={nameOf(at.repo)} options={options} onPick={pick} />}
    </>
  )
  const close = (
    <button type="button" className={s.quiet} aria-label="Close Git" title="Close" onClick={onClose}>
      <X />
    </button>
  )
  return (
    <aside className={cx(s.git, wide && !!at && s.wide)} aria-label="Git">
      {at && (!at.network || from) ? (
        <Repo
          key={keyOf(at)}
          at={at}
          connection={from?.hub ?? hub}
          chats={chats}
          hosts={hosts}
          locked={locked}
          title={title}
          close={close}
          wide={wide}
          onWide={setWide}
          tab={tab}
          onTab={setTab}
          own={own}
          onOwn={setOwn}
          onAt={setAt}
          onCounts={onCounts}
          onOpen={open}
          onStart={started}
          worktrees={
            // Else every change to a chat would draw the graph again.
            wide && tab === 'Worktrees' && machine
              ? repo => (
                  <RepoWorktrees
                    machine={machine}
                    network={from}
                    tasks={all}
                    repo={repo}
                    onOpenTask={(id, network) => {
                      setWide(false)
                      open(id, network)
                    }}
                  />
                )
              : undefined
          }
        />
      ) : (
        <>
          <header className={s.head}>
            {title}
            <span className={s.spacer} />
            {close}
          </header>
          {at ? (
            <Blank title="Connecting…">Reaching the computer this repository is on.</Blank>
          ) : repos.length ? (
            <div className={s.pick}>
              <p>Open a chat to see its repository, or pick one.</p>
              {repos.map(([to, [key, name, more]]) => (
                <button type="button" key={key} title={to.repo} onClick={() => setAt(to)}>
                  <GitBranch />
                  <span className={s.cut}>{name}</span>
                  <span className={s.mono}>{more?.group}</span>
                </button>
              ))}
            </div>
          ) : (
            <Blank title="No repositories yet">
              Start a chat in a repository, and its changes and history show here.
            </Blank>
          )}
        </>
      )}
    </aside>
  )
}

function Repos({ name, options, onPick }: { name: string; options: string; onPick: (key: string) => void }) {
  const list: Option[] = JSON.parse(options)
  return list.length ? (
    <Menu
      label="Show another repository"
      value=""
      options={list}
      onChange={onPick}
      className={s.repo}
      trigger={<span className={s.cut}>{name}</span>}
    />
  ) : (
    <span className={s.cut}>{name}</span>
  )
}

const Blank = ({ title, children, error }: { title: string; children: ReactNode; error?: boolean }) => (
  <div className={s.blank} role={error ? 'alert' : undefined}>
    <GitBranch />
    <b>{title}</b>
    <div>{children}</div>
  </div>
)

type Known = { key?: string; limit: number; state: GitState }
// The last repositories shown, so going back to one shows it at once while it's asked again.
const cache = new Map<string, Known>()
function remember(at: string, known: Known) {
  cache.delete(at)
  cache.set(at, known)
  if (cache.size > 12) cache.delete(cache.keys().next().value as string)
}

/** An open worktree: a chat's, or a checkout. `sha`: the commit it's on, if this repository has it. */
type Tree = {
  id: string
  name: string
  to: GitTarget
  chat?: Chat
  sha?: string
  /** The machine it's on, unless it's the one shown. */
  on?: string
  current: boolean
  running: boolean
  changed: number | boolean
}

/** What's on the repository: its worktrees, and those of its chats on other machines. */
function treesOf(at: GitTarget, state: GitState, hosts: Host[], chats: Map<string, Chat>) {
  const here = hosts.find(m => m.id === at.machineId)
  const key = folderKey(at.repo, here?.home)
  const trees = state.worktrees.map((w, i): Tree => {
    const chat = chats.get(w.task ?? '')
    const branch = here?.branches?.find(b => b.id === w.task)
    // The repository's own checkout, unless the one shown is another that isn't a chat's.
    const current = at.task ? w.task === at.task : !w.task && folderKey(w.path, here?.home) === key
    return {
      id: w.task ?? w.path,
      name: chat?.title ?? w.branch ?? (w.head ? `Detached at ${short(w.head)}` : nameOf(w.path)),
      to: w.task ? { ...at, task: w.task } : { ...at, task: undefined, repo: i ? w.path : state.repo },
      chat,
      sha: w.head,
      current,
      running: !!chat?.running,
      changed: current ? state.changed : !!branch?.changes,
    }
  })
  if (!at.task && trees[0] && !trees.some(t => t.current))
    trees[0] = { ...trees[0], current: true, changed: state.changed }
  const repo = here?.repos?.find(r => folderKey(r.path, here.home) === key)
  for (const m of hosts) {
    if (m === here || !m.online || !repo) continue
    const same = m.repos?.find(r => (r.origin ? r.origin === repo.origin : !!r.root && r.root === repo.root))
    if (!same) continue
    for (const b of m.branches ?? []) {
      if (!b.worktree || folderKey(b.repo, m.home) !== folderKey(same.path, m.home)) continue
      const chat = chats.get(b.id)
      trees.push({
        id: `${m.id}/${b.id}`,
        name: chat?.title ?? `${CHATS}${b.id}`,
        to: { ...at, machineId: m.id, repo: same.path, task: b.id },
        chat,
        // Its branch as it last came here, if it did.
        sha: state.refs.find(r => r.name === CHATS + b.id || r.name === `origin/${CHATS}${b.id}`)?.sha,
        on: m.id,
        current: false,
        running: !!chat?.running,
        changed: b.changes,
      })
    }
  }
  return trees
}

/** The graph's rows, the worktrees at `tips` first; `own`: only what the one shown and the main branch have. */
function graphOf(state: GitState, tips: string, own: boolean, chats: Map<string, Chat>) {
  const commits = new Map(state.commits.map(c => [c.sha, c]))
  const tipOf = (name?: string) => state.refs.find(r => r.name === name)?.sha
  const main = tipOf(state.main) ?? state.head
  const mine = own && reachable([state.head, main], commits)
  const list = mine ? state.commits.filter(c => mine.has(c.sha)) : state.commits
  const line = new Set<string>()
  for (let c = commits.get(main); c && !line.has(c.sha); c = commits.get(c.parents[0])) line.add(c.sha)
  const trees = tips
    ? tips.split(',').map(sha => ({ sha: '', parents: sha === '-' ? [] : [sha], dotted: true as const }))
    : []
  const rows = lanesOf([...trees, ...list], line)
  const depth = (id?: string): number => {
    let n = 0
    for (let c = chats.get(id ?? ''); c && n < 20; c = chats.get(c.parentId ?? '')) n++
    return n
  }
  // The main branch here may have commits the one on origin doesn't yet.
  const nobody = [main, tipOf(state.main?.replace(/^origin\//, '')) ?? ''].map((sha): [string, string] => [sha, ''])
  const theirs = state.refs
    .flatMap(({ name, sha }): [string, string][] => {
      const id = name.split(CHATS)[1]
      return id ? [[sha, id]] : []
    })
    .concat(state.worktrees.flatMap(w => (w.task ? [[w.head, w.task]] : [])))
    .toSorted((a, b) => depth(a[1]) - depth(b[1]))
  return {
    commits,
    list,
    rows,
    line,
    merged: reachable([main], commits),
    lines: linesOf([...nobody, ...theirs], commits),
    refs: Map.groupBy(state.refs, r => r.sha),
    width: Math.max(...rows.map(r => r.at), ...rows.flatMap(r => r.out.map(l => l.at)), 0),
  }
}
type Graph = ReturnType<typeof graphOf>

/** What a request is doing, or how the last one went. */
type Acting = { act?: string; doing?: string; done?: string; error?: string; stays?: boolean }
/** The commit chosen, or the uncommitted changes, and the file of it. */
type Choice = { sha?: string; file?: string }

type RepoProps = {
  at: GitTarget
  connection: Connection
  chats: string
  hosts: string
  /** Why this computer may only look. */
  locked?: string
  title: ReactNode
  close: ReactNode
  wide: boolean
  onWide: (wide: boolean) => void
  tab: 'Graph' | 'Worktrees'
  onTab: (tab: 'Graph' | 'Worktrees') => void
  own: boolean
  onOwn: (own: boolean) => void
  onAt: (to: GitTarget) => void
  onCounts: (counts: string) => void
  onOpen: (id: string, network?: string) => void
  onStart: () => void
  /** What the Worktrees tab shows of the repository at a path. */
  worktrees?: (repo: string) => ReactNode
}

function Repo({
  at,
  connection,
  chats: chatsNow,
  hosts: hostsNow,
  locked,
  title,
  close,
  wide,
  onWide,
  tab,
  onTab,
  own,
  onOwn,
  onAt,
  onCounts,
  onOpen,
  onStart,
  worktrees,
}: RepoProps) {
  const { machineId, repo, task } = at
  const place = keyOf(at)
  const chats = useMemo(() => new Map((JSON.parse(chatsNow) as Chat[]).map(c => [c.id, c])), [chatsNow])
  const hosts = useMemo(() => JSON.parse(hostsNow) as Host[], [hostsNow])
  const online = !!hosts.find(m => m.id === machineId)?.online
  const chat = chats.get(task ?? '')
  const running = !!chat?.running

  const [known, setKnown] = useState(() => cache.get(place))
  const state = known?.state
  const [limit, setLimit] = useState(known?.limit ?? PAGE)
  const [failed, setFailed] = useState('')
  const [acting, setActing] = useState<Acting>({})
  const [round, setRound] = useState(0)
  const [chosen, setChosen] = useState<Choice>()
  const [shown, setShown] = useState<GitShown>()
  /** The prompt for a new chat from the commit chosen, while it's asked for. */
  const [prompt, setPrompt] = useState<string>()
  const draft = useDraft(`git:${place}`).text
  const body = useRef<HTMLDivElement>(null)
  const have = useRef(known)
  // At most one on its way: `again`, asked for meanwhile, goes once that's answered.
  const asked = useRef<{ at: number; again?: boolean }>(undefined)

  useEffect(() => {
    // Each of these is a reason to ask at once: its chat started or ended a run, or an action ended.
    void [running, round]
    if (!online) return
    const ask = () => {
      if (document.visibilityState !== 'visible' || !body.current?.checkVisibility()) return
      if (asked.current && Date.now() - asked.current.at < LOST_MS) {
        asked.current.again = true
        return
      }
      const key = have.current?.limit === limit ? have.current.key : undefined
      asked.current = connection.send({ t: 'git.view', machineId, repo, task, limit, key })
        ? { at: Date.now() }
        : undefined
    }
    const poll = () => !asked.current?.again && ask()
    const off = connection.on((msg: ClientMessage) => {
      if (msg.t === 'snapshot') {
        // Reconnected: what was asked before is lost.
        asked.current = undefined
        setActing(a => (a.doing ? { error: 'The connection dropped meanwhile: check whether it went through.' } : a))
        return ask()
      }
      if (msg.t !== 'git.view' && msg.t !== 'git.do' && msg.t !== 'git.show') return
      if (msg.machineId !== machineId || msg.repo !== repo || msg.task !== task) return
      if (msg.t === 'git.show') return setShown(msg)
      if (msg.t === 'git.do') {
        // How to get discarded changes back shows until something else is done.
        setActing(msg.error ? { error: msg.error } : { done: msg.done ?? 'Done', stays: msg.act === 'discard' })
        if (msg.act === 'commit' && !msg.error) setDraft(`git:${place}`, { text: '' })
        return setRound(n => n + 1)
      }
      const again = asked.current?.again
      asked.current = undefined
      setFailed(msg.error ?? '')
      if (msg.state) {
        have.current = { key: msg.key, limit, state: msg.state }
        remember(place, have.current)
        setKnown(have.current)
      }
      if (again) ask()
    })
    ask()
    const timer = setInterval(poll, POLL_MS)
    document.addEventListener('visibilitychange', ask)
    return () => {
      off()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', ask)
    }
  }, [connection, machineId, repo, task, place, limit, online, running, round])

  const { done, stays } = acting
  useEffect(() => {
    if (!done || stays) return
    const timer = setTimeout(() => setActing(a => (a.done === done ? {} : a)), DONE_MS)
    return () => clearTimeout(timer)
  }, [done, stays])

  const counts = state
    ? [state.ahead && `↑${state.ahead}`, state.behind && `↓${state.behind}`].filter(Boolean).join(' ')
    : ''
  useEffect(() => {
    onCounts(counts)
    return () => onCounts('')
  }, [counts, onCounts])

  // The expanded view always shows something on its right.
  const choice =
    chosen ?? (wide && state ? (state.changed ? {} : state.head ? { sha: state.head } : undefined) : undefined)
  const showing = choice && (choice.sha ?? '')
  // A commit never changes; what isn't committed does with the state.
  const version = showing === '' ? state : undefined
  useEffect(() => {
    void version
    if (showing === undefined || !online) return
    const ask = () => connection.send({ t: 'git.show', machineId, repo, task, sha: showing || undefined })
    ask()
    return connection.on(msg => {
      if (msg.t === 'snapshot') ask()
    })
  }, [connection, machineId, repo, task, showing, version, online])
  const details = shown && (shown.sha ?? '') === showing ? shown : undefined

  const onEscape = useEffectEvent((e: KeyboardEvent) => {
    const drawer = body.current?.closest('aside')
    const inside = e.target === document.body || drawer?.contains(e.target as Element)
    // A menu takes its own Escape.
    if (e.key !== 'Escape' || e.defaultPrevented || !inside || drawer?.querySelector(':popover-open')) return
    if (prompt !== undefined) setPrompt(undefined)
    else if (wide) onWide(false)
    else setChosen(undefined)
  })
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onEscape(e)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  const trees = state ? treesOf(at, state, hosts, chats) : []
  const lit = trees
    .filter(t => t.current || (!own && (t.running || t.changed)))
    .sort((a, b) => Number(b.current) - Number(a.current) || Number(b.running) - Number(a.running))
    .slice(0, MAX_TREES)
  const rest = own ? [] : trees.filter(t => !lit.some(l => l.id === t.id))
  const tips = lit.map(t => t.sha || '-').join()
  // Only for a new state, not as machines and chats report.
  const graph = useMemo(() => state && graphOf(state, tips, own, chats), [state, tips, own, chats])

  const { doing } = acting
  const off = locked ?? (!online ? `${machineId} is offline` : doing)
  const blocked = off ?? (running ? "Waits for the agent: it's working in this worktree" : undefined)
  const remote = state?.remote ? undefined : 'This repository has no remote'
  const what = chat ? `“${cut(chat.title)}”` : (state?.branch ?? 'this checkout')
  const where = { machineId, repo, task }
  function act(action: GitAct, doing: string) {
    setActing(
      connection.send({ t: 'git.do', ...where, act: action })
        ? { act: action.act, doing }
        : { error: "Can't reach the hub. Try again once it's back." },
    )
  }
  const fetch = () => act({ act: 'fetch' }, 'Fetching…')
  const choose = (next?: Choice) => {
    setPrompt(undefined)
    setChosen(next)
  }
  const expand = (next: Choice) => {
    choose(next)
    onTab('Graph')
    onWide(true)
  }
  const openChat = (id: string) => {
    onWide(false)
    onOpen(id, at.network)
  }
  const commitActs = (commit: GitCommit) => {
    const whose = graph?.lines.get(commit.sha)
    return prompt === undefined ? (
      <div className={s.acts}>
        {!wide && (
          <button type="button" onClick={() => expand({ sha: commit.sha })}>
            Open diff
          </button>
        )}
        {whose && chats.has(whose) && (
          <button type="button" onClick={() => openChat(whose)}>
            Open chat
          </button>
        )}
        <button
          type="button"
          disabled={!!blocked}
          title={blocked ?? `Makes a new commit in ${what} that undoes ${short(commit.sha)}`}
          onClick={() => act({ act: 'revert', sha: commit.sha }, `Reverting ${short(commit.sha)}…`)}
        >
          Revert
        </button>
        <button
          type="button"
          disabled={!!locked || !online}
          title={locked ?? `Starts a chat in a new worktree at ${short(commit.sha)}`}
          onClick={() => setPrompt('')}
        >
          New chat here
        </button>
        {wide && <CopyHash sha={commit.sha} />}
      </div>
    ) : (
      <form
        className={s.ask}
        onSubmit={e => {
          e.preventDefault()
          if (!prompt.trim()) return
          if (!connection.send({ t: 'task.start', machineId, repo, prompt: prompt.trim(), ref: commit.sha })) return
          setPrompt(undefined)
          // Only this hub's chats open by themselves.
          if (!at.network) {
            onWide(false)
            onStart()
          }
        }}
      >
        <input
          // biome-ignore lint/a11y/noAutofocus: it's what "New chat here" opened
          autoFocus
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          placeholder={`What to do from ${short(commit.sha)}`}
          aria-label="Prompt for the new chat"
        />
        <button type="submit" className={s.go} disabled={!prompt.trim()}>
          Start
        </button>
      </form>
    )
  }

  const now = useContext(Now)
  const header = (
    <header className={s.head}>
      {title}
      {wide && (
        <div className={s.tabs}>
          {(['Graph', 'Worktrees'] as const).map(t => (
            <button type="button" key={t} aria-pressed={t === tab} onClick={() => onTab(t)}>
              {t}
            </button>
          ))}
        </div>
      )}
      <span className={s.spacer} />
      {state && (
        <>
          <span className={s.mono}>
            {acting.act === 'fetch' ? 'fetching…' : state.fetched && since('fetched', state.fetched, now)}
          </span>
          <button
            type="button"
            className={s.quiet}
            aria-label="Fetch"
            disabled={!!(off ?? remote)}
            title={off ?? remote ?? FETCH}
            onClick={fetch}
          >
            <RefreshCw />
          </button>
          <button
            type="button"
            className={s.quiet}
            aria-label={wide ? 'Back to the drawer' : 'Expand'}
            title={wide ? 'Back to the drawer (Esc)' : 'Expand'}
            onClick={() => onWide(!wide)}
          >
            {wide ? <Minimize2 /> : <Maximize2 />}
          </button>
        </>
      )}
      {close}
    </header>
  )
  if (!state || !graph)
    return (
      <>
        {header}
        <div className={s.column} ref={body}>
          {!online ? (
            <Blank title={`${machineId} is offline`}>Its repositories show again once it's back.</Blank>
          ) : !failed ? (
            <div className={s.loading}>
              <Blank title={`Reading ${nameOf(repo)}…`}>on {machineId}</Blank>
            </div>
          ) : /not a git repo/i.test(failed) ? (
            <Blank title="Not a git repository">{repo} has no history to show.</Blank>
          ) : (
            <Blank title={`Can't read ${nameOf(repo)}`} error>
              <p>{failed}</p>
              <button type="button" onClick={() => setRound(n => n + 1)}>
                Try again
              </button>
            </Blank>
          )}
        </div>
      </>
    )

  const last = graph.commits.get(state.head)
  const card = (
    <Card
      state={state}
      trees={trees}
      chat={chat}
      blocked={blocked}
      fetchOff={off ?? remote}
      remote={remote}
      acting={acting}
      failed={online ? failed : `${machineId} is offline. This is how it last was.`}
      draft={draft}
      onDraft={text => setDraft(`git:${place}`, { text })}
      file={wide && showing === '' ? (choice?.file ?? details?.files?.[0]?.path) : undefined}
      onFile={file => expand({ file })}
      onAct={act}
      onAt={onAt}
      last={last}
      what={what}
      onPr={
        task
          ? () =>
              setActing(
                connection.send({ t: 'task.pr', id: task })
                  ? { done: 'The chat commits its changes and opens the pull request.' }
                  : { error: "Can't reach the hub. Try again once it's back." },
              )
          : undefined
      }
    />
  )
  const list = (
    <GraphList
      graph={graph}
      lit={lit}
      rest={rest}
      task={task}
      main={state.main}
      chats={chats}
      wide={wide}
      chosen={wide ? choice?.sha : chosen?.sha}
      onChoose={sha => choose(!wide && sha === chosen?.sha ? undefined : { sha })}
      onAt={onAt}
      more={state.more}
      onMore={() => setLimit(state.commits.length + PAGE)}
      detail={commit => (
        <>
          <Totals sha={commit.sha} shown={details} />
          <Origin graph={graph} sha={commit.sha} chats={chats} onOpen={openChat} brief />
          <Files files={details?.files} onPick={file => expand({ sha: commit.sha, file })} />
          {commitActs(commit)}
        </>
      )}
    />
  )
  const commit = graph.commits.get(showing ?? '')
  return (
    <>
      {header}
      {wide && tab === 'Worktrees' ? (
        <section className={s.worktrees} aria-label="Worktrees" ref={body}>
          {worktrees?.(state.repo)}
        </section>
      ) : (
        <>
          <div className={s.column} ref={body}>
            {card}
            <div className={s.section}>
              Graph
              <span className={s.spacer} />
              <Menu
                label="Which commits"
                value={own ? 'own' : 'all'}
                options={[
                  ['all', 'All branches'],
                  ['own', 'This branch and main'],
                ]}
                onChange={v => onOwn(v === 'own')}
                className={s.filter}
              />
            </div>
            {list}
          </div>
          {wide && (
            <Pane
              key={showing}
              choice={choice}
              commit={commit}
              shown={details}
              graph={graph}
              chats={chats}
              what={what}
              onOpen={openChat}
              onFile={file => setChosen({ sha: choice?.sha, file })}
              acts={commit && commitActs(commit)}
            />
          )}
        </>
      )}
    </>
  )
}

const since = (did: string, at: number, now: number) => {
  const age = ago(at, now)
  return `${did} ${age === 'now' ? 'just now' : `${age} ago`}`
}

type CardProps = {
  state: GitState
  trees: Tree[]
  chat?: Chat
  /** Why nothing but fetching can be done, and why not that. */
  blocked?: string
  fetchOff?: string
  remote?: string
  acting: Acting
  failed: string
  draft: string
  onDraft: (text: string) => void
  file?: string
  onFile: (path: string) => void
  onAct: (act: GitAct, doing: string) => void
  onPr?: () => void
  onAt: (to: GitTarget) => void
  last?: GitCommit
  /** What it acts on, in words. */
  what: string
}

/** The worktree's branch and what can be done with it. */
function Card(props: CardProps) {
  const { state, trees, chat, blocked, fetchOff, remote, acting, failed, draft, file, last, what } = props
  const { onDraft, onFile, onAct, onPr, onAt } = props
  const { branch, upstream, from, ahead, behind, changed, files } = state
  const name = chat?.title ?? branch ?? (state.head ? `Detached at ${short(state.head)}` : 'No branch')
  const noPull = blocked ?? remote ?? (from ? undefined : 'No branch to pull from')
  const noPush =
    blocked ??
    remote ??
    (!branch ? 'No branch is checked out' : upstream && !ahead ? `${upstream} has it all` : undefined)
  const noCommit = blocked ?? (!changed ? 'Nothing changed' : !draft.trim() ? 'Type a message first' : undefined)
  const commits = (n: number) => count(n, 'commit')
  const lost = `${count(changed, 'changed file')} in ${what}`
  const menu: Option[] = [
    [
      'fetch',
      'Fetch',
      {
        icon: <RefreshCw />,
        off: fetchOff && '',
        title: fetchOff ?? FETCH,
      },
    ],
  ]
  if (onPr)
    menu.push([
      'pr',
      'Open a pull request',
      {
        icon: <GitPullRequest />,
        off: (blocked ?? remote) && '',
        title: blocked ?? remote ?? `Commits the changes in ${what}, pushes its branch and opens a pull request`,
      },
    ])
  const lastOff = blocked ?? (last ? undefined : 'There is no commit yet')
  const subject = last && `“${cut(last.subject)}”`
  menu.push(
    [
      'undo',
      'Undo last commit',
      {
        icon: <Undo2 />,
        hint: 'keeps changes',
        rule: true,
        off: lastOff && '',
        title: lastOff ?? `Takes back ${subject}; what it changed stays, uncommitted`,
      },
    ],
    [
      'revert',
      'Revert last commit',
      {
        icon: <Undo2 />,
        hint: 'new commit',
        off: lastOff && '',
        title: lastOff ?? `Makes a new commit that undoes ${subject}`,
      },
    ],
    [
      'discard',
      'Discard changes…',
      {
        icon: <X />,
        danger: true,
        rule: true,
        off: (blocked ?? (changed ? undefined : 'Nothing changed')) && '',
        title: blocked ?? (changed ? `Drops what isn't committed: ${lost}` : 'Nothing changed'),
      },
    ],
  )
  function choose(act: string) {
    if (act === 'fetch') onAct({ act }, 'Fetching…')
    else if (act === 'pr') onPr?.()
    else if (act === 'undo' && last) onAct({ act, sha: last.sha }, 'Undoing the last commit…')
    else if (act === 'revert' && last) onAct({ act, sha: last.sha }, `Reverting ${short(last.sha)}…`)
    else if (act === 'discard' && confirm(`Discard ${lost}? Only a git command brings it back, for about two weeks.`))
      onAct({ act }, 'Discarding changes…')
  }
  const button = (act: string, idle: ReactNode) => (acting.act === act ? acting.doing : idle)
  const busy = acting.act && !['pull', 'push', 'commit'].includes(acting.act) ? acting.doing : undefined
  return (
    <div className={s.card}>
      <div className={s.line}>
        <GitBranch />
        <Menu
          label="Act on another worktree"
          value={trees.find(t => t.current)?.id ?? ''}
          options={trees.map(t => [t.id, cut(t.name), { hint: hintOf(t) }])}
          onChange={id => {
            const to = trees.find(t => t.id === id)
            if (to && !to.current) onAt(to.to)
          }}
          className={s.branch}
          trigger={
            <>
              <span className={s.cut}>{name}</span>
              <ChevronDown />
            </>
          }
        />
        <button
          type="button"
          disabled={!!noPull}
          title={noPull ?? `Fetch, then merge ${behind ? commits(behind) : "what's new"} from ${from} into ${what}`}
          onClick={() => onAct({ act: 'pull' }, 'Pulling…')}
        >
          {button(
            'pull',
            <>
              <ArrowDown /> Pull {behind > 0 && <i>{behind}</i>}
            </>,
          )}
        </button>
        <button
          type="button"
          className={s.go}
          disabled={!!noPush}
          title={
            noPush ??
            (upstream ? `Push ${commits(ahead)} to ${upstream}` : `Push ${branch} to the remote as a new branch`)
          }
          onClick={() => onAct({ act: 'push' }, upstream ? 'Pushing…' : 'Publishing…')}
        >
          {button(
            'push',
            <>
              <ArrowUp /> {upstream ? 'Push' : 'Publish'} {ahead > 0 && <i>{ahead}</i>}
            </>,
          )}
        </button>
        <Menu label="More" value="" options={menu} onChange={choose} className={s.quiet} trigger={<Ellipsis />} />
      </div>
      {changed > 0 && <Files files={files} selected={file} onPick={onFile} more={changed - files.length} />}
      <form
        className={s.line}
        onSubmit={e => {
          e.preventDefault()
          if (!noCommit) onAct({ act: 'commit', message: draft.trim() }, 'Committing…')
        }}
      >
        <input
          value={draft}
          readOnly={acting.act === 'commit'}
          onChange={e => onDraft(e.target.value)}
          placeholder={changed ? 'Commit message' : 'No changes to commit'}
          aria-label="Commit message"
        />
        <button
          type="submit"
          disabled={!!noCommit}
          title={noCommit ?? `Commit ${count(changed, 'changed file')} to ${what}`}
        >
          {button(
            'commit',
            <>
              <Check /> Commit {changed > 0 && changed}
            </>,
          )}
        </button>
      </form>
      {(acting.error || failed) && (
        <p className={s.error} role="alert">
          {acting.error || failed}
        </p>
      )}
      {(acting.done || busy) && <output className={s.done}>{acting.done ?? busy}</output>}
    </div>
  )
}

const hintOf = (t: Tree) =>
  [
    t.on,
    !t.to.task && 'checkout',
    t.running
      ? 'working'
      : typeof t.changed === 'number'
        ? t.changed && `${t.changed} changed`
        : t.changed && 'changes',
  ]
    .filter(Boolean)
    .join(' · ')

const Lines = ({ of }: { of: Pick<GitFile, 'add' | 'del'> }) => (
  <span className={s.mono}>
    {!!of.add && <span className={s.add}>+{of.add}</span>} {!!of.del && <span className={s.del}>−{of.del}</span>}
  </span>
)

type FilesProps = { files?: GitFile[]; selected?: string; onPick: (path: string) => void; more?: number }
function Files({ files, selected, onPick, more = 0 }: FilesProps) {
  return (
    <div className={s.files}>
      {files?.map(f => (
        <button
          type="button"
          key={f.path}
          title={f.path}
          aria-pressed={f.path === selected}
          onClick={() => onPick(f.path)}
        >
          <span className={cx(s.letter, s[f.status])}>{f.status}</span>
          <span className={s.cut}>{f.path}</span>
          <Lines of={f} />
        </button>
      ))}
      {more > 0 && <span className={s.mono}>and {count(more, 'more file')}</span>}
    </div>
  )
}

function Totals({ sha, shown, children }: { sha?: string; shown?: GitShown; children?: ReactNode }) {
  const files = shown?.files ?? []
  const sum = (k: 'add' | 'del') => files.reduce((n, f) => n + (f[k] ?? 0), 0)
  return (
    <div className={cx(s.line, s.mono)}>
      {sha && <span>{short(sha)}</span>}
      {children}
      {shown?.error ? (
        <span className={s.del}>{shown.error}</span>
      ) : shown ? (
        <>
          <span>{count(files.length, 'file')}</span>
          <Lines of={{ add: sum('add'), del: sum('del') }} />
        </>
      ) : (
        <span>reading…</span>
      )}
    </div>
  )
}

/** Which chat made a commit: with `brief`, only that one; else from the chat the user started down to it, and where it
 * was merged. */
function Origin(props: {
  graph: Graph
  sha: string
  chats: Map<string, Chat>
  onOpen: (id: string) => void
  brief?: true
}) {
  const { graph, sha, chats, onOpen, brief } = props
  const whose = graph.lines.get(sha)
  const path: Chat[] = []
  for (let c = chats.get(whose ?? ''); c && path.length < 20; c = chats.get(c.parentId ?? '')) path.unshift(c)
  if (!path.length) return null
  const shown = brief ? path.slice(-1) : path
  const into = brief
    ? undefined
    : graph.list.find(
        c => graph.lines.get(c.sha) !== whose && c.parents.slice(1).some(p => graph.lines.get(p) === whose),
      )
  const links = shown.map((c, i) => (
    <button
      type="button"
      key={c.id}
      className={cx(i > 0 && s.under)}
      title="Open this chat"
      onClick={() => onOpen(c.id)}
    >
      {brief ? <MessageSquare /> : <AgentLogo agent={c.cli ?? 'claude'} />}
      <span className={s.cut}>{c.title}</span>
      {(c.parentId || !brief) && (
        <span className={s.mono}>
          {[c.parentId && c.role, !brief && `on ${c.machineId}`].filter(Boolean).join(' ')}
        </span>
      )}
    </button>
  ))
  if (brief) return <div className={s.origin}>{links}</div>
  return (
    <section className={cx(s.origin, s.from)} aria-label="Where it came from">
      <span className={s.mono}>Where it came from</span>
      {links}
      {into && (
        <span className={cx(s.mono, shown.length > 1 && s.under)}>
          merged into {graph.line.has(into.sha) ? 'the main branch' : 'the chat'} in {short(into.sha)}
        </span>
      )}
    </section>
  )
}

function CopyHash({ sha }: { sha: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button type="button" title={sha} onClick={() => navigator.clipboard.writeText(sha).then(() => setCopied(true))}>
      {copied ? 'Copied' : 'Copy hash'}
    </button>
  )
}

type PaneProps = {
  choice?: Choice
  commit?: GitCommit
  shown?: GitShown
  graph: Graph
  chats: Map<string, Chat>
  what: string
  onOpen: (id: string) => void
  onFile: (path: string) => void
  acts: ReactNode
}

/** The commit chosen, or the uncommitted changes: what it says, whose it is, its files and the diff of one. */
function Pane({ choice, commit, shown, graph, chats, what, onOpen, onFile, acts }: PaneProps) {
  const now = useContext(Now)
  if (!choice)
    return (
      <section className={s.pane} aria-label="Commit">
        <Blank title="Nothing to show yet">The first commit shows here.</Blank>
      </section>
    )
  const files = shown?.files ?? []
  const file = files.find(f => f.path === choice.file) ?? files[0]
  const [, ...rest] = (shown?.message ?? '').split('\n')
  const message = rest.join('\n').trim()
  return (
    <section className={s.pane} aria-label={choice.sha ? 'Commit' : 'Uncommitted changes'}>
      <Totals sha={choice.sha} shown={shown}>
        {commit && <span title={new Date(commit.at).toLocaleString()}>{since('', commit.at, now)}</span>}
      </Totals>
      <h3>{commit ? subjectOf(commit, chats) : 'Uncommitted changes'}</h3>
      {message && <p className={s.message}>{message}</p>}
      {commit ? (
        <>
          <span className={s.mono}>by {commit.author}</span>
          <Origin graph={graph} sha={commit.sha} chats={chats} onOpen={onOpen} />
        </>
      ) : (
        <span className={s.mono}>in {what}</span>
      )}
      <Files files={shown?.files} selected={file?.path} onPick={onFile} />
      {file && <Diff key={file.path} diff={diffOf(shown?.diff ?? '', file.path)} />}
      {shown && !shown.error && !files.length && <p className={s.mono}>No files changed.</p>}
      {acts}
    </section>
  )
}

/** One file's part of a diff, without git's own lines above its first hunk; '' where it has none. */
function diffOf(diff: string, path: string) {
  const part = diff.split(/^(?=diff --git )/m).find(p => firstLine(p).endsWith(` b/${path}`))
  const from = part?.search(/^@@ /m) ?? -1
  return part && from >= 0 ? part.slice(from).trimEnd() : ''
}

function Diff({ diff }: { diff: string }) {
  const lines = diff.split('\n')
  if (!diff) return <p className={s.mono}>No lines to show: it's binary, too large, or only moved.</p>
  return (
    <pre className={s.diff}>
      <code>
        {lines.slice(0, MAX_LINES).map((line, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines have no other name, and never move
            key={i}
            className={line[0] === '+' ? s.added : line[0] === '-' ? s.deleted : line[0] === '@' ? s.hunk : undefined}
          >
            {line || ' '}
          </span>
        ))}
        {lines.length > MAX_LINES && <span className={s.hunk}>and {count(lines.length - MAX_LINES, 'more line')}</span>}
      </code>
    </pre>
  )
}

const x = (at: number) => 11 + 14 * at
const lane = (at: number) => s[`lane${at}`]

/** One row's lanes, and its node: hollow for a merge or a worktree, lit for one whose agent is working. */
function Lanes({ row, width, node }: { row: Row; width: number; node?: 'commit' | 'merge' | 'tree' | 'live' }) {
  const a = x(row.at)
  // A line turns in steps, as pixels do, right above the node it ends in or below the one it leaves.
  const bend = (b: number, y: number) => {
    const d = Math.sign(a - b) * 3
    return `V${y}H${b + d}V${y + 3}H${b + 2 * d}V${y + 6}`
  }
  const line = ({ at, dotted }: Lane, d: string, from: string, mid?: true) => (
    <path
      key={`${from}${at}`}
      className={lane(at)}
      d={d}
      strokeDasharray={dotted && '3 3'}
      // So the dots go on evenly from one row to the next.
      strokeDashoffset={dotted && mid && 3}
    />
  )
  return (
    <svg className={s.lanes} viewBox={`0 0 ${x(width) + 13} ${ROW}`} aria-hidden="true">
      {row.through.map(l => line(l, `M${x(l.at)} 0V${ROW}`, 'by'))}
      {row.into.map(l => line(l, `M${x(l.at)} 0${l.at === row.at ? 'V15' : `${bend(x(l.at), 9)}H${a}`}`, 'in'))}
      {row.out.map(l => {
        const b = x(l.at)
        const d = Math.sign(b - a) * 3
        return line(
          l,
          l.at === row.at ? `M${a} 15V${ROW}` : `M${a} 15H${b - 2 * d}V18H${b - d}V21H${b}V${ROW}`,
          'out',
          true,
        )
      })}
      {node && (
        <g className={lane(row.at)}>
          {node === 'live' && <rect className={s.halo} x={a - 8} y="7" width="16" height="16" />}
          <rect
            className={cx(node !== 'commit' && s.ring, node === 'live' && s.live)}
            x={a - 4}
            y="11"
            width="8"
            height="8"
          />
        </g>
      )}
    </svg>
  )
}

/** The same lanes going on below the row, however far its details reach. */
const Below = ({ row }: { row: Row }) => (
  <svg className={s.below} aria-hidden="true">
    {[...row.through, ...row.out].map(({ at, dotted }) => (
      <line key={at} className={lane(at)} x1={x(at)} x2={x(at)} y1="0" y2="100%" strokeDasharray={dotted && '3 3'} />
    ))}
  </svg>
)

/** Holds the place of rows out of view. */
const Space = ({ height }: { height: number }) =>
  height > 0 && <svg className={s.space} viewBox={`0 0 1 ${height}`} aria-hidden="true" />

type GraphListProps = {
  graph: Graph
  lit: Tree[]
  rest: Tree[]
  task?: string
  main?: string
  chats: Map<string, Chat>
  wide: boolean
  chosen?: string
  onChoose: (sha: string) => void
  onAt: (to: GitTarget) => void
  more: boolean
  onMore: () => void
  detail: (commit: GitCommit) => ReactNode
}

/** The worktrees, then the commits, rendering only the rows in view: all are as tall, but for an open one's details. */
function GraphList(props: GraphListProps) {
  const { graph, lit, rest, chats, wide, chosen, onChoose, onAt, more, onMore, detail } = props
  const now = useContext(Now)
  const [unfolded, setUnfolded] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  const [extra, setExtra] = useState(0)
  const look = () => {
    const el = scroller.current
    // In whole rows, so scrolling within one renders nothing.
    if (el) setView({ top: Math.floor(el.scrollTop / ROW) * ROW, height: el.clientHeight })
  }
  const measure = useEffectEvent(look)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const observer = new ResizeObserver(() => measure())
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const { list, rows, width } = graph
  // What's above the commits: the worktrees with lanes, then the fold and what it holds.
  const folded = rest.length ? 1 + (unfolded ? rest.length : 0) : 0
  const above = lit.length + folded
  const total = above + list.length
  const openAt = wide || !chosen ? -1 : list.findIndex(c => c.sha === chosen)
  const open = openAt < 0 ? -1 : openAt + above
  const details = open < 0 ? 0 : extra
  const past = open < 0 ? 0 : Math.min(Math.max(view.top - (open + 1) * ROW, 0), details)
  const first = Math.min(Math.max(Math.floor((view.top - past) / ROW) - SPARE, 0), total)
  const end = Math.min(first + Math.ceil(view.height / ROW) + 2 * SPARE, total)

  const near = more && view.height > 0 && end >= total - 2 * SPARE
  const loaded = graph.commits.size
  const load = useEffectEvent(onMore)
  useEffect(() => {
    void loaded
    if (near) load()
  }, [near, loaded])

  const shownTrees = new Set(lit.flatMap(t => (t.current ? [] : (t.chat?.id ?? []))))
  function rowAt(i: number) {
    if (i < lit.length) return <TreeRow key={lit[i].id} tree={lit[i]} row={rows[i]} width={width} onAt={onAt} />
    if (i < above) {
      const top = rows[lit.length - 1] ?? { at: 0, through: [], out: [], into: [] }
      const by = { at: 0, through: [...top.through, ...top.out].sort((a, b) => a.at - b.at), into: [], out: [] }
      const tree = rest[i - lit.length - 1]
      if (tree) return <TreeRow key={tree.id} tree={tree} row={by} width={width} onAt={onAt} plain />
      return (
        <button
          key="fold"
          type="button"
          className={cx(s.row, s.old)}
          aria-expanded={unfolded}
          onClick={() => setUnfolded(!unfolded)}
        >
          <Lanes row={by} width={width} />
          {unfolded ? <ChevronDown /> : <ChevronRight />}
          <span className={s.text}>{count(rest.length, lit.length ? 'more worktree' : 'worktree')}</span>
        </button>
      )
    }
    const commit = list[i - above]
    const row = rows[i - folded]
    const button = (
      <CommitRow
        key={commit.sha}
        commit={commit}
        row={row}
        graph={graph}
        chats={chats}
        task={props.task}
        main={props.main}
        hide={shownTrees}
        wide={wide}
        chosen={commit.sha === chosen}
        onChoose={onChoose}
        age={ago(commit.at, now)}
      />
    )
    if (i !== open) return button
    return (
      <div key={commit.sha} className={s.open}>
        {button}
        <div
          className={s.detail}
          ref={el => {
            if (!el) return
            const observer = new ResizeObserver(() => setExtra(el.offsetHeight))
            observer.observe(el)
            return () => observer.disconnect()
          }}
        >
          <Below row={row} />
          <svg className={s.lanes} viewBox={`0 0 ${x(width) + 13} ${ROW}`} aria-hidden="true" />
          <div className={s.about}>{detail(commit)}</div>
        </div>
      </div>
    )
  }
  return (
    <div className={s.graph} ref={scroller} onScroll={look}>
      <Space height={first * ROW + (open >= 0 && open < first ? details : 0)} />
      {Array.from({ length: end - first }, (_, i) => rowAt(first + i))}
      <Space height={(total - end) * ROW + (open >= end ? details : 0)} />
      {!list.length && <Blank title="No commits yet">The first one shows here.</Blank>}
    </div>
  )
}

type TreeRowProps = { tree: Tree; row: Row; width: number; onAt: (to: GitTarget) => void; plain?: true }
function TreeRow({ tree, row, width, onAt, plain }: TreeRowProps) {
  const { name, chat, on, current, running, changed } = tree
  return (
    <button
      type="button"
      className={cx(s.row, current && s.current)}
      title={current ? name : `${name}\nShow this worktree`}
      onClick={() => !current && onAt(tree.to)}
    >
      <Lanes row={row} width={width} node={plain ? undefined : running ? 'live' : 'tree'} />
      <span className={s.text}>{name}</span>
      {on && (
        <span className={cx(s.mono, s.on)}>
          <Monitor />
          {on}
        </span>
      )}
      <span className={cx(s.mono, running ? s.add : !!changed && s.M)}>
        {running
          ? 'working'
          : typeof changed === 'number' && changed
            ? `${changed} changed`
            : changed
              ? 'changes'
              : 'idle'}
      </span>
      {chat && <AgentLogo agent={chat.cli ?? 'claude'} />}
    </button>
  )
}

type CommitRowProps = {
  commit: GitCommit
  row: Row
  graph: Graph
  chats: Map<string, Chat>
  task?: string
  main?: string
  /** The chats whose worktrees point here already. */
  hide: Set<string>
  wide: boolean
  chosen: boolean
  onChoose: (sha: string) => void
  age: string
}
function CommitRow({ commit, row, graph, chats, task, main, hide, wide, chosen, onChoose, age }: CommitRowProps) {
  const { sha, parents, author } = commit
  const subject = subjectOf(commit, chats)
  const chat = chats.get(graph.lines.get(sha) ?? '')
  const here = graph.refs.get(sha) ?? []
  const refs = here
    .flatMap(({ name, kind }) => {
      const id = name.split(CHATS)[1]
      // Where the remote has the same, one name says it.
      if (
        kind === 'remote' &&
        (name.endsWith('/HEAD') || here.some(r => r.kind === 'branch' && name === `origin/${r.name}`))
      )
        return []
      if (id && hide.has(id)) return []
      const title = id && (id === task ? 'this chat' : chats.get(id)?.title)
      const text = title ? (kind === 'remote' ? `origin: ${title}` : title) : name
      const rank = id === task && id ? 0 : name === main || `origin/${name}` === main ? 1 : kind === 'tag' ? 2 : 3
      return [{ name, text, kind, rank }]
    })
    .sort((a, b) => a.rank - b.rank)
  const most = wide ? 2 : 1
  return (
    <button
      type="button"
      className={cx(s.row, chosen && s.chosen, graph.merged.has(sha) && !graph.line.has(sha) && s.old)}
      aria-expanded={wide ? undefined : chosen}
      aria-pressed={wide ? chosen : undefined}
      title={subject}
      onClick={() => onChoose(sha)}
    >
      <Lanes row={row} width={graph.width} node={parents.length > 1 ? 'merge' : 'commit'} />
      {refs.slice(0, most).map(r => (
        <span key={r.kind + r.name} className={cx(s.ref, lane(row.at))} title={r.name}>
          {r.kind === 'tag' && <Tag />}
          <span className={s.cut}>{r.text}</span>
        </span>
      ))}
      {refs.length > most && (
        <span
          className={s.mono}
          title={refs
            .slice(most)
            .map(r => r.text)
            .join('\n')}
        >
          +{refs.length - most}
        </span>
      )}
      <span className={s.text}>{subject}</span>
      {chat && <AgentLogo agent={chat.cli ?? 'claude'} />}
      {wide && (
        <>
          <span className={cx(s.mono, s.author)}>{chat ? (chat.cli === 'codex' ? 'Codex' : 'Claude') : author}</span>
          <span className={s.mono}>{short(sha)}</span>
        </>
      )}
      <span className={cx(s.mono, s.age)}>{age}</span>
    </button>
  )
}
