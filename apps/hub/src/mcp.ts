import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  AGENTS_DEFAULT,
  type AgentLimits,
  CATALOG,
  CLI_NAMES,
  type Cli,
  type Cloud,
  cloneTarget,
  cloudless,
  costBasis,
  EFFORTS,
  findModel,
  folderKey,
  type Limit,
  type MachineState,
  type Model,
  type Orchestrator,
  PROVIDERS,
  type Provider,
  type Refused,
  type Repo,
  type Role,
  type Sending,
  type Storage,
  type StorageAct,
  type Task,
  type TaskState,
  unavailable,
  WHEN,
  worktreeState,
} from '@machinefish/protocol'
import { trusted } from './p2p.ts'

/** What the tools need from the hub. */
export type Hub = {
  machines: Map<string, MachineState>
  tasks: Map<string, TaskState>
  /** Whether each provider's cloud can take work from `caller`. */
  cloud: (caller: Task) => Cloud
  /** Offers the user to set up a provider's cloud in the caller's chat; returns what to tell the caller. */
  askCloud: (caller: Task, cli: Cli) => string
  start: (fields: StartFields) => Task | undefined
  send: (task: TaskState, prompt: string) => boolean
  /** Gives a chat a message from another's agent as that asked; returns what became of it. */
  pass: (task: TaskState, prompt: string, sending: Sending, from: string) => string
  stop: (task: TaskState) => void
  /** Closes a finished task and the agents it started: their worktrees go, and their branches once merged; their
   * chats stay, read-only, until the caller is closed. */
  close: (task: TaskState) => void
  /** Notes that a finished agent's result reached its caller. */
  markRead: (task: TaskState) => void
  /** Moves a general chat into a repository, cloning it first when given a URL; resolves to what to tell its agent. */
  move: (task: TaskState, repo: string) => Promise<string>
  /** Resolves once the user lets `caller` act on another machine; rejects if they don't. `code`: what it sends
   * there. */
  permit: (caller: TaskState, machineId: string, action: string, code?: Cargo) => Promise<void>
  /** Where the repository at `url` (as typed; see cloneTarget) is on a machine, or where it can be cloned for
   * `caller`. */
  place: (caller: TaskState, machineId: string, url: string) => Promise<Place>
  /** Readies the commit `ref` names in the repository at `repo` on machine `from` for the same repository on machine
   * `to`, at `at` if given, or cloned there for `caller`; nothing when there's no telling which that is, as for an
   * older agent's, or `at` is another. */
  carry: (
    from: string,
    repo: string,
    ref: string,
    to: string,
    at?: Place,
    caller?: TaskState,
  ) => Promise<Cargo | undefined>
  /** Installs a CLI on a machine; resolves once it's there. */
  install: (caller: Task, machineId: string, cli: Cli) => Promise<unknown>
  /** Whether a machine's chats have full access. */
  fullAccess: (machineId: string) => boolean
  /** Whether a chat is the user's own: no paired computer they don't fully trust runs, started or prompted it. */
  own: (task: Task) => boolean
  /** The orchestrators `message` reaches. */
  orchestrators: () => Promise<(Orchestrator & { key?: string; computer?: string })[]>
  /** Sends one of them a message from `caller`'s chat; resolves to what to tell the caller. */
  message: (caller: TaskState, id: string, text: string, sending: Sending) => Promise<string>
  /** Runs a shell command in a folder on a machine; resolves to its exit code and last output. */
  run: (machineId: string, command: string, cwd: string, timeout: number) => Promise<{ code?: number; output?: string }>
  /** Measures a machine's storage, after freeing or removing worktrees there, closing the chats they're of. */
  storage: (machineId: string, act: StorageAct) => Promise<{ storage?: Storage; refused: Refused[] }>
  /** Resolves once a finished agent's branch is in its caller's repository too, if it ran on another machine: to why
   * it isn't, if it can't be. */
  landed: (task: TaskState) => Promise<string | undefined>
  /** Changes each time a task's run is stopped or another starts; -1 while one is being stopped. */
  epoch: (id: string) => number
  /** A provider's monthly budget and what API keys paid it this month, when it has one. */
  budget: (provider: Provider) => { cap: number; spent: number } | undefined
  /** The user's own limits on how many agents run at once. */
  limits: () => AgentLimits
  /** How much of a plan's limits agents may use, in percent. */
  cutoff: () => number
  /** Sends a self-paced loop's chat its prompt again in so many seconds, or with none ends its loop; resolves to what
   * to tell its agent. */
  wake: (task: TaskState, seconds: number | undefined, reason: string) => string
  /** Shows the user next steps to add to a chat's backlog, in place of the last ones. */
  suggest: (task: TaskState, ideas: string[]) => void
}
type Args = Record<string, unknown>
/** `id`: the one its branch already has, when a bundle from another machine made it. */
export type StartFields = Omit<Task, 'id' | 'status' | 'role'> & {
  id?: string
  role?: Role
}
/** A repository on a machine; with `clone`, one that isn't there until that has cloned it from `url`. */
export type Place = { path: string; origin?: string; url?: string; clone?: () => Promise<void> }
/** A commit ready to go to the same repository on another machine: that repository's path there, the `name` its
 * origin gives it, the `grant` that allows this repository's code there, `size`, which measures what the machine
 * lacks of it in bytes, and `land`, which sends that and makes it the branch of task `id` there. `cloning`: the URL
 * `land` clones the repository from first, as the machine lacks it, so there's no `size` yet. */
export type Cargo = {
  repo: string
  name?: string
  grant: string
  cloning?: string
  size?: () => Promise<number>
  land: (id: string) => Promise<void>
}

const summary = (t: Task) => ({
  id: t.id,
  role: t.role,
  agent: t.cli ?? 'claude',
  model: t.model,
  machine: t.cloud ? 'cloud' : t.machineId,
  repo: t.repo,
  branch: `machinefish/${t.id}`,
  status: t.status,
  queued: t.queue?.length || undefined,
  closed: t.closed,
  review: t.reviewed,
})

/** The run's final answer, or while it runs, the latest thing it said. */
export function output(t: TaskState) {
  for (const e of t.events.toReversed()) {
    if (e.type === 'result') return String(e.result ?? '')
    const content = e.type === 'assistant' ? (e.message as { content?: { type: string; text?: string }[] }).content : []
    const text = content?.flatMap(c => (c.type === 'text' ? [c.text] : [])).join('\n')
    if (text) return text
  }
  return ''
}

export const verdictOf = (t: TaskState) =>
  t.role === 'verifier' && t.status !== 'running' ? output(t).match(/VERDICT: (PASS|FAIL)/)?.[1] : undefined
