// Messages between agent, hub and browser. Type-only for now; validation lands with auth.
import type { Provider, Runtimes } from './models.ts'

export * from './models.ts'

export type OS = 'macOS' | 'Linux' | 'Windows'

export type MachineInfo = {
  id: string
  /** A random id its agent keeps, the same in every hub it's in, as its name `id` may differ: a hub renames a
   * machine named like one it has. */
  uid?: string
  os: OS
  osVersion: string
  arch: string
  cpuModel: string
  cores: number
  memTotal: number
  /** The agent's home folder, which task folders may name as `~`. */
  home?: string
  /** Its agent hands a running Claude the messages sent meanwhile (`task.steer`); an older one only queues them. */
  steers?: true
  /** Its agent tells of its repositories (`repos`) and carries branches between machines as bundles; an older one's
   * agents start from whatever its checkout has. */
  bundles?: true
  /** Its agent carries connections to its servers (`port.connect`), so other computers can open them as localhost. */
  carries?: true
  /** Its agent measures what machinefish keeps there and its worktrees, and removes them (`storage`). */
  storage?: true
  /** True for Codex cloud alone, 'both' when the agent can also dispatch to Claude cloud. */
  cloud?: true | 'both'
}

/** A process on the machine. `cpu` is percent of one core (can exceed 100); `mem` is resident bytes. */
export type Proc = { pid: number; name: string; cpu: number; mem: number; threads: number }

/** A TCP port a process listens on. `addresses`: the ones it listens at, `*` for all; `about`: what it looks to be and
 * the folder it runs in; `up`: the process's age in seconds; `task`: the chat whose run or worktree started it, `run`:
 * the chat's own CLI process; `terminal`: the key of the terminal it runs under; `own`: machinefish's own (its hub, app
 * or agent), which can't be stopped. */
export type Port = {
  port: number
  addresses: string[]
  pid: number
  name: string
  about?: string
  up?: number
  task?: string
  run?: true
  terminal?: string
  own?: true
}

/** What the two ends of a TCP connection carried over a link tell each other besides its bytes, which are framed as a
 * terminal's: `ack`: how many went on (0: it's connected); `end`: no more will come; `close`: it's over, or failed. */
export type PipeMessage =
  | { t: 'port.ack'; stream: number; bytes: number }
  | { t: 'port.end'; stream: number }
  | { t: 'port.close'; stream: number; error?: string }

/** One telemetry sample from an agent. Network rates are bytes per second since the previous sample. */
export type Stats = {
  cpu: number
  cores: number[]
  memUsed: number
  load: number[]
  uptime: number
  netRx: number
  netTx: number
  procs: Proc[]
}

/** What the hub tells browsers about a machine: its info, the latest sample, and recent history, oldest first. */
export type MachineState = MachineInfo & {
  online: boolean
  /** It just connected: its first sample is still to come. */
  arriving?: true
  cpu: number[]
  mem: number[]
  netRx: number[]
  netTx: number[]
  stats?: Stats
  /** User-scope marketplace plugin ids (`name@marketplace`) from the machine's last config. */
  plugins?: string[]
  usage?: Usage
  accounts?: Accounts
  runtimes?: Runtimes
  sessions?: TerminalSession[]
  /** The Claude sessions its terminals ran lately, live ones too, newest first, kept by the hub so they stay listed
   * once they end; not for a paired computer's view. */
  history?: PastSession[]
  mcp?: McpServer[]
  branches?: Branch[]
  repos?: Repo[]
  /** How its agent reaches the hub, set by the hub: `remote`, from another computer with the hub's token; `peer`, the
   * key of the paired computer sharing it; neither, from this computer. */
  remote?: true
  peer?: string
}

/** A task's branch `machinefish/<id>` in a repository on the machine (`repo`, home as `~`): the commits it has that
 * `base`, the branch the repository has checked out, lacks; `worktree`: its task's worktree is still there, holding
 * uncommitted `changes` or not; `merged`: it has commits of its own, and what it started from or a main branch has
 * them all, squashed or not. */
export type Branch = {
  id: string
  repo: string
  base: string
  ahead: number
  worktree: boolean
  changes: boolean
  merged?: boolean
}
/** A repository the machine's `branches` were read from, as git knows it, so the same one is found on other machines:
 * the owner/name its `origin` remote's URL ends in, and its first commit. `pool`: its Claude cloud runs go to a
 * self-hosted pool, so they need no trigger. */
export type Repo = { path: string; origin?: string; root?: string; pool?: true }
/** The most of a bundle, in bytes, that carries a branch from one machine to another. */
export const MAX_BUNDLE = 64 << 20

/** A file that changed, by git's status letter (`A` for an untracked one, `U` for a conflict), and its lines added and
 * deleted, where it's text. */
export type GitFile = { path: string; status: 'A' | 'M' | 'D' | 'R' | 'U'; add?: number; del?: number }
/** `at`: when it was committed, in ms since the epoch. */
export type GitCommit = { sha: string; parents: string[]; author: string; at: number; subject: string }
/** The repository, as the Git drawer shows it, and the worktree it acts on: a chat's, or the repository's own. */
export type GitState = {
  repo: string
  /** None while detached. */
  branch?: string
  head: string
  /** Whether there's anywhere to push to. */
  remote?: true
  /** Where Push sends the branch, once it has; what Pull merges: that, or else origin's main branch. */
  upstream?: string
  from?: string
  /** The commits Push would send (on no remote branch yet) and Pull would bring. */
  ahead: number
  behind: number
  /** The first 500 files of `changed`. */
  files: GitFile[]
  changed: number
  /** The repository's own checkout first. `task`: the chat whose it is. */
  worktrees: { path: string; head: string; branch?: string; task?: string }[]
  /** Short names: `main`, `origin/main`, `v1.0`. */
  refs: { name: string; sha: string; kind: 'branch' | 'remote' | 'tag' }[]
  /** The ref the graph's first line follows: origin's main branch, or the local one. */
  main?: string
  /** Newest first, no parent before its children; `more`: there are older ones. */
  commits: GitCommit[]
  more: boolean
  /** When it last heard from origin, in ms since the epoch. */
  fetched?: number
}
/** Which worktree: that of chat `task`, or the checkout at `repo`. */
export type GitWhere = { repo: string; task?: string }
/** What one commit changed, or the worktree's uncommitted changes without `sha`; `message`: the whole of it. */
export type GitShown = { sha?: string; message?: string; files?: GitFile[]; diff?: string; error?: string }
/** `undo`: takes back the last commit, which must still be `sha`, keeping its changes; `discard`: drops what isn't
 * committed. */
export type GitAct =
  | { act: 'fetch' | 'pull' | 'push' | 'discard' }
  | { act: 'commit'; message: string }
  | { act: 'undo' | 'revert'; sha: string }

/** An MCP server one of the machine's CLIs has, as its own list reports it: Claude Code checks each one's connection,
 * Codex only knows whether it's signed in. `url`: an HTTP or SSE server's. */
export type McpServer = {
  cli: Cli
  name: string
  url?: string
  status: 'connected' | 'signed-in' | 'needs-auth' | 'failed' | 'unchecked'
}
/** Adds a Claude Code HTTP server at user scope, as plugins install, or removes one of either CLI's. */
export type McpChange = { t: 'mcp.add'; name: string; url: string } | { t: 'mcp.remove'; cli: Cli; name: string }

/** A Claude Code session running in one of the machine's terminals (`key`), as its own session files describe it. */
export type TerminalSession = {
  key: string
  cli: Cli
  name: string
  /** As Claude Code reports it: `busy`, `idle`, … */
  status: string
  sessionId: string
  cwd: string
  /** When its transcript last changed, in ms since the epoch. */
  at?: number
  /** Its subagents and, as `job`s, its background commands: running first, then the ones that just finished. */
  workers: { id: string; description: string; status: 'running' | 'done'; job?: true }[]
  goals?: Goal[]
}

/** One step of an agent's plan, as its own todo tool calls keep it. */
export type Goal = { id: string; text: string; status: 'pending' | 'in_progress' | 'completed' }
const STATUSES = ['pending', 'in_progress', 'completed']
const statusOf = (v: unknown, or: Goal['status']) => (STATUSES.includes(v as string) ? (v as Goal['status']) : or)
type Todo = { name?: string; type?: string; input?: Record<string, unknown> }