/** A run's status and answer, and for a failed one its last error; a verifier's answer ends in a verdict line,
 * pulled out here. */
export function report(t: TaskState) {
  if (t.status === 'running') return summary(t)
  const text = output(t)
  // Of this run only: an earlier one's isn't why this one failed.
  const run = t.events.slice(t.events.findLastIndex(e => e.type === 'prompt') + 1)
  const error = t.status === 'failed' ? run.findLast(e => e.type === 'error')?.message : undefined
  return { ...summary(t), verdict: verdictOf(t), output: text, error }
}

const MAX_BRIEF = 1500
/** Its report with a long answer cut (a verifier's from its verdict on), so many agents' fit in one result. */
export function brief(t: TaskState) {
  const r = report(t)
  if (!('output' in r) || r.output.length <= MAX_BRIEF) return r
  const text = r.verdict ? r.output.slice(r.output.indexOf('VERDICT: ')) : r.output
  return { ...r, output: `${text.slice(0, MAX_BRIEF)}…\n[cut; read ${t.id} for the rest]` }
}
/** Whether another model reviews `t`'s finished branch, or is about to, so it may have more to do. */
export const reviewing = (hub: Pick<Hub, 'tasks'>, t: Task) =>
  (!!t.review && t.status === 'done') ||
  (!!t.reviewed && [...hub.tasks.values()].some(v => v.reviews === t.id && v.status === 'running'))
/** Closed, with nothing left to tell its caller. */
export const settled = (t: Task) => !!t.closed && !t.unread

const str = { type: 'string' } as const
const model = {
  model: {
    ...str,
    description: 'An id the models tool lists for the machine; it decides the coding agent. Unset: yours.',
  },
  effort: { ...str, description: 'One of the efforts the models tool lists for the model. Unset: its default.' },
}
const repo = {
  ...str,
  description:
    'A path on the machine, or a clone URL or GitHub owner/repo, cloned there if the machine lacks it. Unset: yours.',
}
const sending = {
  when: {
    ...str,
    enum: WHEN,
    description:
      "now (default): a running Claude reads it between steps; one that can't (Codex, the cloud, or with messages queued already) gets it queued. queue: once its run ends. interrupt: stops its run (its own agents keep working) and sends it next, for what can't wait; without text, sends on what's queued there.",
  },
  withdraw: { type: 'boolean', description: 'First takes back what you still have queued there; alone, only that.' },
}
const tool = (description: string, properties: Args = {}, required: string[] = []) => ({
  description,
  inputSchema: { type: 'object', properties, required },
})
const tools = {
  machines: tool(
    "List the machines on this hub with their load and the agents running on each, other chats' too (yours: true are this chat's), their latest open chats that aren't running, busy terminal sessions, free agent slots, whether each has your repository (null: unknown) and its subscriptions' plan limits (the same numbers on machines sharing one, as sharedWith names), then a ranked recommended list of where to start an agent of yours, with why, and the cloud, where workers run without taking a machine's slot, with whether each provider's is ready. Chats other computers' hubs started aren't included.",
  ),
  models: tool(
    "The models the online machines can run now, to pick a worker's: what each is best for, what it takes in, its price in USD per million input and output tokens (null: unknown or free), the efforts it takes, and `on` which machines, with how it's paid for there (subscription, api or local; usedUp: its plan is at the cutoff the user set) and how much of its provider's monthly budget is left in USD (where it's paid by API key and has one), then the models each local server has. The machines tool has the plans' limits. Codex workers (OpenAI and open models) can't commit themselves; their changes are committed for them when they finish.",
  ),
  start_worker: tool(
    'Start a worker agent on a task, on any model the models tool lists. It runs in parallel in its own git worktree and branch, from the last commit on your branch (so commit what it needs first), on this machine and repo unless you name others; on another machine, its clone of the repo gets your branch, one without the repo gets it cloned from its origin, and a missing Claude Code or Codex is installed (a paired computer without Full trust gets neither, and asks the user first). Machine "cloud" runs it in Codex cloud (OpenAI models) or Claude cloud (Claude models, though the scheduled task behind its trigger sets which one runs), at default effort: best for running a lot of development work and tests in parallel, not for browser or computer use, local files or accounts. It needs a GitHub origin, where your branch is pushed for it. Returns its id.',
    {
      prompt: { ...str, description: 'Everything the worker needs to know; it sees nothing else.' },
      machine: {
        ...str,
        description:
          'An id the machines tool lists, "cloud", or "any" for the best one now that needs no asking: use it for whatever doesn\'t need this machine itself, with no call to machines first. Unset: yours.',
      },
      repo,
      ...model,
      review: {
        ...str,
        description:
          "For code that could be wrong: what was asked of this part and what must hold, as start_verifier's request. As soon as the worker finishes, a model of the other family checks its branch while your other workers go on, and the worker fixes what that finds, once; wait returns it only then, with `review` saying how it went.",
      },
      tools: {
        type: 'boolean',
        description:
          "Load the user's plugins, connectors and browser too, which about doubles what each of its requests sends: only for work that needs them, such as testing in a browser or using the user's accounts.",
      },
    },
    ['prompt'],
  ),
  start_verifier: tool(
    "Start a read-only verifier on a committed branch (yours by default): it works out what must hold from the request, tries to break it, runs type checks, lint and tests, checks the repo rules and security, and answers PASS or FAIL with findings. Its worktree goes once it finishes. Unless you pick its model, it's one from the other family than the branch author's (Claude or OpenAI), for a second opinion. Commit before verifying.",
    {
      ref: { ...str, description: 'Branch or commit to check; HEAD is your branch.' },
      request: {
        ...str,
        description:
          "What was asked for, in the user's own words, and what must hold; not how you built it, nor secrets. It's all the verifier knows of the intent.",
      },
      focus: str,
      machine: str,
      repo,
      ...model,
    },
    ['request'],
  ),
  start_orchestrator: tool(
    'Start an orchestrator on another machine (an idle one, say) for a separate project or a large part of this one; it runs its own workers and reports back like a worker. A paired computer without Full trust asks the user first.',
    { prompt: str, machine: str, repo, ...model },
    ['prompt', 'machine'],
  ),
  run: tool(
    "Run a shell command on a machine, to install what's missing there or check on it; returns its exit code and last 4 KB of output. Only in the user's own chats, on their machines whose chat access is Full access (never a paired computer's).",
    {
      command: str,
      machine: { ...str, description: 'An id the machines tool lists. Unset: yours.' },
      folder: { ...str, description: 'Unset: your repository there, else home.' },
      timeout_seconds: { type: 'number', description: 'Default 120, max 600.' },
    },
    ['command'],
  ),
  storage: tool(
    "List the git worktrees on a machine, biggest first, with their id, size, state, owner and chat, and how full its disk is. To clean up, always use this, never rm or git worktree remove: free deletes only what a build or install makes again (node_modules, dist…), remove the worktree, closing its agent (work that isn't merged stays on its branch). Both act only on finished agents you started and on worktrees of chats that are gone, with no work in them.",
    {
      machine: { ...str, description: 'An id the machines tool lists. Unset: yours.' },
      free: { type: 'array', items: str },
      remove: { type: 'array', items: str },
    },
  ),
  agents: tool('List the workers and verifiers you started, with their status: all open ones and the latest closed.'),
  read: tool(
    "A worker's final answer, or what it last said while it is still running; closed ones' too.",
    { id: str },
    ['id'],
  ),
  wait: tool(
    'Wait until workers finish (all of yours by default), up to a timeout; returns their status and answers (long ones cut; read has the rest), then closes the finished ones: their worktrees go, and their branches once merged, so merge or verify what they committed. send resumes a closed one.',
    {
      ids: { type: 'array', items: str },
      any: { type: 'boolean', description: 'Return as soon as one of them finishes; the rest keep running.' },
      timeout_seconds: { type: 'number', description: 'Default 300, max 600.' },
    },
  ),
  send: tool(
    'Send a worker a message: a finished one, closed too, resumes its conversation with what it knows, a running one gets it as `when` says. Tells what became of it.',
    { id: str, prompt: str, ...sending },
    ['id'],
  ),
  orchestrators: tool(
    "List the user's other orchestrators, on this hub and on paired computers that share full trust with this one, with what each works on, whether it's running and how many messages are queued there: those the message tool reaches.",
  ),
  message: tool(
    "Send another orchestrator a message: to say you're free to take work, hand over a finding or a branch, ask what it's doing, or agree on who does what. An idle one starts a run for it and a running one gets it as `when` says, so send only what's worth that; it tells what became of it. It knows you're an agent, not its user. An answer comes later as a message in your chat; at most 20 an hour. For work of your own, start a worker instead.",
    { id: { ...str, description: 'An id the orchestrators tool lists.' }, text: str, ...sending },
    ['id'],
  ),
  suggest: tool(
    'Offer the user next steps, instead of ending on a question like "want me to…?": each shows in the chat with a button that puts it in the chat\'s backlog, which then sends it to you as it is. Replaces those offered before; none clears them. Only what\'s worth their time.',
    {
      steps: { type: 'array', items: str, description: 'At most 5, each a full instruction in one or two sentences.' },
    },
    ['steps'],
  ),
  stop: tool('Stop a running worker.', { id: str }, ['id']),
  move_to_repo: tool(
    "Only in a general chat (one in ~/.machinefish/chats): when the user wants you to work on a repository, call this first. It clones the repository (a URL or GitHub's owner/repo) beside this machine's default folder, or takes one already on this machine by its path, and moves this chat there: your worktree, at the same path, becomes the repository's on your branch, and the chat shows under its folder. End your turn right after; this conversation then carries on in the repository by itself.",
    {
      repo: { ...str, description: 'A clone URL, owner/repo on GitHub, or the path of a repository on this machine.' },
    },
    ['repo'],
  ),
  wake: tool(
    "Only while this chat is in a loop. In a self-paced one, call it once, last, in every run: machinefish sends the loop's prompt again after delay_seconds, picked from what you're waiting for, not from habit (a build that takes 8 minutes: one check after about 480, not eight after 60; nothing specific to watch: 1200 to 1800). A run that ends without it ends the loop. With stop: true it ends the loop now, self-paced or not, once its work is done.",
    {
      delay_seconds: { type: 'number', description: '60 to 3600; anything else is clamped.' },
      reason: {
        ...str,
        description: "One short sentence on what you're waiting for or why it's over; the user sees it.",
      },
      stop: { type: 'boolean' },
    },
  ),
}
/** The tools `caller` has: an orchestrator all of them, wake only while it loops; any other chat, whose key the hub
 * gives its runs only while it loops, wake alone. */
const offered = (caller: TaskState) =>
  Object.entries(tools).filter(([name]) =>
    name === 'wake' ? caller.loop && !caller.loop.goals : caller.role === 'orchestrator' && !caller.peer,
  )

/** How much of each window of plan limits is used; one since reset counts as unused. */
const windows = (limits?: Limit[]) =>
  limits?.map(l => ({
    window: l.window,
    usedPercent: (l.resetsAt ?? Number.POSITIVE_INFINITY) < Date.now() ? 0 : l.usedPercent,
    resetsAt: l.resetsAt && new Date(l.resetsAt).toISOString(),
  }))

/** How much of a subscription's plan limits are used, as the machine last read them. */
function planLimits(m: Model, machine: MachineState) {
  if (costBasis(m, machine) !== 'subscription') return
  return windows(machine.usage?.[m.cli].limits)
}

/** How `send` and `message` were asked to deliver. */
function sendingOf({ when, withdraw }: Args): Sending {
  if (when !== undefined && !WHEN.includes(when as (typeof WHEN)[number])) throw new Error(`when: ${WHEN.join(', ')}.`)
  return { when: when as Sending['when'], withdraw: withdraw === true }
}

/** Whether any of these windows is at the user's cutoff. */
const usedUp = (hub: Pick<Hub, 'cutoff'>, limits?: Pick<Limit, 'usedPercent'>[]) =>
  limits?.some(l => l.usedPercent >= hub.cutoff()) || undefined

/** Each CLI's subscription on `machine`, its limits as the newest reading of any machine signed in to the same account
 * has them: one plan's quota is shared, however many machines use it. */
function plans(hub: Pick<Hub, 'cutoff' | 'machines'>, machine: MachineState) {
  return (['claude', 'codex'] as const).flatMap(cli => {
    const { method, plan, email } = machine.accounts?.[cli] ?? {}
    if (method !== 'subscription') return []
    const same = [...hub.machines.values()].filter(
      o => o === machine || (!!email && o.accounts?.[cli]?.method === method && o.accounts[cli].email === email),
    )
    const usage = same.map(o => o.usage?.[cli]).toSorted((a, b) => (b?.limitsAt ?? 0) - (a?.limitsAt ?? 0))[0]
    const limits = windows(usage?.limits)
    return [
      { cli, plan, limits, usedUp: usedUp(hub, limits), sharedWith: same.filter(o => o !== machine).map(o => o.id) },
    ]
  })
}

// A repository is the same on two machines if its origin names the same owner/name or it starts from the same commit.
type Identity = Pick<Repo, 'origin' | 'root'>
export const sameRepo = (a: Identity, b: Identity) =>
  (!!a.origin && a.origin === b.origin) || (!!a.root && a.root === b.root)