/** An agent's goal list after one more of its events (stream-json, or a line of Claude Code's transcript), or
 * undefined when the event leaves it as it was. TodoWrite sends the whole list; TaskCreate and TaskUpdate one task
 * at a time, the created task's id coming back with its result. Codex's plans arrive as TodoWrite. A subagent's
 * list isn't its parent's. */
export function nextGoals(goals: Goal[] = [], e: TaskEvent): Goal[] | undefined {
  if (e.parent_tool_use_id) return
  let next: Goal[] | undefined
  const content = (e.message as { content?: unknown } | undefined)?.content
  for (const { type, name, input = {} } of Array.isArray(content) ? (content as Todo[]) : []) {
    if (type !== 'tool_use') continue
    if (name === 'TodoWrite' && Array.isArray(input.todos))
      next = input.todos.map((t, i) => ({
        id: String(i),
        text: String(t.content),
        status: statusOf(t.status, 'pending'),
      }))
    if (name !== 'TaskUpdate') continue
    const id = String(input.taskId)
    next = (next ?? goals)
      .filter(g => g.id !== id || input.status !== 'deleted')
      .map(g =>
        g.id === id ? { ...g, text: String(input.subject ?? g.text), status: statusOf(input.status, g.status) } : g,
      )
  }
  // TaskGet's result names a task too, so this updates one already there rather than adding it twice.
  const task = ((e.tool_use_result ?? e.toolUseResult) as { task?: Record<string, unknown> } | undefined)?.task
  if (task?.id === undefined || typeof task.subject !== 'string') return next
  const id = String(task.id)
  const old = (next ?? goals).find(g => g.id === id)
  const goal = { id, text: task.subject, status: statusOf(task.status, old?.status ?? 'pending') }
  return old ? (next ?? goals).map(g => (g === old ? goal : g)) : [...(next ?? goals), goal]
}

/** A plan limit window (`5h`, `7d`, …) as the tool last reported it; `resetsAt` in ms since the epoch. */
export type Limit = { window: string; usedPercent: number; resetsAt?: number }