/** `caller`'s repository as its own machine's git knows it, found by its branch there. */
function repoOf(hub: Pick<Hub, 'machines'>, caller: TaskState) {
  const at = hub.machines.get(caller.machineId)
  const path = at?.branches?.find(b => b.id === caller.id)?.repo ?? caller.repo
  return at?.repos?.find(r => r.path === path)
}

/** Whether a machine has `caller`'s repository (null: unknown). */
function repoOn(hub: Pick<Hub, 'machines'>, caller: TaskState) {
  const repo = repoOf(hub, caller)
  return (m: MachineState) =>
    m.id === caller.machineId || (repo && m.repos ? m.repos.some(r => sameRepo(r, repo)) : null)
}

type Candidate = {
  id: string
  online: boolean
  cpuPercent?: number
  memUsedPercent: number
  slots: number
  freeSlots: number
  hasRepo: boolean | null
  plans: ReturnType<typeof plans>
}
/** The machines an agent of `caller`'s could start on now, best first, each with a line on why; the orchestrator still
 * decides. By room: free slots, its plan's limits, CPU and memory; its own machine first only among equals. */
function recommend(hub: Pick<Hub, 'cutoff' | 'machines'>, caller: TaskState, list: Candidate[], model = caller.model) {
  const m = findModel(model) ?? CATALOG.find(m => m.cli === (caller.cli ?? 'claude'))
  return list
    .flatMap(c => {
      const machine = hub.machines.get(c.id)
      // One without the repository gets it cloned, unless it's a paired computer without Full trust.
      const cloneless = c.hasRepo === false && !!machine?.peer && !trusted(machine.peer)
      if (!machine || !c.online || !c.freeSlots || cloneless || (m && unavailable(m, machine))) return []
      const own = c.id === caller.machineId
      const plan = c.plans.find(p => p.cli === m?.cli)
      const used = plan?.limits?.length ? Math.max(...plan.limits.map(l => l.usedPercent)) : undefined
      const busy = (c.cpuPercent ?? 0) > 85 || c.memUsedPercent > 90
      const score =
        (own ? 1 : 0) +
        (2 * c.freeSlots) / c.slots +
        (plan ? (plan.usedUp ? -3 : 2) : m && costBasis(m, machine) === 'local' ? 2 : 0) -
        (busy ? 2 : 0) -
        (machine.peer ? 1 : 0) -
        (c.hasRepo ? 0 : 1)
      const why = [
        own && 'your machine',
        `${c.freeSlots} of ${c.slots} slots free`,
        c.hasRepo
          ? 'has your repository'
          : c.hasRepo === false
            ? 'gets your repository cloned'
            : 'may not have your repository',
        plan
          ? `${plan.cli} plan ${used === undefined ? 'limits unknown' : `${used}% used`}${plan.sharedWith.length ? ` (shared with ${plan.sharedWith.join(', ')})` : ''}`
          : m && `${m.cli} on ${costBasis(m, machine)}`,
        busy && 'busy',
        machine.peer && 'on a paired computer, which asks the user first unless fully trusted or always allowed',
      ]
      return [{ machine: c.id, score, reason: why.filter(Boolean).join(', ') }]
    })
    .toSorted((a, b) => b.score - a.score)
    .map(({ machine, reason }) => ({ machine, reason }))
}

/** The monthly budget of `m`'s provider, when an API key pays for `m` on `machine` and the provider has one. */
const budgetOf = (hub: Pick<Hub, 'budget'>, m: Model, machine: MachineState) =>
  costBasis(m, machine) === 'api' ? hub.budget(m.provider) : undefined

/** What's left of that budget this month, to the cent. */
function budgetLeft(hub: Pick<Hub, 'budget'>, m: Model, machine: MachineState) {
  const b = budgetOf(hub, m, machine)
  return b && Math.max(0, Math.round((b.cap - b.spent) * 100) / 100)
}

/** Why `m` (unset: Claude Code's default, an Anthropic model) can't start on `machine` for its provider's budget. */
function overBudget(hub: Pick<Hub, 'budget'>, m: Model = CATALOG[0], machine: MachineState) {
  const b = budgetOf(hub, m, machine)
  if (b && b.spent >= b.cap)
    return `${PROVIDERS[m.provider].label}'s $${b.cap} monthly budget is used up; pick a subscription or local model, or raise it in Usage & Accounts.`
}

/** The chat (or terminal) the agent `id` was started under, however deep. */
export function root(hub: Pick<Hub, 'tasks'>, id: string): string {
  const parent = hub.tasks.get(id)?.parentId
  return parent ? root(hub, parent) : id
}

const MAX_WORKTREES = 20
const space = (n: number) => (n < 2 ** 30 ? `${Math.round(n / 2 ** 20)} MB` : `${(n / 2 ** 30).toFixed(1)} GB`)
/** A machine's worktrees for `caller`, in few words: the biggest, and its own agents' further down. */
function worktreeList(hub: Hub, caller: TaskState, { total, free, worktrees }: Storage) {
  const all = worktrees
    .toSorted((a, b) => b.size - a.size)
    .map(w => ({ w, ...ownerOf(hub, caller, w.id), state: worktreeState(w, hub.tasks.get(w.id)) }))
  const mine = all.slice(MAX_WORKTREES).filter(o => o.yours)
  const listed = [...all.slice(0, MAX_WORKTREES), ...mine.slice(0, MAX_WORKTREES)]
  const sum = (list: typeof all, of: 'size' | 'rebuildable' = 'size') => space(list.reduce((n, o) => n + o.w[of], 0))
  const rest = all.filter(o => !listed.includes(o))
  return [
    `Disk: ${space(free)} of ${space(total)} free. ${all.length} worktrees: ${sum(all)}, ${sum(all, 'rebuildable')} of it rebuildable.`,
    'id | size (rebuildable) | state | owner | chat',
    ...listed.map(({ w, state, owner, title }) => {
      const work = state.is !== 'work' && (w.changes || w.only) ? ', holds work' : ''
      return `${w.id} | ${space(w.size)} (${space(w.rebuildable)}) | ${state.text}${work} | ${owner} | ${title}`
    }),
    ...(rest.length ? [`${rest.length} more: ${sum(rest)}`] : []),
  ].join('\n')
}
/** Whose worktree `id` is, as `caller` sees it: `yours` only if it started its agent, however deep. */
function ownerOf(hub: Pick<Hub, 'tasks'>, caller: TaskState, id: string) {
  const title = (t?: TaskState) => (t ? (t.name || t.title || t.prompt).split('\n')[0].slice(0, 60) : '')
  const chat = hub.tasks.get(id)
  for (let t = chat; t?.parentId; t = hub.tasks.get(t.parentId))
    if (t.parentId === caller.id) return { yours: true, owner: 'yours', title: title(chat) }
  const top = hub.tasks.get(root(hub, id))
  const owner = !chat
    ? 'none'
    : id === caller.id
      ? 'you'
      : top && top !== chat
        ? `chat "${title(top)}"`
        : 'another chat'
  return { yours: false, owner, title: title(chat) }
}

/** How many agents a machine has room for. */
const slotsOf = (m: MachineState) => Math.min(8, Math.max(1, Math.floor(m.cores / 2)))

/** Why `task` can't run now, started or resumed: too many agents running under its parent or chat, so a runaway tree
 * can't swamp the machines (or, in the cloud, use up Claude's hourly starts), or its provider's budget (unset, its
 * model is its CLI's default). */
export function runRefused(
  hub: Pick<Hub, 'budget' | 'limits' | 'machines' | 'tasks'>,
  task: Pick<Task, 'machineId' | 'model' | 'cli' | 'parentId' | 'cloud'>,
) {
  const { parentId } = task
  if (parentId) {
    const inChat = [...hub.tasks.values()].filter(
      t =>
        t !== task &&
        t.parentId &&
        t.status === 'running' &&
        !t.cloud === !task.cloud &&
        root(hub, t.id) === root(hub, parentId),
    )
    const { cloud = AGENTS_DEFAULT, orchestrator = AGENTS_DEFAULT, chat } = hub.limits()
    if (task.cloud && inChat.length >= cloud)
      return `Too many cloud agents running (at most ${cloud} per chat); wait for some first.`
    const slots = [...hub.machines.values()].reduce((sum, m) => sum + (m.online ? slotsOf(m) : 0), 0)
    const most = chat ?? Math.max(AGENTS_DEFAULT, orchestrator, slots)
    if (!task.cloud && (inChat.length >= most || inChat.filter(t => t.parentId === parentId).length >= orchestrator))
      return `Too many agents running (at most ${orchestrator} per orchestrator, ${most} per chat, besides cloud ones); wait for your agents first.`
  }
  const machine = hub.machines.get(task.machineId)
  const m = findModel(task.model) ?? CATALOG.find(m => m.cli === (task.cli ?? 'claude'))
  if (task.cloud && machine && (!machine.cloud || (m?.cli === 'claude' && machine.cloud !== 'both')))
    return 'Update machinefish on this machine to continue the cloud chat.'
  return machine && overBudget(hub, m, machine)
}

/** When `task`'s subscription has room again, if a window of its plan's limits is at the user's cutoff (in an hour, where
 * the machine doesn't know): a loop waits for that rather than use up what's left. */
export function limitsReset(hub: Pick<Hub, 'cutoff' | 'machines'>, task: Pick<Task, 'machineId' | 'model' | 'cli'>) {
  const machine = hub.machines.get(task.machineId)
  const m = findModel(task.model) ?? CATALOG.find(m => m.cli === (task.cli ?? 'claude'))
  const full = (machine && m && planLimits(m, machine))?.filter(l => l.usedPercent >= hub.cutoff()) ?? []
  if (full.length) return Math.max(...full.map(l => Date.parse(l.resetsAt || '') || Date.now() + 3_600_000))
}

/** Whether it's known how full `task`'s plan is, or that no plan pays for it. */
export function limitsKnown(hub: Pick<Hub, 'machines'>, task: Pick<Task, 'machineId' | 'model' | 'cli'>) {
  const machine = hub.machines.get(task.machineId)
  const m = findModel(task.model) ?? CATALOG.find(m => m.cli === (task.cli ?? 'claude'))
  return !!machine?.accounts && !!m && (costBasis(m, machine) !== 'subscription' || !!planLimits(m, machine)?.length)
}

/** A model of the other family than `author`'s (Claude or OpenAI) that `machine` runs, on a subscription with room
 * left if it can, for a review that doesn't share the author's blind spots; the author's own family when the machine
 * runs no other. */
export function reviewer(hub: Pick<Hub, 'cutoff'>, author: Cli, machine?: MachineState) {
  if (!machine) return
  const room = (m: Model) => costBasis(m, machine) === 'subscription' && !usedUp(hub, planLimits(m, machine))
  const rank = (m: Model) => (m.cli === author ? 2 : 0) + (room(m) ? 0 : 1)
  return CATALOG.filter(m => ['anthropic', 'openai'].includes(m.provider) && !unavailable(m, machine)).toSorted(
    (a, b) => rank(a) - rank(b),
  )[0]?.id
}

/** What the machines tool tells of each machine. */
function machineList(hub: Hub, caller: TaskState) {
  const hasRepo = repoOn(hub, caller)
  return [...hub.machines.values()].map(m => {
    const agents = [...hub.tasks.values()].filter(t => t.machineId === m.id && t.status === 'running' && !t.cloud)
    const busyTerminals = (m.online ? (m.sessions ?? []) : []).filter(s => s.status === 'busy')
    const slots = slotsOf(m)
    return {
      id: m.id,
      os: m.os,
      online: m.online,
      cores: m.cores,
      cpuPercent: m.cpu.at(-1),
      memUsedPercent: Math.round(((m.mem.at(-1) ?? 0) / m.memTotal) * 100),
      agents: agents.map(t => ({
        id: t.id,
        role: t.role,
        model: t.model ?? 'default',
        task: t.prompt.split('\n')[0].slice(0, 120),
        yours: root(hub, t.id) === root(hub, caller.id),
      })),
      // Asked what a machine is working on, an orchestrator otherwise can't tell an idle chat from none.
      idleChats: [...hub.tasks.values()]
        .filter(t => t.machineId === m.id && !t.parentId && !t.closed && t.status !== 'running')
        .slice(-5)
        .map(t => ({ id: t.id, task: t.prompt.split('\n')[0].slice(0, 120), status: t.status })),
      busyTerminals: busyTerminals.map(s => ({
        name: s.name,
        cli: s.cli,
        subagents: s.workers.filter(w => w.status === 'running').length,
      })),
      slots,
      freeSlots: m.online ? Math.max(0, slots - agents.length - busyTerminals.length) : 0,
      hasRepo: hasRepo(m),
      plans: plans(hub, m),
    }
  })
}

const repoAt = (m: MachineState, repo: string) =>
  m.repos?.find(r => folderKey(r.path, m.home) === folderKey(repo, m.home))