/** Tokens one model used on one local day (`YYYY-MM-DD`). `input` excludes cache reads and writes. */
export type TokenDay = {
  day: string
  model: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** `limits` is absent when the machine has no reading; `limitsAt` is when the tool reported them. */
export type ToolUsage = { limits?: Limit[]; limitsAt?: number; plan?: string; days: TokenDay[] }

/** A machine's Claude Code and Codex usage, from local files only: numbers, never transcript content. */
export type Usage = { claude: ToolUsage; codex: ToolUsage }

/** How a CLI on the machine is signed in, as its own status command reports it. */
export type Account = { method: 'subscription' | 'api-key' | 'other' | 'none'; plan?: string; email?: string }
/** A CLI the machine lacks, or whose status couldn't be read, has no entry. */
export type Accounts = { claude?: Account; codex?: Account }

/** What a terminal may run instead of a shell: the CLIs' own sign-in and sign-out flows, so credentials stay with them;
 * `<cli> mcp login <server>` signs in to one of its MCP servers. */
export type AccountCommand =
  | `${Cli} mcp login ${string}`
  | 'claude auth login'
  | 'claude auth login --console'
  | 'claude auth logout'
  | 'codex login'
  | 'codex login --device-auth'
  | 'codex login --with-api-key'
  | 'codex logout'
  | 'claude /web-setup'
  | 'gh auth login --web'

/** What a chat says when Codex cloud may not read its repository, by which the hub knows it too. */
export const CODEX_GITHUB =
  "Codex cloud can't reach this repository: connect GitHub in Codex (Settings › Cloud) and try again."
/** What a chat or orchestrator is told when its Claude cloud run has nothing to start it. */
export const CLAUDE_TRIGGER =
  "Claude cloud isn't set up: the user can press Set up in Settings › Cloud. Chats a paired computer started or prompted can't use it."
/** The clouds' names. */
export const CLOUDS: Record<Cli, string> = { claude: 'Claude cloud', codex: 'Codex cloud' }
/** Whether each provider's cloud can take work. `claude`: its trigger is set; `codex`: whether its last run reached
 * the repository, unset before one. */
export type Cloud = { claude: boolean; codex?: boolean }
/** Whether a machine's GitHub CLI is signed in, and a repository's `origin` is on GitHub and takes `push`es. */
export type GithubCheck = { gh: 'in' | 'out' | 'missing'; push: boolean }
/** What a machine does by itself to set the cloud up: install a CLI, or try Codex's cloud on a tiny task. */
export type CloudStep = 'gh' | 'claude' | 'codex' | 'verify'
/** How that goes; with neither value it's done. */
export type StepProgress = { progress?: string; error?: string }
/** The URL and token of a Claude scheduled task's API trigger, where `text` has them; an example's placeholder token or
 * a shortened one is too short to count. */
export const triggerIn = (text: string) => ({
  url: /https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_\w+\/fire/.exec(text)?.[0],
  token: /sk-ant-oat[\w-]{20,}/.exec(text)?.[0],
})

/** Interactive CLI terminals. A restored block only attaches to its existing pty. */
export type CloudCommand = {
  cli: Cli
  action: 'start' | 'resume' | 'teleport' | 'attach'
  /** Claude task, session id or URL, or an optional Codex environment id. */
  value?: string
  /** Branch the user agreed to open despite missing commits on origin. */
  confirmed?: string
}
export type TerminalCommand = AccountCommand | CloudCommand

// Both the form and the agent check the arguments. No value may be parsed as a flag.
export function interactiveArgs({ cli, action, value }: CloudCommand) {
  if (value !== undefined && typeof value !== 'string') return
  if (cli === 'codex') {
    if (action === 'resume' && !value) return ['codex', 'resume', '--cloud']
    if (action === 'start' && (!value || /^\w[\w.-]*$/.test(value)))
      return ['codex', '--cloud', ...(value ? ['--env', value] : [])]
  }
  if (cli !== 'claude') return
  if (action === 'start' && value?.trim() && !value.startsWith('-') && !value.includes('\0'))
    return ['claude', '--cloud', value]
  // Claude interprets other arguments as new tasks.
  const id = value?.match(/^(?:https:\/\/claude\.ai\/code\/)?((?:session_|cse_)[\w-]+)(?:\?\S*)?$/)?.[1]
  if (!id) return
  if (action === 'resume') return ['claude', '--cloud', id]
  if (action === 'teleport') return ['claude', '--teleport', id]
}

export type Size = { cols: number; rows: number }

/** Orchestrators are the chats you start; they run workers (and verifiers) as their children. */
export type Role = 'orchestrator' | 'worker' | 'verifier'
/** The coding agent CLI a run uses: its model's. */
export type Cli = 'claude' | 'codex'

/** A headless agent run in its own git worktree on branch `machinefish/<id>`. */
export type Task = {
  id: string
  machineId: string
  repo: string
  prompt: string
  status: 'running' | 'done' | 'failed'
  role: Role
  /** The orchestrator this agent works for; workers may run on a different machine than it. */
  parentId?: string
  /** What the worktree starts from (the branch a verifier checks); the repo's HEAD when unset. Its own branch: the
   * one a bundle from another machine made there, which the worktree takes as it is. */
  ref?: string
  /** The repository on another machine whose checked-out branch the user's chat started from: Merge takes its branch
   * back there. */
  home?: { machineId: string; repo: string }
  /** Claude when unset. */
  cli?: Cli
  /** The model its next run uses (a CATALOG id, or an alias tasks saved before it); the CLI's default when unset. */
  model?: string
  /** Its next run's reasoning effort (one its model takes); the CLI's default when unset. */
  effort?: string
  /** Its next run is served faster for more, where its model takes that. */
  fast?: boolean
  /** A worker whose runs load the user's plugins, connectors and browser too, as every other chat's do. */
  tools?: boolean
  /** Its runs are in the provider's cloud, on its branch as pushed to GitHub; its machine starts and follows them. */
  cloud?: boolean
  /** Unique to this turn, so a returning machine can recognize its final push. */
  cloudRun?: string
  /** Shown before its prompt: the model, for one of two chats comparing models. */
  title?: string
  /** What the user renamed it to, shown instead of its prompt unless empty. */
  name?: string
  /** Removed from the sidebar, until its folder is opened again; its chat and worktree stay. False, not unset, once
   * shown again, as browsers merge a task's changes into what they have. */
  hidden?: boolean
  /** Closed by its orchestrator's `wait`, or by the hub once it's done with: its worktree is gone, but its chat stays,
   * read-only, until that closes, or its orchestrator sends it a follow-up. */
  closed?: boolean
  /** An agent's result its orchestrator hasn't been given yet (by wait, read or a wake), so wait still returns it even
   * once it's closed. */
  unread?: true
  /** An orchestrator whose wake about its agents is held (by the hourly cap or a spent budget), to retry. */
  wakeHeld?: true
  /** The last of its agent's reports (TaskReport) the hub stored, so one resent after a reconnect is dropped. */
  seq?: number
  /** Its latest goal list, which the hub keeps from its events. */
  goals?: Goal[]
  /** What a worker's branch must do, for a reviewer of the other model family to check once it's done; unset once one
   * does, or can't. */
  review?: string
  /** How that went, for its orchestrator. */
  reviewed?: string
  /** The worker whose branch this verifier reviews so; its findings go to that one, not to their orchestrator. */
  reviews?: string
  /** Next steps its agent offers, for the user to add to its backlog. */
  ideas?: Queued[]
  /** The CLI session it was opened from (a PastSession's id): its agent shows that session's transcript instead of
   * starting a run, and its first message resumes it. Or a closed agent's own, which a follow-up resumes. */
  session?: string
  /** The commit a closed agent's deleted branch was at. */
  tip?: string
  /** What its runs used: their tokens, and the USD of the metered ones (an API key; plans and local models add $0). */
  spend?: Spend
  /** Whether a paired computer's view started it, set by the hub unless it fully trusts that computer: it runs
   * sandboxed, without the hub's tools. The hub keeps that computer's key, as only its view may act on the chat
   * without trust (`true`, in a chat started before, is no computer's); its own view and agent get `true`, as do
   * agents that aren't a paired computer's, and other computers' nothing. */
  peer?: true | string
  /** The key of the paired computer whose view started or prompted it (`true`: unknown, or not told): unless that
   * computer is fully trusted, its agents ask before acting on another machine, and it can't use Claude's cloud, clone
   * or use its tools over the DHT. Only the hub and its own browsers are told the key. */
  relayed?: true | string
  /** Messages sent while it ran, which the hub sends one by one as each run ends. */
  queue?: Queued[]
  loop?: Loop
}
/** A message waiting in a chat's queue; `from`: the chat whose agent sent it. */
export type Queued = { id: string; prompt: string; from?: string }
/** A chat's loop: the hub sends it `prompt` again `every` so many ms, or, with none, when its agent asks to be woken
 * (the wake tool), until it has sent `max` `runs` or a week has passed `since` it began. `next`: when the next goes, in
 * ms since the epoch; a self-paced one has none while its run has yet to ask. `paused`: that it waits to be resumed,
 * and why, in words; `failed`: its last run failed, and a second in a row pauses it; `held`: that `next` is when its
 * plan's limits reset. `goals`: of a backlog, a loop that sends each of these once, the next as soon as the chat and
 * its agents are done with the last, which `prompt` then is; `sent`: the run under way is that goal's, and puts it back
 * ahead of the rest unless it succeeds. */
export type Loop = {
  prompt: string
  goals?: Queued[]
  sent?: true
  every?: number
  next?: number
  runs: number
  max: number
  paused?: string
  since: number
  failed?: true
  held?: true
}
/** `last`: what its CLI reported its session had used by its last run, which a resumed run carries on from. */
export type Spend = {
  usd: number
  tokens: number
  /** What its runs cost at API prices, whether an API key paid or not; absent from spends counted before. */
  cost?: number
  last?: { cost?: number; usage?: Record<string, number> }
}
/** One line of Claude Code's `--output-format stream-json`, passed through untouched but for `at` (Codex's events
 * are translated into the same shape), or the hub's `{ type: 'prompt', text, images? }` for each message the user sent
 * (`images`: each attached file's `name`, and the `file` the hub keeps it in if it's an image; `label`: what to call
 * one the hub sent by itself, a loop's run or its agents' reports), or the
 * agent's `{ type: 'partial', text, thinking, tool? }`: the reply, or the named tool's call, being written, which browsers get but the hub keeps only
 * when its run ends first, as an `assistant` event marked `interrupted: true`, or the hub's `{ type: 'cloud', cli }`
 * where a chat needs that provider's cloud set up, and the same with `ready: true` once it is. */
export type TaskEvent = {
  type: string
  /** When the hub received it, in ms since the epoch; absent from events recorded before hubs stamped them. */
  at?: number
  /** Its TaskReport's number, kept so the hub knows what it has after a restart. */
  seq?: number
  [key: string]: unknown
}
/** A task with its events: on the hub, the latest it keeps, and `count`, how many it has had (the index the next one
 * gets); in a browser, the ones it loaded, a page at a time (`task.events`), from the `from`th on, `more` saying whether
 * the hub has older ones. The hub sends browsers none at first, but what they show of a task without them (summary). */
export type TaskState = Task & {
  events: TaskEvent[]
  count?: number
  from?: number
  more?: boolean
  /** When its first and latest events came. */
  first?: number
  last?: number
  /** The model its last run's init event names. */
  ran?: string
  /** While it runs, its latest step, for what it's doing. */
  step?: TaskEvent
}
/** The events that say what a running agent is doing. */
export const STEPS = ['assistant', 'user', 'prompt', 'partial']
/** A task without its events, but for what browsers show of it without them. */
export function summary({ events, ...task }: TaskState): TaskState {
  const step = task.status === 'running' ? events.findLast(e => STEPS.includes(e.type)) : undefined
  const ran = events.findLast(e => e.type === 'system' && e.subtype === 'init')?.model
  return {
    ...task,
    events: [],
    first: events[0]?.at,
    last: events.at(-1)?.at,
    ran: typeof ran === 'string' ? ran : undefined,
    // A tool's result (a screenshot, say) can be large, and only means the agent is thinking again.
    step: step?.type === 'assistant' || step?.type === 'partial' ? step : step && { type: step.type },
  }
}

/** A worktree on a machine. `id`: its chat's for one of machinefish's own, else its path; `size` and how much of it a
 * build or install makes again (`rebuildable`), in bytes; `at`: when it last changed; `changes`: its uncommitted files;
 * `only`: its commits that are on no branch but agents' own and nowhere merged; `running`: an agent works in it; `use`:
 * another program that does; `held`: why it mustn't go (locked, or another hub's chat's); `broken`: why git can't tell
 * what it holds. */
export type Worktree = {
  id: string
  path: string
  repo?: string
  branch?: string
  size: number
  rebuildable: number
  at: number
  changes: number
  only: number
  merged?: boolean
  running?: boolean
  use?: string
  held?: string
  broken?: string
}
/** A machine's disk, what machinefish keeps on it besides worktrees, by plain names, and every worktree, in bytes as
 * of `at`. */
export type Storage = {
  at: number
  total: number
  free: number
  kept: { name: string; size: number }[]
  worktrees: Worktree[]
}
/** A worktree that wasn't freed or removed. */
export type Refused = { id: string; why: string }
/** What to do with worktrees, by id: `free` their rebuildable folders, or `remove` them with the chats they're of,
 * keeping branches that aren't merged unless `discard`; `broken` ones go only if it says so. `safe`: of those, the ones
 * to touch only if this hub made them and nothing is only there, which is all an agent may. */
export type StorageAct = { free?: string[]; remove?: string[]; discard?: boolean; broken?: boolean; safe?: string[] }

const some = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`
/** What keeps a worktree, if anything, and its state in a few words. */
export function worktreeState(w: Worktree, chat?: Task): { is: 'used' | 'held' | 'work' | 'safe'; text: string } {
  if (w.running || chat?.status === 'running') return { is: 'used', text: 'Working now' }
  if (w.use) return { is: 'used', text: `${w.use} runs in it` }
  if (w.held || w.broken) return { is: 'held', text: w.held ?? w.broken ?? '' }
  if (w.changes) return { is: 'work', text: some(w.changes, 'uncommitted change') }
  if (w.only) return { is: 'work', text: `${some(w.only, 'commit')} nowhere else` }
  return { is: 'safe', text: !chat ? 'No chat' : w.merged ? 'Merged' : 'Nothing only here' }
}

/** An orchestrator asking to act on another machine; the user allows it once, always (for that pair, or where it
 * sends code to a paired computer's machine, only from its repository to the repository `repo` there), or not. */
export type Handshake = { id: string; from: string; to: string; taskId: string; action: string; repo?: string }
export type Answer = 'once' | 'always' | 'deny'

/** A machine's Claude setup that agents share: marketplace plugins (`name@marketplace`), marketplaces (name → the
 * source `claude plugin marketplace add` takes), and the user's own skill files (path under ~/.claude/skills →
 * base64). */
export type Config = { plugins: string[]; marketplaces: Record<string, string>; skills: Record<string, string> }

/** `retentionDays`: delete finished chats idle that long; `claudeCleanup`: also set Claude Code's own on every machine;
 * `network`: accept agents from other computers (with the join token), not just this one; `folders`: machine id → the
 * folder the start form begins with there; `resumeClaude` (on unless false): a terminal restored after a restart
 * resumes the Claude session it had; `budgets`: a monthly USD cap per provider on what API keys pay for; `added`:
 * machine id → the folders cloned or opened there, which the sidebar lists before any chat runs in them; `access`:
 * machine id → what its chats may do (sandboxed unless set); `folded`: the sidebar's folded machines (`machine`) and
 * groups (`machine:folder`, `machine:chats`); `limits`: see AGENT_LIMITS. */
export type Settings = {
  retentionDays?: number
  claudeCleanup?: boolean
  network?: boolean
  folders?: Record<string, string>
  added?: Record<string, string[]>
  resumeClaude?: boolean
  model?: string
  budgets?: Spent
  access?: Record<string, ChatAccess>
  folded?: string[]
  /** How many of its events a chat loads at a time, one of CHAT_HISTORY; 200 if unset. */
  history?: number
  limits?: AgentLimits
  /** How much of a plan's limits agents use, in percent; PLAN_CUTOFF if unset. */
  cutoff?: number
}
/** At this much of any window of its limits, orchestrators leave a subscription alone and loops wait for its reset. */
export const PLAN_CUTOFF = 90

/** The most agents that run at once, each with its name and what it means. Unset: AGENTS_DEFAULT, or for a
 * chat's agents on machines, one orchestrator's limit or every online machine's slots if that's more. */
export const AGENT_LIMITS = {
  cloud: ['Cloud agents per chat', 'Claude starts about 30 an hour, whatever you set.'],
  chat: ['Machine agents per chat', "Counts its sub-orchestrators' agents too. Auto fills every online machine."],
  orchestrator: ['Machine agents per orchestrator', 'What one orchestrator runs by itself.'],
} as const
export type AgentLimits = Partial<Record<keyof typeof AGENT_LIMITS, number>>
export const AGENTS_DEFAULT = 16
export const AGENTS_MAX = 100

// Enough to line up the next steps, few and small enough that saving and broadcasting the task stays cheap.
const MAX_QUEUED = 20
const MAX_QUEUE_TEXT = 1e6
export const QUEUE_FULL = 'The queue is full; wait for it to go out or remove some'
/** Whether a chat's queue has room for one more message. */
export const queueFits = (queue: { prompt: string }[], prompt: string) =>
  queue.length < MAX_QUEUED && queue.reduce((n, q) => n + q.prompt.length, prompt.length) <= MAX_QUEUE_TEXT

/** The choices for Settings' `history`, 0 for all of them; a page still stops at about 2 MB. */
export const CHAT_HISTORY = [200, 500, 1000, 2000, 5000, 0]

/** What a machine's chats may do, each level with its name and what it means. A chat a paired computer starts here
 * through sharing is always sandboxed, and a verifier keeps to its checks at every level. */
export const CHAT_ACCESS = {
  sandboxed: ['Sandboxed', 'Commands run in a sandbox, without your own Claude Code settings, plugins or connectors.'],
  tools: [
    'Your tools',
    "Your plugins, MCP servers, connectors and Claude in Chrome load, and commands may run local servers. Secrets stay hidden, but a chat can reach this computer's services, machinefish included, so it isn't a firm boundary.",
  ],
  full: [
    'Full access',
    'No sandbox and no permission checks: chats run with your whole account and every file on this computer.',
  ],
} as const
export type ChatAccess = keyof typeof CHAT_ACCESS

/** USD per provider: what API keys paid this month (plans and local models add nothing), or a cap on it. */
export type Spent = Partial<Record<Provider, number>>

/** Where the start form begins on a machine with no default folder set; its agent creates it on first use. */
export const DEFAULT_FOLDER = '~/machinefish'
/** Where chats outside any project run on a machine: machinefish's own folder, which its agent creates and makes a
 * repository of on first use. */
export const CHATS_FOLDER = '~/.machinefish/chats'
/** A task's folder as one key: tasks started before the form used its agent's answer may name it in full or with a
 * trailing slash. */
export function folderKey(repo: string, home?: string) {
  // A loop, not a regex: a backtracking one is quadratic on a long run of slashes.
  let end = repo.length
  while (end > 1 && repo[end - 1] === '/') end--
  const p = repo.slice(0, end)
  return home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p
}
/** Where a machine clones repositories: beside its default folder, which is a repository of its own. */
export const cloneParent = (folder = DEFAULT_FOLDER) => folder.replace(/\/[^/]*\/?$/, '') || '/'

/** A folder on a machine as its agent found it: the resolved path (home as `~`), the names of the folders in it (not
 * hidden ones, capped) and whether it is inside a git work tree; `empty`: that repository has no commit yet (a task
 * starts a repository, or makes a first commit, for its worktree to branch from); `root`: its work tree's top level,
 * when the folder is below it, since a task's worktree is of the whole repository. */
export type Folder = { path: string; dirs: string[]; git: boolean; empty?: boolean; root?: string }

/** A Claude Code or Codex session on a machine, found from the CLI's own transcripts: `title` is its own (Claude's)
 * or else its first prompt, `cwd` the folder it ran in (home as `~`), `at` when it last changed, in ms since the epoch. */
export type PastSession = { cli: Cli; id: string; cwd: string; title: string; at: number }

/** The repository `git clone` fetches for what the user typed: an https or ssh URL, scp-like `user@host:path`, or
 * GitHub's `owner/repo`; and the folder it makes. Every part starts with a letter or digit, so none can pass as a flag
 * or name another transport; credentials in the URL aren't accepted. */
export function cloneTarget(typed: string) {
  const s = typed.trim()
  // A user only for ssh, where it names the account; in an https URL it would be a credential.
  const url = /^\w[\w.-]*\/\w[\w.-]*$/.test(s)
    ? `https://github.com/${s}`
    : /^(https:\/\/|ssh:\/\/(\w[\w.-]*@)?)\w[\w.-]*(:\d+)?\/[\w~][\w./~+-]*$/.test(s) ||
        /^\w[\w.-]*@\w[\w.-]*:[\w~/][\w./~+-]*$/.test(s)
      ? s
      : undefined
  const name = url && /(\w[\w.-]*?)(\.git)?\/*$/.exec(url)?.[1]
  return url && name ? { url, name } : undefined
}
/** The owner/name a repository's URL ends in, the same however it was cloned, and never credentials it may carry. */
export const originOf = (url: string) =>
  url
    .replace(/[?#].*$/, '')
    .replace(/(\.git)?\/?$/, '')
    .split(/[:/@]/)
    .slice(-2)
    .join('/')

/** What another computer needs to join: the token its agent sends, and this hub's port and IPv4 addresses. */
export type Join = { token: string; port: number; addresses: string[] }

/** What a computer that joined a hub with an access code may do there: view it (`read`), lend it this computer
 * (`share`: the hub runs terminals and agents on it), or both; `trust`: both, and it may use all of the hub's chats
 * as its user would, given only by the hub's user, never asked for. */
export type Permission = 'read' | 'share' | 'both' | 'trust'
export const PERMISSIONS: Record<Permission, string> = {
  read: 'Read',
  share: 'Read & share',
  both: 'Read & share',
  trust: 'Full trust',
}
/** A computer paired with this hub, or a hub this computer joined, by its public key (hex); `error`: why this
 * computer can't reach that hub now. */
export type Peer = { key: string; name: string; permission: Permission; error?: string }
/** A computer on the local network with Add machine open, by its public key (hex). */
export type Nearby = { key: string; name: string }
/** A computer asking to pair with this one, and the check number both show. */
export type Pairing = { id: string; name: string; check: string }

/** A run's event or end, numbered per task by its agent, which keeps it until the hub acknowledges it (`task.acked`)
 * and resends it on reconnecting, so the hub gets each at least once and in order. Partial replies, which the hub
 * doesn't keep, are neither numbered nor resent. */
export type TaskReport =
  | { t: 'task.event'; id: string; event: TaskEvent; seq?: number }
  | { t: 'task.exit'; id: string; ok: boolean; seq?: number }

/** An agent sharing its computer with a joined hub → the hub that runs it, which shows the chats it runs while their
 * own hub is away: whether that hub is connected (`machine`: this one, as it's known there), each chat's task as it
 * changes (`peer` only on one without a key to its hub's tools), its events while that hub is away, and its closing. */
export type SharedMessage =
  | { t: 'hub'; machine?: MachineInfo }
  | { t: 'task'; task: Task }
  | { t: 'task.event'; id: string; event: TaskEvent }
  | { t: 'task.closed'; id: string }
/** What that hub's user asks of such a chat meanwhile, where its own hub would let their view; a message to queue
 * goes as `task.send` too. */
export type CarryOn = Extract<ClientRequest, { t: 'task.send' | 'task.unqueue' | 'task.stop' }>

/** Agent → hub. */
/** How a chat's move went, or `moving` while it still is (see the move_to_repo tool). */
export type Moved = { id: string; repo?: string; error?: string; moving?: true }

/** A `task.steer` its run could no longer take, as it was ending or gone, for the hub to queue instead; `key` names it
 * until the hub acknowledges it (`task.unsteered`), however often it's resent. `relayed`: a message its computer's
 * user sent the chat there while the hub was away, which counts as one from that computer's view. */
export type Bounced = { key: string; id: string; prompt: string; relayed?: true }

export type AgentMessage =
  /** `outbox`: the reports the hub hasn't acknowledged, which it handles first; `running`: ids of the tasks this agent
   * is still running, so the hub can fail the ones that then still run there, which the agent lost; `bounced`: the
   * `task.steer`s it sent back that the hub hasn't acknowledged. */
  | {
      t: 'hello'
      machine: MachineInfo
      running: string[]
      outbox: TaskReport[]
      moves?: Moved[]
      bounced?: Bounced[]
    }
  | ({ t: 'stats' } & Stats)
  | { t: 'term.exit'; stream: number; error?: string; unpushed?: string }
  | TaskReport
  /** `kept`: its branch stayed because it isn't merged yet (or cleaning up failed, with `error`). */
  | { t: 'task.closed'; id: string; kept: boolean; error?: string; session?: string; tip?: string }
  /** How `task.move` went: the repository the chat's worktree is in now (home as `~`), moved or not, and any error. */
  | { t: 'task.moved'; id: string; repo?: string; error?: string }
  | ({ t: 'task.steer' } & Bounced)
  /** Asks the hub, which alone has the trigger, to start a Claude cloud session on `text` for a chat's run. */
  | { t: 'cloud.fire'; id: string; text: string }
  | ({ t: 'cloud.check'; id: number } & GithubCheck)
  | ({ t: 'cloud.step'; id: number } & StepProgress)
  /** The machine's task branches, on connecting and after anything that may change them. */
  | { t: 'branches'; branches: Branch[]; repos?: Repo[] }
  /** Answers a `git.have` with `have`, the repository's `root` and `origin` (see Repo; neither for a folder that
   * isn't one), the `url` it can be cloned from and the commit its `ref` names there as `sha`; a `git.bundle` with the
   * bundle as base64 `data`, a chunk at a time (none when `have` has it all, or it's `dry`), then the commit sent as
   * `sha` and the bundle's `size` in bytes; a `git.chunk` that names a branch with nothing, once it's made. Or, any of
   * them, with why not as `error`. `id` is the hub's, as for `folder`. */
  | {
      t: 'git'
      id: number
      have?: string[]
      root?: string
      origin?: string
      url?: string
      data?: string
      sha?: string
      size?: number
      error?: string
    }
  /** Answers `run`: the command's exit code and last output, or why it didn't run; `id` is the hub's. */
  | { t: 'run'; id: number; code?: number; output?: string; error?: string }
  /** How merging or deleting a branch went, for the user. */
  | { t: 'notice'; text: string }
  | { t: 'task.diff'; id: string; diff: string; error?: string }
  | { t: 'config'; config: Config }
  | ({ t: 'plugin.result' } & PluginInstall & { error?: string })
  | { t: 'usage'; usage: Usage }
  /** Sent with what the machine has to run models with, which sign-ins change too. */
  | { t: 'accounts'; accounts: Accounts; runtimes: Runtimes }
  | { t: 'plugins.directory'; plugins: DirectoryEntry[] }
  /** On connecting, when asked, and after a change or sign-in; `error`: why the change failed. */
  | { t: 'mcp'; mcp: McpServer[]; error?: string }
  /** Sent when they change and on connecting. */
  | { t: 'terminal.sessions'; sessions: TerminalSession[] }
  /** Each open shell's key to the hub's tools, by its key; sent on connecting and as shells open and close. */
  | { t: 'terminal.tokens'; tokens: Record<string, string> }
  /** Absent `folder`: there's no folder at that path. */
  | { t: 'folder'; id: number; folder?: Folder }
  /** The image file asked for, base64-encoded; absent `data`: it isn't one the chat may show. */
  | { t: 'image'; id: number; data?: string }
  /** The files in the task's worktree, tracked or not ignored; absent: there's no worktree. */
  | { t: 'files'; id: number; files?: string[] }
  /** More of what a `session.watch` follows, as chat events; a background command's output comes whole each time, as
   * one `{ type: 'output', text }`. */
  | { t: 'session.events'; id: number; events: TaskEvent[] }
  /** Its newest sessions, answering `sessions.list`. */
  | { t: 'sessions.list'; id: number; sessions: PastSession[] }
  /** Answers `storage`, measured after what it asked. */
  | { t: 'storage'; id: number; storage?: Storage; refused?: Refused[]; error?: string }
  /** How a clone goes: git's latest progress line, then the new folder (`path`, home as `~`) or why it failed. */
  | { t: 'repo.clone'; id: number; progress?: string; path?: string; error?: string }
  /** The ports listening, answering `ports` or, after it, `port.stop`, with why that failed. */
  | { t: 'ports'; id: number; ports: Port[]; error?: string }
  /** Answers `git.view`: `key` names this `state`, which is left out when the asker has it already. */
  | { t: 'git.view'; id: number; key?: string; state?: GitState; error?: string }
  | ({ t: 'git.show'; id: number } & GitShown)
  /** Answers `git.do`: what it did, or why it couldn't. */
  | { t: 'git.do'; id: number; done?: string; error?: string }
  | PipeMessage

/** A plugin the machine's marketplaces offer: `name@marketplace`, a short description, installs where known, and
 * whether it provides MCP servers or skills, where known. */
export type DirectoryEntry = { id: string; description: string; installs?: number; mcp?: true; skills?: true }

/** A plugin to install: user scope, or project scope in `repo` (a folder on that machine) when set. */
export type PluginInstall = { plugin: string; repo?: string }

/** Hub → agent. Stream ids are assigned by the hub and unique across machines. */
export type HubMessage =
  /** `key` names the shell: opening an existing key reattaches to it (replaying its scrollback). */
  | ({ t: 'term.open'; stream: number; key: string; cwd?: string; command?: TerminalCommand } & Size)
  | ({ t: 'term.resize'; stream: number } & Size)
  /** Detaches the stream; the shell keeps running until `term.kill`. */
  | { t: 'term.close'; stream: number }
  | { t: 'term.kill'; key: string }
  /** `token` lets an orchestrator call the hub's MCP tools as itself; `trigger`: the hub would answer its
   * `cloud.fire`; `hub`: the hub's own id, which marks its agents' worktrees for its `sweep`. */
  | { t: 'task.start'; task: Task; token?: string; trigger?: boolean; hub?: string }
  | { t: 'task.follow'; task: Task; completed?: boolean }
  | { t: 'task.diff'; id: string }
  | { t: 'task.pr'; task: Task }
  | { t: 'task.send'; task: Task; prompt: string; token?: string; trigger?: boolean; images?: Image[]; hub?: string }
  /** Answers `cloud.fire`: the new session's `url`, if Claude told it, or why there's none. */
  | { t: 'cloud.fired'; id: string; url?: string; error?: string }
  /** Checks what cloud runs need of the machine, its accounts too; `id` is the hub's, as for `folder`. */
  | { t: 'cloud.check'; id: number; repo?: string }
  /** An orchestrator's shell command, run only where chats have full access; `timeout`: in seconds. */
  | { t: 'run'; id: number; command: string; cwd: string; timeout: number }
  /** `repo`: the one to verify Codex with. */
  | { t: 'cloud.step'; id: number; step: CloudStep; repo?: string }
  /** A task as it now is, to the agent that ran it: while the hub is away, that sends its queue as each run ends,
   * telling each message as a `prompt` event that carries its id as `key`. */
  | { t: 'task'; task: Task }
  /** A message for a running Claude run to read now; `text`: as the user typed it, for the chat, whose `prompt` event
   * carries `key`, as a `task.steer` back does when the run can't take it. */
  | { t: 'task.steer'; key: string; id: string; prompt: string; text: string }
  | { t: 'task.unsteered'; key: string }
  | { t: 'task.stop'; id: string }
  /** Per task, the number of the last report the hub stored: the agent drops its reports up to it. `all`: the answer
   * to its hello, listing every task of the machine the hub has, so the agent drops the reports of any other. */
  | { t: 'task.acked'; seqs: Record<string, number>; all?: true }
  /** Removes its worktree, and its branch once merged into the repo's HEAD or its parent's branch; `discard`: the
   * worktree's changes and the branch go, merged or not. */
  | { t: 'task.close'; task: Task; discard?: true }
  /** On connecting: removes the worktrees marked as this `hub`'s agents' that aren't of its `open` tasks. */
  | { t: 'sweep'; hub: string; open: string[] }
  /** Moves a chat's worktree into the repository at `repo`, or one it clones (see cloneTarget) into `parent`. */
  | { t: 'task.move'; task: Task; repo: string; parent: string }
  /** Acknowledges a move's result, which the agent otherwise sends again with its next hello. */
  | { t: 'task.moved'; id: string }
  /** Merges a branch into the branch its repository has checked out, committing its worktree's changes (as `prompt`)
   * first; never forced, and not over uncommitted changes there. */
  | { t: 'branch.merge'; repo: string; id: string; prompt?: string }
  /** Deletes a branch with its worktree, if any, merged or not. */
  | { t: 'branch.delete'; repo: string; id: string }
  /** Everything any machine has; agents add what they lack. */
  | { t: 'config'; config: Config }
  | ({ t: 'plugin.install' } & PluginInstall)
  | { t: 'plugins.directory' }
  | McpChange
  | { t: 'mcp.list' }
  | { t: 'settings'; settings: Settings }
  /** Looks at a folder for the start form; `id` is the hub's, to route the answer. */
  | { t: 'folder'; id: number; path: string }
  /** An image file in the task's worktree or images folder that its chat shows; `id` is the hub's, as for `folder`. */
  | { t: 'image'; id: number; task: string; path: string }
  /** The files in the task's worktree, for its chat's @ menu; `id` is the hub's, as for `folder`. */
  | { t: 'files'; id: number; task: string }
  /** Follows a terminal session's transcript, or one of its `workers`' (a subagent's transcript, a job's output), until
   * `session.unwatch`; `id` is the hub's, as for `folder`. */
  | { t: 'session.watch'; id: number; key: string; worker?: string }
  | { t: 'session.unwatch'; id: number }
  /** Types `text` into the session's terminal, after pasting each image's path, and presses Enter. */
  | { t: 'session.send'; key: string; text: string; images?: Image[] }
  /** Answers the AskUserQuestion call (`id`, its tool_use id) the session waits on, by keys (see questionKeys). */
  | { t: 'session.answer'; key: string; id: string; answers: Answers }
  /** Lists the machine's Claude Code and Codex sessions; `id` is the hub's, as for `folder`. */
  | { t: 'sessions.list'; id: number }
  /** Measures the machine's storage, after removing what it names, whose chats the hub has closed; or only tells which
   * of the chats in `check` have a worktree that closing them for that couldn't remove. `id` is the hub's, as for
   * `folder`. */
  | ({ t: 'storage'; id: number; check?: string[] } & StorageAct)
  /** Clones `url` (as typed; see cloneTarget) into a new folder in `parent`; `id` is the hub's, as for `folder`. */
  | { t: 'repo.clone'; id: number; url: string; parent: string }
  /** Lists the ports listening; `id` is the hub's, as for `folder`. */
  | { t: 'ports'; id: number }
  /** What tells the repository at `repo`, the commits it has at its branches' tips (what a bundle for it can leave
   * out) and the one `ref` names there. */
  | { t: 'git.have'; id: number; repo: string; ref?: string }
  /** Bundles `ref` of the repository at `repo`, without what `have` leads to, for another machine; `dry`: only to
   * tell its size. An agent makes one bundle at a time, and takes one at a time. */
  | { t: 'git.bundle'; id: number; repo: string; ref: string; have: string[]; dry?: true }
  /** A bundle from another machine, a chunk at a time; the last names the repository to take it and the task whose
   * branch `machinefish/<branch>` it becomes there, at commit `sha`. */
  | { t: 'git.chunk'; id: number; data: string; repo?: string; branch?: string; sha?: string }
  /** For the Git drawer; `id` is the hub's, as for `folder`, `key` the state the asker has. */
  | ({ t: 'git.view'; id: number; limit: number; key?: string } & GitWhere)
  | ({ t: 'git.show'; id: number; sha?: string } & GitWhere)
  | ({ t: 'git.do'; id: number; act: GitAct } & GitWhere)
  /** Stops the process listening on `port` (SIGTERM, then SIGKILL), unless it's machinefish's own. */
  | { t: 'port.stop'; id: number; pid: number; port: number }
  /** Connects to `port` on the machine's own localhost, carried as `stream`. */
  | { t: 'port.connect'; stream: number; port: number }
  | PipeMessage

/** Browser → hub. */
/** A file pasted or dropped into a chat (an image or any other), base64-encoded. */
export type Image = { name: string; data: string }
/** A message's files as a hub takes them: as many as the chat attaches (5, of up to 10 MB each); anything else is
 * left out. */
export const images = (list: unknown): Image[] =>
  Array.isArray(list)
    ? list
        .filter((i): i is Image => typeof i?.name === 'string' && typeof i?.data === 'string' && i.data.length < 14e6)
        .slice(0, 5)
        .map(({ name, data }) => ({ name: name.slice(0, 100), data }))
    : []

/** The page a phone keeps, which finds its computer wherever that's reached now: site/phone. */
export const PHONE_SITE = 'https://deeredge.github.io/machinefish/phone/'
/** The user's phones' access to this hub, from `anywhere` or over their Tailscale network, as Settings shows it.
 * `starting`: its public address isn't there yet; `tailscale`: why that can't be used; `error`: what went wrong,
 * `enable`: where to allow what it needs; `code`: what pairs one phone, until it `expires`; `asking`: the phone that used
 * it, waiting to be allowed, and the number it shows; `seen`: when a phone last connected. Times are in ms since the
 * epoch. */
export type PhoneAccess = {
  on: boolean
  way: 'anywhere' | 'tailscale'
  starting?: boolean
  asking?: { name: string; check: string }
  tailscale?: 'missing' | 'stopped'
  error?: string
  enable?: string
  code?: { link: string; expires: number }
  phones: { id: string; name: string; added: number; seen?: number }[]
}

/** One of the user's orchestrators, as another's tools list it: its `machine`, its `task` in a line and how many
 * messages are `queued` there. */
export type Orchestrator = Pick<Task, 'id' | 'repo' | 'status'> & { machine: string; task: string; queued?: number }

/** When a chat gets an agent's message: between its run's steps if it can, once that ends, or now, ending it. */
export const WHEN = ['now', 'queue', 'interrupt'] as const
/** `withdraw`: takes back what the sender still has queued there first. */
export type Sending = { when?: (typeof WHEN)[number]; withdraw?: boolean }

export type ClientRequest =
  /** `cwd` may be a task's worktree or, for a cloud command, its GitHub repository. */
  | ({ t: 'term.open'; ref: string; machineId: string; key: string; cwd?: string; command?: TerminalCommand } & Size)
  | ({ t: 'term.resize'; stream: number } & Size)
  | { t: 'term.close'; stream: number }
  | { t: 'term.kill'; machineId: string; key: string }
  | {
      t: 'task.start'
      machineId: string
      repo: string
      prompt: string
      parentId?: string
      model?: string
      effort?: string
      fast?: boolean
      cloud?: boolean
      title?: string
      /** What its worktree starts from: a fork starts from its chat's branch. */
      ref?: string
    }
  | { t: 'request.answer'; id: string; answer: Answer }
  | { t: 'task.diff'; id: string }
  | { t: 'task.pr'; id: string }
  | { t: 'task.send'; id: string; prompt: string; images?: Image[] }
  /** A message for the chat's next run, or now if it has finished; `task.unqueue` takes one back, by its id. */
  | { t: 'task.queue'; id: string; prompt: string }
  /** A message for a running Claude chat to read between its steps, or else as `task.queue`. */
  | { t: 'task.steer'; id: string; prompt: string }
  | { t: 'task.unqueue'; id: string; item: string }
  /** Starts the chat's loop, whose first run goes now, `every` so many ms after (a minute at least) or self-paced; or
   * with `paused` pauses or resumes the one it has; or with neither ends it. */
  | { t: 'task.loop'; id: string; loop?: Pick<Loop, 'prompt' | 'every'>; paused?: boolean }
  /** Adds goals to the chat's backlog, which starts it; `drop`: takes one, or an idea, off by its id. */
  | { t: 'task.backlog'; id: string; add?: string[]; drop?: string }
  /** `own`: only the chat's run, so its queue goes next while the agents it started keep working. */
  | { t: 'task.stop'; id: string; own?: boolean }
  /** Closes a finished task and the agents it started, once none of them runs. */
  | { t: 'task.close'; id: string }
  /** Names a task; an empty name shows its prompt again. */
  | { t: 'task.rename'; id: string; name: string }
  /** Removes a task that isn't running from the sidebar (`hidden`), or with `show`, puts it back. */
  | { t: 'task.hide'; id: string; show?: true }
  /** One of the machine's `branches`; deleting an open top-level task's discards the task with it. */
  | { t: 'branch.merge'; machineId: string; repo: string; id: string }
  | { t: 'branch.delete'; machineId: string; repo: string; id: string }
  /** Removes an offline machine and its tasks from the hub. */
  | { t: 'machine.forget'; id: string }
  /** Picks the model (one on the task's CLI), effort and speed for its next run; unset goes back to the default. */
  | { t: 'task.model'; id: string; model?: string; effort?: string; fast?: boolean }
  /** On `machineId`, or on every online machine when unset; `repo` needs a machine. */
  | ({ t: 'plugin.install'; machineId?: string } & PluginInstall)
  /** Every plugin in the marketplaces, for search; fetched from one machine once, then cached by the hub. */
  | { t: 'plugins.directory' }
  | (McpChange & { machineId: string })
  /** Every machine lists its MCP servers again. */
  | { t: 'mcp.list' }
  | { t: 'settings'; settings: Settings }
  /** Folds or unfolds one sidebar key in `folded`: the one setting a fully trusted computer's view may change, to keep
   * its sidebar's in step. */
  | { t: 'folded'; key: string; folded: boolean }
  /** Answered with `cloud`, as is saving Claude's trigger (a `token` alone keeps the URL), or with neither value
   * removing it. */
  | { t: 'cloud' }
  | { t: 'cloud.trigger'; url?: string; token?: string }
  /** Answered with `cloud.check` to this browser only. */
  | { t: 'cloud.check'; machineId: string; repo?: string }
  /** Answered with `cloud.step` to this browser only, as it goes and once it ends. */
  | { t: 'cloud.step'; machineId: string; step: CloudStep; repo?: string }
  | { t: 'join' }
  /** Answered with `phone`, as are the rest: turning phone access on or off, a new pairing code, allowing the phone
   * that used it, unpairing one. */
  | { t: 'phone' }
  | { t: 'phone.turn'; on: boolean; way?: PhoneAccess['way'] }
  | { t: 'phone.answer'; check: string; allow: boolean }
  | { t: 'phone.code' }
  | { t: 'phone.remove'; id: string }
  /** From a fully trusted computer's hub, for its orchestrators: this hub's, after sending one a `message`. */
  | { t: 'orchestrators'; message?: { id: string; prompt: string; from?: string } & Sending }
  /** The computers paired with this hub and the hubs it joined; answered with `peers`. */
  | { t: 'peers' }
  /** A new access code, for one computer to join within 10 minutes; answered with `code`. */
  | { t: 'code' }
  /** Shows this computer to the nearby ones that show themselves, and lists them in `peers`, while `on`. */
  | { t: 'nearby'; on: boolean }
  /** Asks a nearby computer to pair; answered with `network.join`. */
  | { t: 'network.pair'; key: string }
  /** Allows a computer's pairing here, or not; or confirms (or cancels) one this computer asked for. */
  | { t: 'pairing.answer'; id: string; allow: boolean }
  /** Changes what a paired computer may do; no `permission` revokes it. */
  | { t: 'peer'; key: string; permission?: Permission }
  /** Joins the hub an access code is from; answered with `network.join`. */
  | { t: 'network.join'; code: string; permission: Permission }
  | { t: 'network.leave'; key: string }
  /** Checks a folder on a machine and lists its subfolders; answered with `folder` to this browser only. */
  | { t: 'folder'; machineId: string; path: string }
  /** An image a task's chat shows: a file in its worktree or images folder, or (`sent`) one the hub kept from a
   * prompt, as its event's `images` name it. Answered with `image` to this browser only. */
  | { t: 'image'; id: string; path: string; sent?: boolean }
  /** The files in a task's worktree, for its chat's @ menu; answered with `files` to this browser only. */
  | { t: 'files'; id: string }
  /** Shows a terminal session (`key`) or one of its workers as a chat, answered with `session.events` to this browser
   * only; watching the same `ref` again starts over. Nothing of it is kept on the hub. */
  | { t: 'session.watch'; ref: string; machineId: string; key: string; worker?: string }
  | { t: 'session.unwatch'; ref: string }
  | { t: 'session.send'; machineId: string; key: string; text: string; images?: Image[] }
  | { t: 'session.answer'; machineId: string; key: string; id: string; answers: Answers }
  /** A page of a task's events: its latest, or those just before the `before`th; answered with `task.events` to this
   * browser only. */
  | { t: 'task.events'; id: string; before?: number }
  /** Looks for `q` in what was said in the task chats the hub has; answered with `search` to this browser only. */
  | { t: 'search'; q: string }
  /** Every online machine's past CLI sessions, answered per machine with `sessions.list` to this browser only. */
  | { t: 'sessions.list' }
  /** Measures a machine's storage, after removing what it names; answered with `storage` to this browser only. */
  | ({ t: 'storage'; machineId: string } & StorageAct)
  /** Opens one of them as a chat on its machine, in the folder it ran in. */
  | { t: 'session.import'; machineId: string; cli: Cli; session: string; repo: string; title: string }
  /** Answered with `repo.clone` to this browser only; the new folder is added to the machine's `added`. */
  | { t: 'repo.clone'; machineId: string; url: string; parent: string }
  /** Adds a folder to the machine's `added`, and shows the chats removed from the sidebar there again. */
  | { t: 'folder.add'; machineId: string; path: string }
  /** Removes a folder from the machine's `added`, and the chats there that aren't running from the sidebar. */
  | { t: 'folder.remove'; machineId: string; path: string }
  /** Removes an ended terminal session from the machine's `history`. */
  | { t: 'session.forget'; machineId: string; id: string }
  /** Answered with `ports` to this browser only. */
  | { t: 'ports'; machineId: string }
  /** Each answered with the same name, to this browser only. `limit`: how many commits (200 unless given); `key`: the
   * state it has, so an unchanged one isn't sent again. */
  | ({ t: 'git.view'; machineId: string; limit?: number; key?: string } & GitWhere)
  | ({ t: 'git.show'; machineId: string; sha?: string } & GitWhere)
  | ({ t: 'git.do'; machineId: string; act: GitAct } & GitWhere)
  | { t: 'port.stop'; machineId: string; pid: number; port: number }
  /** Makes a server on another machine's localhost one on this computer's, answered with `port.opened`. `network`: the
   * joined hub whose machine it is; `exact`: only by the same number, saying nothing if that's taken. */
  | { t: 'port.open'; machineId: string; port: number; network?: string; exact?: boolean }

/** Hub → browser. */
export type ClientMessage =
  | { t: 'snapshot'; machines: MachineState[]; tasks: TaskState[]; requests: Handshake[]; settings: Settings }
  | { t: 'settings'; settings: Settings }
  /** On connecting and as it grows. */
  | { t: 'spent'; spent: Spent }
  | ({ t: 'join' } & Join)
  /** `outcome`: what became of the message; `error`: why it wasn't delivered. */
  | { t: 'orchestrators'; list: Orchestrator[]; outcome?: string; error?: string }
  /** Only to this computer's own windows. */
  | ({ t: 'phone' } & PhoneAccess)
  /** `error`: why the trigger wasn't saved. */
  | ({ t: 'cloud'; error?: string } & Cloud)
  | ({ t: 'cloud.check'; machineId: string; repo?: string } & GithubCheck)
  | ({ t: 'cloud.step'; machineId: string; step: CloudStep } & StepProgress)
  /** `self`: this hub's own public key (hex), which its machines go by in other hubs' sidebars. */
  | { t: 'peers'; peers: Peer[]; networks: Peer[]; nearby: Nearby[]; pairing: Pairing[]; self?: string }
  /** `expires`: in ms since the epoch. */
  | { t: 'code'; code: string; expires: number }
  /** `error`: why joining failed; `waiting`: both computers show `check`, for the user here to confirm (by its `id`)
   * while the hub asks its user. */
  | { t: 'network.join'; error?: string; waiting?: Pairing }
  | { t: 'tasks.removed'; ids: string[] }
  /** Something to tell the user that no chat can show, such as how closing a top-level task went. */
  | { t: 'notice'; text: string }
  | { t: 'requests'; requests: Handshake[] }
  | { t: 'machine'; machine: MachineState }
  | { t: 'machine.removed'; id: string }
  | { t: 'term.opened'; ref: string; stream: number }
  /** `lost`: the machine went away, but the shell may still be there to reattach to. */
  | { t: 'term.exit'; stream: number; error?: string; unpushed?: string; lost?: boolean }
  | { t: 'task'; task: Task }
  /** `n`: its index among the task's events; none for a partial reply, which the hub doesn't keep. */
  | { t: 'task.event'; id: string; event: TaskEvent; n?: number }
  /** A page of a task's events, the first of them its `from`th; `more`: the hub has older ones. */
  | { t: 'task.events'; id: string; from: number; events: TaskEvent[]; more: boolean }
  | { t: 'task.diff'; id: string; diff: string; error?: string }
  /** One machine finished (or couldn't start) an install. */
  | ({ t: 'plugin.result'; machineId: string } & PluginInstall & { error?: string })
  | { t: 'plugins.directory'; plugins: DirectoryEntry[] }
  /** `path` as asked; no `folder` when there's none there. */
  | { t: 'folder'; machineId: string; path: string; folder?: Folder }
  /** As asked, with the image base64-encoded; no `data` when there's none to show. */
  | { t: 'image'; id: string; path: string; sent?: boolean; data?: string }
  | { t: 'files'; id: string; files: string[] }
  | { t: 'session.events'; ref: string; events: TaskEvent[] }
  /** The task chats that mention `q`, most recently active first, with a bit of the latest message that does. */
  | { t: 'search'; q: string; hits: { id: string; snippet: string }[] }
  | { t: 'sessions.list'; machineId: string; sessions: PastSession[] }
  /** `more`: as last measured, with a new measurement on its way. */
  | { t: 'storage'; machineId: string; storage?: Storage; more?: true; refused?: Refused[]; error?: string }
  /** `url` as asked. */
  | { t: 'repo.clone'; machineId: string; url: string; progress?: string; path?: string; error?: string }
  /** `host`: where this browser reaches the machine's servers, if it can (`localhost` for the hub's own computer). */
  | { t: 'ports'; machineId: string; ports: Port[]; error?: string; host?: string }
  /** No `state`: it's still the one `key` names. */
  | ({ t: 'git.view'; machineId: string; key?: string; state?: GitState; error?: string } & GitWhere)
  | ({ t: 'git.show'; machineId: string } & GitWhere & GitShown)
  | ({ t: 'git.do'; machineId: string; act: GitAct['act']; done?: string; error?: string } & GitWhere)
  /** `at`: the port on this computer that reaches it. */
  | { t: 'port.opened'; machineId: string; port: number; network?: string; at?: number; error?: string }

/** Per question of an AskUserQuestion call, the number of the option picked, or of each picked where it takes several. */
export type Answers = (number | number[])[]
/** The keys that give `answers` to Claude Code's question prompt in a terminal, as tried with its version 2.1: a
 * question's option number, which moves on by itself, or where it takes several each one's (toggling it) and then →;
 * Enter submits, but for a lone question of one choice, which its number answers. Undefined for anything but the
 * tool's 1–4 questions of 2–4 options, and given the `questions` asked, for anything but an answer of each one's kind
 * among its options: a number past them picks its "Other", whose text the keys after it would fill in. */
export function questionKeys(answers: unknown, questions?: { multiSelect?: unknown; options?: unknown }[]) {
  const count = (i: number) => (!questions ? 4 : Array.isArray(questions[i]?.options) ? questions[i].options.length : 0)
  const option = (i: number) => (n: unknown) => Number.isInteger(n) && Number(n) >= 1 && Number(n) <= count(i)
  const valid = (a: unknown, i: number) =>
    (!questions || Array.isArray(a) === !!questions[i]?.multiSelect) &&
    (Array.isArray(a) ? a.length > 0 && new Set(a).size === a.length && a.every(option(i)) : option(i)(a))
  if (!Array.isArray(answers) || !answers.length || answers.length > 4 || !answers.every(valid)) return
  if (questions && answers.length !== questions.length) return
  const keys = answers.flatMap(a => (Array.isArray(a) ? [...a.map(String), '\x1b[C'] : [String(a)]))
  return answers.length === 1 && !Array.isArray(answers[0]) ? keys : [...keys, '\r']
}

/** `name@marketplace`: letters, digits, `.`, `_`, `-`, starting with a letter or digit, so it can't pass as a flag. */
export const PLUGIN_ID = /^\w[\w.-]*@\w[\w.-]*$/
/** An MCP server name machinefish adds or removes, which can't pass as a flag either. */
export const MCP_NAME = /^\w[\w.-]*$/

// The installed app's hub listens on 7070; `pnpm dev` defaults to 7071 so the source runs beside it, and
// MACHINEFISH_PORT picks any other.
const env = globalThis.process?.env
export const HUB_PORT = Number(env?.MACHINEFISH_PORT) || (env?.npm_lifecycle_event === 'dev' ? 7071 : 7070)

// Terminal bytes travel as binary frames: a 4-byte big-endian stream id, then the payload.
// The hub routes on the id alone and never decodes the payload.
export function frame(stream: number, data: Uint8Array) {
  const out = new Uint8Array(4 + data.length)
  new DataView(out.buffer).setUint32(0, stream)
  out.set(data, 4)
  return out
}

export function unframe(buf: Uint8Array) {
  return { stream: new DataView(buf.buffer, buf.byteOffset).getUint32(0), data: buf.subarray(4) }
}