/** Starts an agent under `caller`, on its machine and repo unless `args` names others, which needs a handshake. */
async function startChild(
  hub: Hub,
  caller: TaskState,
  args: Args,
  fields: Pick<StartFields, 'prompt' | 'ref' | 'role' | 'review'>,
) {
  // One level of sub-orchestrators.
  if (fields.role === 'orchestrator' && caller.parentId)
    throw new Error("A sub-orchestrator can't start orchestrators; use start_worker.")
  // Unknown values are refused, not dropped, so the caller learns the choices. Unset, an agent runs like its parent
  // rather than on a CLI's default (often its priciest model).
  const [model, effort] = [args.model, args.effort].map(v => (v === undefined ? undefined : String(v)))
  const m = findModel(model ?? caller.model)
  if (model && !m) throw new Error(`No model ${model}; pick one the models tool lists.`)
  const efforts = m?.efforts ?? EFFORTS
  if (effort && !efforts.includes(effort))
    throw new Error(`${m?.id ?? 'The default model'} takes no effort ${effort}; pick one of ${efforts.join(', ')}.`)
  if (args.machine === 'any') {
    // Only one that has the repository (another's path or URL says nothing of the others) and starts it unasked.
    const list = args.repo
      ? []
      : machineList(hub, caller).filter(({ id, hasRepo }) => {
          const peer = hub.machines.get(id)?.peer
          return hasRepo && (!peer || trusted(peer))
        })
    args = { ...args, machine: recommend(hub, caller, list, m?.id)[0]?.machine }
  }
  const cloud = args.machine === 'cloud' || undefined
  if (cloud && fields.role !== 'worker') throw new Error('Only workers run in the cloud.')
  if (cloud && effort) throw new Error('The cloud takes no effort; leave it unset.')
  // A cloud run starts through a machine with the repository: the caller's, if it can.
  const hosts = cloud ? [...hub.machines.values()].filter(o => o.online && !cloudless(m, o)) : []
  const host = hosts.find(o => o.id === caller.machineId) ?? hosts.find(repoOn(hub, caller))
  const machineId = cloud ? (host?.id ?? caller.machineId) : String(args.machine ?? caller.machineId)
  const target = hub.machines.get(machineId)
  const why = target && (cloud ? cloudless(m, target) : m && unavailable(m, target))
  const cli = m?.cli ?? 'claude'
  if (cloud && (why ? /sign|install/.test(why) : cli === 'codex' && hub.cloud(caller).codex === false))
    throw new Error(hub.askCloud(caller, cli))
  const cant = (why?: string) => {
    if (!why) return
    const signIn = why.endsWith('signed out')
      ? ' Ask the user to sign in there, from Usage & Accounts; never sign in or handle credentials yourself.'
      : ''
    throw new Error(`${cloud ? 'The cloud' : machineId} can't run ${m?.id ?? 'your default model'}: ${why}.${signIn}`)
  }
  // A missing CLI is installed for the user's own chats on their machines and fully trusted computers.
  const missing =
    !cloud &&
    hub.own(caller) &&
    target?.runtimes &&
    !target.runtimes.clis.includes(cli) &&
    (!target.peer || !!trusted(target.peer))
  if (!missing) cant(why)
  const refuse = () => {
    const why = runRefused(hub, { machineId, model: m?.id, cli: m?.cli, parentId: caller.id, cloud })
    if (why) throw new Error(why)
  }
  refuse()
  const epoch = hub.epoch(caller.id)
  if (epoch < 0) throw new Error('This run was stopped.')
  // A chat's agents in its own repo build on what it has committed: its branch, not the checkout.
  const branch = hub.tasks.has(caller.id) ? `machinefish/${caller.id}` : undefined
  // Another machine has that repo elsewhere, if at all, and without those commits, which go there as a bundle.
  const typed = args.repo ? String(args.repo) : undefined
  const at =
    typed === undefined
      ? undefined
      : target && cloneTarget(typed)
        ? await hub.place(caller, machineId, typed)
        : { path: typed }
  const code =
    machineId === caller.machineId
      ? undefined
      : await hub.carry(caller.machineId, caller.repo, fields.ref ?? branch ?? 'HEAD', machineId, at, caller)
  const repo = code?.repo ?? at?.path ?? caller.repo
  const cloning = code ? code.cloning : at?.clone && at.url
  // Of a repository the machine hasn't told of, only its agent knows whether it has a pool, and says so in the chat.
  const known = target && repoAt(target, repo)
  if (cloud && cli === 'claude' && known && !known.pool && !hub.cloud(caller).claude)
    throw new Error(hub.askCloud(caller, cli))
  const from = code && `${caller.repo}${code.name ? ` (${code.name})` : ''}`
  const size = code?.size && `${Math.ceil((await code.size()) / 1024)} KB of code`
  const sends = code && `, sending it ${size ?? 'the commits its origin lacks'} from ${from}`
  const what = `${fields.role === 'orchestrator' ? 'an' : 'a'} ${cloud ? 'cloud ' : ''}${fields.role} in ${repo}${cloning ? `, cloning ${cloning} there first` : ''}${sends ?? ''}`
  const start = missing ? `Install ${CLI_NAMES[cli]} and start` : 'Start'
  await hub.permit(caller, machineId, `${start} ${what}: ${fields.prompt.split('\n')[0].slice(0, 200)}`, code)
  // Stopped while the user decided, as a stop takes its tree; or others may have started meanwhile.
  const live = () => {
    if (hub.epoch(caller.id) !== epoch) throw new Error('This run was stopped.')
    refuse()
  }
  live()
  if (missing) {
    await hub.install(caller, machineId, cli).catch(e => {
      throw new Error(`Couldn't install ${CLI_NAMES[cli]} on ${machineId}: ${e.message}`)
    })
    const now = hub.machines.get(machineId)
    cant(now && unavailable(m ?? CATALOG[0], now))
    live()
  }
  // The new agent's id, whose branch the code becomes there for its worktree to take; sent only once allowed.
  const id = code && crypto.randomUUID().slice(0, 8)
  if (id) await code.land(id)
  else await at?.clone?.()
  live()
  const own = machineId === caller.machineId && repo === caller.repo
  const task = hub.start({
    ref: own ? branch : undefined,
    ...fields,
    ...(id && { id, ref: `machinefish/${id}` }),
    machineId,
    repo,
    parentId: caller.id,
    cloud,
    tools: args.tools === true || undefined,
    model: m?.id,
    effort: effort ?? (model || cloud ? undefined : caller.effort),
  })
  if (!task) throw new Error(`Machine ${machineId} is not connected.`)
  return { ...summary(task), note: cloning && `${machineId} lacked the repository, so it was cloned to ${repo} there.` }
}

async function call(hub: Hub, caller: TaskState, name: string, args: Args, gone = () => false) {
  const children = () => [...hub.tasks.values()].filter(t => t.parentId === caller.id)
  const child = (id: unknown) => {
    const t = hub.tasks.get(String(id))
    if (t?.parentId !== caller.id) throw new Error(`No worker ${id} of yours.`)
    return t
  }
  if (name === 'machines') {
    const machines = machineList(hub, caller)
    const ready = hub.cloud(caller)
    const here = hub.machines.get(caller.machineId)
    const pool = here && repoAt(here, caller.repo)?.pool
    const cloud = {
      id: 'cloud',
      goodFor: 'development work and tests, many in parallel',
      notFor: 'browser or computer use, posting, local files or accounts',
      codex: ready.codex
        ? 'ready'
        : ready.codex === false
          ? hub.askCloud(caller, 'codex')
          : 'not tried yet: start a worker there to find out',
      claude: ready.claude || pool ? 'ready' : hub.askCloud(caller, 'claude'),
      models: CATALOG.filter(m => [...hub.machines.values()].some(o => o.online && !cloudless(m, o))).map(m => m.id),
      limits: `needs a GitHub origin; at most ${hub.limits().cloud ?? AGENTS_DEFAULT} running per chat. Claude returns commits only, about 30 starts an hour`,
      agents: [...hub.tasks.values()].filter(t => t.cloud && t.status === 'running').map(t => t.id),
    }
    return { recommended: recommend(hub, caller, machines).slice(0, 3), machines, cloud }
  }
  if (name === 'models') {
    const online = [...hub.machines.values()].filter(m => m.online)
    const models = CATALOG.map(m => ({
      id: m.id,
      bestFor: m.bestFor,
      input: m.modalities.in,
      price: m.price,
      efforts: m.efforts,
      on: online
        .filter(o => !unavailable(m, o))
        .map(o => ({
          machine: o.id,
          costBasis: costBasis(m, o),
          usedUp: usedUp(hub, planLimits(m, o)),
          budgetLeft: budgetLeft(hub, m, o),
        })),
    }))
    return {
      models: models.filter(m => m.on.length),
      localServers: online.map(o => ({ machine: o.id, servers: o.runtimes?.local })),
    }
  }
  if (name === 'start_worker' || name === 'start_orchestrator')
    return startChild(hub, caller, args, {
      prompt: String(args.prompt),
      role: name.slice(6) as Role,
      review: name === 'start_worker' && args.review ? String(args.review) : undefined,
    })
  if (name === 'start_verifier') {
    // A chat's HEAD is its branch, not the repository's checkout, where the verifier's worktree would resolve it; a
    // terminal's is that checkout.
    const own = hub.tasks.has(caller.id) ? `machinefish/${caller.id}` : 'HEAD'
    const ref = String(args.ref ?? own).replace(/^(HEAD|@)(?=$|[~^])/, own)
    const prompt = [
      `Verify ${ref}.`,
      args.request && `The request:\n${args.request}`,
      args.focus && `Focus: ${args.focus}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    const author = hub.tasks.get(ref.replace('machinefish/', '')) ?? caller
    const model =
      args.model ?? reviewer(hub, author.cli ?? 'claude', hub.machines.get(String(args.machine ?? caller.machineId)))
    return startChild(hub, caller, { ...args, model }, { prompt, ref, role: 'verifier' })
  }
  if (name === 'run') {
    const machineId = String(args.machine ?? caller.machineId)
    const target = hub.machines.get(machineId)
    if (!target) throw new Error(`No machine ${machineId}; see machines.`)
    // Nor by any grant the user gave for starts: commands are for their own chats only.
    if (!hub.own(caller)) throw new Error("run is only for the user's own chats.")
    // A paired computer's agent keeps its chats sandboxed, whatever this hub's settings say.
    if (target.peer) throw new Error(`${machineId} is a paired computer, whose chats are always sandboxed.`)
    if (!hub.fullAccess(machineId))
      throw new Error(`run needs Full access on ${machineId}; only the user can set its chat access, in Settings.`)
    const command = String(args.command ?? '')
    const repo = repoOf(hub, caller)
    const there =
      machineId === caller.machineId ? caller.repo : repo && target.repos?.find(r => sameRepo(r, repo))?.path
    const folder = String(args.folder ?? there ?? '~')
    const timeout = Math.min(Math.max(Number(args.timeout_seconds) || 120, 1), 600)
    const epoch = hub.epoch(caller.id)
    // All of the command, its line breaks marked, so nothing is allowed unseen.
    await hub.permit(caller, machineId, `Run in ${folder}: ${command.replaceAll('\n', ' ⏎ ')}`)
    if (epoch < 0 || hub.epoch(caller.id) !== epoch) throw new Error('This run was stopped.')
    return hub.run(machineId, command, folder, timeout)
  }
  if (name === 'storage') {
    const machineId = String(args.machine ?? caller.machineId)
    const target = hub.machines.get(machineId)
    if (!target) throw new Error(`No machine ${machineId}; see machines.`)
    if (!hub.own(caller)) throw new Error("storage is only for the user's own chats.")
    if (target.peer) throw new Error(`${machineId} is a paired computer, whose worktrees are its own hub's to manage.`)
    const act = args.remove !== undefined ? 'remove' : args.free !== undefined ? 'free' : undefined
    const ids = act && args[act]
    if (act && (!Array.isArray(ids) || (args.free !== undefined && args.remove !== undefined)))
      throw new Error('Give either free or remove, as a list of ids.')
    const asked = (Array.isArray(ids) ? ids : []).map(String)
    const epoch = hub.epoch(caller.id)
    await hub.permit(caller, machineId, act ? `${act} worktrees: ${asked.join(', ')}` : 'List its worktrees')
    const { storage } = await hub.storage(machineId, {})
    if (!storage) throw new Error(`${machineId} didn't say what it keeps.`)
    if (!act) return worktreeList(hub, caller, storage)
    const why = (id: string) => {
      const w = storage.worktrees.find(w => w.id === id)
      if (!w) return 'no such worktree'
      const { yours, owner, title } = ownerOf(hub, caller, id)
      const { is, text } = worktreeState(w, hub.tasks.get(id))
      if (!yours && owner !== 'none')
        return `not yours: ${owner === 'you' ? 'it is where you work' : `${owner}, ${title}`}`
      if (is === 'used' || is === 'held') return text
      // Of an agent of the caller's, closing it commits that to its branch, which stays.
      if (is === 'work' && !yours) return `no chat's, but it holds work (${text}); ask the user`
    }
    const refused = asked.flatMap((id): Refused[] => {
      const reason = why(id)
      return reason ? [{ id, why: reason }] : []
    })
    const may = asked.filter(id => !refused.some(r => r.id === id))
    if (epoch < 0 || hub.epoch(caller.id) !== epoch) throw new Error('This run was stopped.')
    const done = may.length
      ? await hub.storage(machineId, { [act]: may, safe: may.filter(id => !hub.tasks.has(id)) })
      : { storage, refused: [] }
    const not = [...refused, ...done.refused]
    const did = may.filter(id => !done.refused.some(r => r.id === id))
    return [
      `${act === 'free' ? 'Freed' : 'Removed'}: ${did.join(', ') || 'none'}. ${space(done.storage?.free ?? storage.free)} free now.`,
      ...not.map(r => `Left ${r.id}: ${r.why}`),
    ].join('\n')
  }
  if (name === 'agents') {
    const latest = children()
      .filter(t => t.closed)
      .slice(-10)
    return children()
      .filter(t => !t.closed || latest.includes(t))
      .map(t => {
        const { id, role, status, closed } = t
        if (closed) return { id, role, status, closed, verdict: verdictOf(t), prompt: t.prompt.slice(0, 60) }
        return { ...summary(t), prompt: t.prompt.slice(0, 200) }
      })
  }
  // A finished agent's report, once its branch is in this repository if it ran on another machine; one under review is
  // still at it.
  const told = async (t: TaskState, tell: typeof report = brief) => ({
    ...(reviewing(hub, t)
      ? { ...summary(t), status: 'running' }
      : { ...tell(t), branchError: t.status === 'running' ? undefined : await hub.landed(t) }),
  })
  if (name === 'read') {
    const t = child(args.id)
    const full = await told(t, report)
    if (full.status !== 'running') hub.markRead(t)
    return full
  }
  if (name === 'wait') {
    const asked = Array.isArray(args.ids) ? args.ids.map(child) : children().filter(t => !settled(t) && !t.reviews)
    // Asked again with the same ids, those it already returned aren't the next to finish.
    const fresh = asked.filter(t => !settled(t))
    const waitFor = args.any === true && fresh.length ? fresh : asked
    // Or about to, on a message it got as it was being closed.
    const running = (t: TaskState) => t.status === 'running' || !!t.queue?.length || reviewing(hub, t)
    const waiting = () => (args.any === true ? waitFor.every(running) : waitFor.some(running))
    const deadline = Date.now() + Math.min(Number(args.timeout_seconds) || 300, 600) * 1000
    while (waitFor.length && waiting() && Date.now() < deadline && !gone()) await new Promise(r => setTimeout(r, 100))
    const reports = await Promise.all(waitFor.map(t => told(t)))
    // Its client gave up, so they stay unread for the next wait or a wake.
    if (gone()) return []
    // Like a CLI's subagents, they're done once their answer is in: it stays in this chat, their branches in git. One
    // that finished while a branch was on its way isn't in these reports, so it waits for the next.
    for (const t of new Set(waitFor))
      if (reports[waitFor.indexOf(t)].status !== 'running' && !running(t)) {
        hub.markRead(t)
        hub.close(t)
      }
    return reports
  }
  if (name === 'send') {
    const t = child(args.id)
    if (t.status === 'running' || t.queue?.length)
      return hub.pass(t, String(args.prompt ?? ''), sendingOf(args), root(hub, caller.id))
    const over = runRefused(hub, t)
    if (over) throw new Error(over)
    if (!args.prompt) throw new Error('Send a prompt: nothing runs there.')
    if (t.closed) {
      // Its worktree is made again; queued while it's still being removed.
      t.closed = false
      return hub.pass(t, String(args.prompt), {}, root(hub, caller.id))
    }
    if (!hub.send(t, String(args.prompt))) throw new Error(`Worker ${t.id}'s machine is offline.`)
    return summary(t)
  }
  if (name === 'orchestrators' || name === 'message') {
    // Its words would reach chats with more access than a paired computer's prompts may have.
    if (!hub.own(caller)) throw new Error(`${name} is only for the user's own chats.`)
    const text = String(args.text ?? '').trim()
    if (name === 'message') {
      const how = sendingOf(args)
      if (text.length > 20_000 || (!text && !how.withdraw && how.when !== 'interrupt'))
        throw new Error('Send a text of 1 to 20,000 characters.')
      return hub.message(caller, String(args.id), text, how)
    }
    const others = (await hub.orchestrators()).filter(o => o.id !== root(hub, caller.id))
    return others.map(({ key, ...o }) => o)
  }
  if (name === 'move_to_repo') return hub.move(caller, String(args.repo ?? ''))
  if (name === 'suggest') {
    if (caller.parentId || !hub.tasks.has(caller.id))
      throw new Error("Only a user's own chat can offer next steps; say them in your answer.")
    const steps = (Array.isArray(args.steps) ? args.steps : [])
      .map(s => String(s).trim().slice(0, 2000))
      .filter(Boolean)
    hub.suggest(caller, steps.slice(0, 5))
    return steps.length ? "Shown. Don't repeat them in your answer." : 'Cleared.'
  }
  if (name === 'wake')
    return hub.wake(caller, args.stop === true ? undefined : Number(args.delay_seconds), String(args.reason ?? ''))
  if (name === 'stop') {
    hub.stop(child(args.id))
    return 'Stopping.'
  }
  throw new Error(`Unknown tool ${name}.`)
}

type Request = { id?: number | string; method: string; params?: Args }

async function respond(hub: Hub, caller: TaskState, { method, params = {} }: Request, gone?: () => boolean) {
  if (method === 'initialize')
    return {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'machinefish', version: '0.1.0' },
    }
  if (method === 'ping') return {}
  if (method === 'tools/list') return { tools: offered(caller).map(([name, t]) => ({ name, ...t })) }
  if (method === 'tools/call')
    try {
      if (!offered(caller).some(([name]) => name === params.name)) throw new Error(`No tool ${params.name} here.`)
      const result = await call(hub, caller, String(params.name), (params.arguments ?? {}) as Args, gone)
      return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] }
    } catch (e) {
      return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
    }
}

/** MCP over plain HTTP (JSON responses, no sessions or streaming), for orchestrators and looping chats (see offered). */
export async function serveMcp(hub: Hub, caller: TaskState, req: IncomingMessage, res: ServerResponse) {
  let body = ''
  for await (const chunk of req) body += chunk
  const msg = JSON.parse(body) as Request
  // Notifications (no id) need no answer.
  if (msg.id === undefined) return res.writeHead(202).end()
  let gone = false
  res.on('close', () => (gone = true))
  const result = await respond(hub, caller, msg, () => gone)
  const reply = result ? { result } : { error: { code: -32601, message: `Unknown method ${msg.method}` } }
  res
    .writeHead(200, { 'content-type': 'application/json' })
    .end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...reply }))
}
