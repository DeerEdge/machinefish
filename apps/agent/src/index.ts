import { type ChildProcess, execFile, execFileSync, spawn as spawnProcess } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import {
  type Account,
  type AccountCommand,
  type Accounts,
  type AgentMessage,
  type Cli,
  type Config,
  type DirectoryEntry,
  EFFORTS,
  frame,
  HUB_PORT,
  type HubMessage,
  type MachineInfo,
  MODELS,
  type OS,
  PLUGIN_ID,
  type Proc,
  type Settings,
  type Task,
  type TaskEvent,
  unframe,
} from '@machinefish/protocol'
import { type IPty, spawn } from 'node-pty'
import { WebSocket } from 'ws'
import { claudeRateLimit, readUsage } from './usage.ts'

const HUB_URL = process.env.MACHINEFISH_HUB ?? `ws://127.0.0.1:${HUB_PORT}/agent`
const STATS_MS = 2000
const platforms: Record<string, OS> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }
const SHELL = process.env.SHELL ?? (process.platform === 'win32' ? 'powershell.exe' : 'bash')
// Started from another terminal, the agent inherits its identity (and Wave's session token); shells and runs
// it starts are machinefish's, not that terminal's.
for (const key of Object.keys(process.env))
  if (/^(WAVETERM|VSCODE|ITERM|KITTY|WEZTERM|GHOSTTY|ALACRITTY|TERM_SESSION_ID|LC_TERMINAL)/.test(key))
    delete process.env[key]
Object.assign(process.env, { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'machinefish' })
// Shells outlive the hub connection and the page, so a reload or hub restart reattaches to them by key; each keeps
// its recent output to replay. Detached shells beyond MAX_DETACHED are closed, oldest first.
type Shell = { pty: IPty; stream?: number; scrollback: string }
const shells = new Map<string, Shell>()
const streamShells = new Map<number, Shell>()
const SCROLLBACK = 256 * 1024
const MAX_DETACHED = 16
function detach(stream: number) {
  const shell = streamShells.get(stream)
  streamShells.delete(stream)
  if (shell?.stream === stream) shell.stream = undefined
}
const WORKTREES = path.join(os.homedir(), '.machinefish', 'worktrees')
let hub: WebSocket | undefined
// Tasks outlive a hub connection, so they report through whichever socket is current.
const send = (msg: AgentMessage) => hub?.readyState === WebSocket.OPEN && hub.send(JSON.stringify(msg))
const reportUsage = () =>
  readUsage().then(
    usage => send({ t: 'usage', usage }),
    e => console.error('usage:', e),
  )

// Kernel versions (Darwin 22.6.0, 6.8.0-generic) mean little to people, so ask for the product name where it's cheap.
function osVersion() {
  try {
    if (process.platform === 'darwin') return execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim()
    if (process.platform === 'linux')
      return readFileSync('/etc/os-release', 'utf8').match(/^PRETTY_NAME="?(.*?)"?$/m)?.[1]
  } catch {} // fall back to the kernel version
}

const info: MachineInfo = {
  id: process.env.MACHINEFISH_MACHINE ?? os.hostname().split('.')[0],
  os: platforms[process.platform] ?? 'Linux',
  osVersion: osVersion() ?? os.release(),
  arch: os.arch(),
  cpuModel: os.cpus()[0]?.model ?? 'unknown',
  cores: os.availableParallelism(),
  memTotal: os.totalmem(),
}

// CPU % is busy time over total time since the previous sample, per core and across all of them.
let last = os.cpus()
function cpuLoad() {
  const now = os.cpus()
  const deltas = now.map((c, i) => {
    const p = last[i]?.times ?? c.times
    const total = (Object.keys(c.times) as (keyof typeof c.times)[]).reduce((sum, k) => sum + c.times[k] - p[k], 0)
    return [total - (c.times.idle - p.idle), total]
  })
  last = now
  const percent = ([busy, total]: number[]) => (total ? Math.round((busy / total) * 100) : 0)
  return { cpu: percent(deltas.reduce(([b, t], [db, dt]) => [b + db, t + dt], [0, 0])), cores: deltas.map(percent) }
}

/** Bytes received and sent since boot across non-loopback interfaces. */
async function netTotals() {
  if (process.platform === 'linux')
    // "  eth0: rxBytes …7 more receive fields… txBytes …"
    return (await readFile('/proc/net/dev', 'utf8'))
      .split('\n')
      .slice(2)
      .map(l => l.trim().split(/[:\s]+/))
      .filter(f => f.length > 9 && f[0] !== 'lo')
      .reduce(([rx, tx], f) => [rx + Number(f[1]), tx + Number(f[9])], [0, 0])
  // Windows has no per-interface byte counters short of PowerShell; `netstat -e` sums them, Bytes on the first row.
  if (process.platform === 'win32')
    return (
      (await run('netstat', ['-e']))
        .match(/^\D+(\d+)\s+(\d+)\s*$/m)
        ?.slice(1)
        .map(Number) ?? [0, 0]
    )
  // One <Link#n> row per interface; read from the end because the Address column can be empty.
  return (await run('netstat', ['-ibn']))
    .split('\n')
    .map(l => l.trim().split(/\s+/))
    .filter(f => f[2]?.startsWith('<Link') && f[0] !== 'lo0')
    .reduce(([rx, tx], f) => [rx + Number(f.at(-5)), tx + Number(f.at(-2))], [0, 0])
}

let lastNet = { at: 0, rx: 0, tx: 0 }
async function netRates() {
  const [rx, tx] = await netTotals()
  const at = Date.now()
  // Counters reset when an interface goes away (and wrap at 4 GB on Windows), so a drop reads as zero, not negative.
  const rate = (now: number, prev: number) =>
    lastNet.at ? Math.max(0, Math.round(((now - prev) * 1000) / (at - lastNet.at))) : 0
  const rates = { netRx: rate(rx, lastNet.rx), netTx: rate(tx, lastNet.tx) }
  lastNet = { at, rx, tx }
  return rates
}

// /proc counts CPU time in USER_HZ ticks (100 on every mainstream architecture) and memory in pages.
const USER_HZ = 100
const PAGE = process.platform === 'linux' ? Number(execFileSync('getconf', ['PAGESIZE'], { encoding: 'utf8' })) : 0

/** Every process, with `time` its CPU seconds since it started. */
async function listProcs(): Promise<(Omit<Proc, 'cpu'> & { time: number })[]> {
  if (process.platform === 'linux') {
    const pids = (await readdir('/proc')).filter(d => /^\d+$/.test(d))
    const stats = await Promise.all(pids.map(pid => readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')))
    return stats.filter(Boolean).map(s => {
      // "pid (name) state …": the name can contain spaces and parentheses, so fields count from the last ')'.
      const f = s.slice(s.lastIndexOf(')') + 2).split(' ')
      const name = s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'))
      const time = (Number(f[11]) + Number(f[12])) / USER_HZ
      return { pid: Number.parseInt(s, 10), name, time, mem: Number(f[21]) * PAGE, threads: Number(f[17]) }
    })
  }
  if (process.platform === 'win32') {
    const cmd =
      "Get-Process | Select-Object Id,ProcessName,CPU,WorkingSet64,@{n='T';e={$_.Threads.Count}} | ConvertTo-Json"
    const procs = JSON.parse(await run('powershell.exe', ['-NoProfile', '-Command', cmd]))
    // CPU is null for processes we may not inspect.
    return procs.map((p: { Id: number; ProcessName: string; CPU: number | null; WorkingSet64: number; T: number }) => ({
      pid: p.Id,
      name: p.ProcessName,
      time: p.CPU ?? 0,
      mem: p.WorkingSet64,
      threads: p.T,
    }))
  }
  // macOS ps has no thread count column, so threads are counted afterwards for the top few only.
  return (await run('ps', ['-axo', 'pid=,time=,rss=,comm='])).split('\n').map(l => {
    const [pid, time, rss, ...comm] = l.trim().split(/\s+/)
    const seconds = time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
    return { pid: Number(pid), name: path.basename(comm.join(' ')), time: seconds, mem: Number(rss) * 1024, threads: 0 }
  })
}

let lastProcs = { at: 0, times: new Map<number, number>() }
/** The 10 busiest processes since the previous call; none on the first, which has nothing to compare with. */
async function topProcs() {
  const procs = await listProcs()
  const at = Date.now()
  const seconds = (at - lastProcs.at) / 1000
  const top = lastProcs.at
    ? procs
        .map(({ time, ...p }) => ({
          ...p,
          cpu: Math.round(((time - (lastProcs.times.get(p.pid) ?? time)) / seconds) * 1000) / 10,
        }))
        .sort((a, b) => b.cpu - a.cpu)
        .slice(0, 10)
    : []
  lastProcs = { at, times: new Map(procs.map(p => [p.pid, p.time])) }
  if (process.platform === 'darwin' && top.length) {
    // `ps -M` prints a row per thread, each ending in its process id.
    const rows = (await run('ps', ['-M', '-o', 'pid=', '-p', top.map(p => p.pid).join(',')])).split('\n')
    for (const p of top) p.threads = rows.filter(r => r.trim().split(/\s+/).at(-1) === String(p.pid)).length
  }
  return top
}

// Listing processes costs far more than the rest, so it runs every third sample and the last list is reused between.
// Each sample finishes before the next is scheduled, so a slow one delays the next rather than overlapping it.
let procs: Proc[] = []
async function sample(n: number) {
  const [net, top] = await Promise.all([
    netRates().catch(e => {
      console.error('network stats:', e)
      return { netRx: 0, netTx: 0 }
    }),
    n % 3
      ? procs
      : topProcs().catch(e => {
          console.error('process list:', e)
          return procs
        }),
  ])
  procs = top
  const memUsed = os.totalmem() - os.freemem()
  send({ t: 'stats', ...cpuLoad(), memUsed, load: os.loadavg(), uptime: os.uptime(), ...net, procs })
  setTimeout(() => sample(n + 1), STATS_MS)
}

const expandHome = (p: string) => p.replace(/^~(?=$|\/)/, os.homedir())

// The browser may only start a shell inside a task's worktree; any other folder it names gets home instead.
function shellDir(dir = '') {
  try {
    const real = realpathSync(expandHome(dir))
    const rel = path.relative(realpathSync(WORKTREES), real)
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return real
  } catch {
    // missing folder: fall through to home
  }
  return os.homedir()
}

const run = (cmd: string, args: string[], cwd?: string, timeout?: number) =>
  promisify(execFile)(cmd, args, { cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 64 << 20 }).then(r =>
    r.stdout.trim(),
  )
const errorText = (e: unknown) => String((e as { stderr?: string }).stderr || e).trim()
const MAX_DIFF = 2 << 20
const opening = new Set<string>()
// Git refuses concurrent writes to a repo's config, so tasks starting together take turns writing; a lock held
// by another process (another agent on this host, the user's own git) is retried briefly.
let gitWrites = Promise.resolve()
function gitWrite(args: string[], cwd: string) {
  const attempt = (tries: number): Promise<string> =>
    run('git', args, cwd).catch(async e => {
      if (!tries || !/could not lock|\.lock': File exists/.test(errorText(e))) throw e
      await new Promise(r => setTimeout(r, 100 + Math.random() * 200))
      return attempt(tries - 1)
    })
  const done = gitWrites.then(() => attempt(10))
  gitWrites = done.then(
    () => {},
    () => {},
  )
  return done
}

// Recorded at creation: the branch the task forked from, or the commit if HEAD was detached.
const baseKey = (id: string) => `branch.machinefish/${id}.machinefishbase`
// Kept with the branch rather than in memory so follow-ups still resume the conversation after an agent restart.
const sessionKey = (id: string) => `branch.machinefish/${id}.machinefishsession`
const children = new Map<string, ChildProcess>()
// A run outliving its agent can't report anything, so stop runs with it (node --watch restarts send SIGTERM).
process.once('SIGTERM', () => {
  for (const child of children.values()) child.kill()
  process.exit()
})
const report = (id: string, event: TaskEvent) =>
  send({ t: 'task.event', id, event: { ...event, uuid: crypto.randomUUID() } })

/** Everything the task changed relative to its base, untracked files included. */
async function taskDiff(id: string) {
  const dir = path.join(WORKTREES, id)
  await run('git', ['add', '--all', '--intent-to-add'], dir)
  // merge-base, not the recorded commit, so a rebase in the worktree doesn't pull upstream commits into the diff.
  const base = await run('git', ['merge-base', await run('git', ['config', baseKey(id)], dir), 'HEAD'], dir)
  const diff = await run('git', ['diff', base], dir)
  return diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n… diff truncated` : diff
}

/** Commits whatever the worktree holds, titled with the prompt's first line. */
async function commitAll(dir: string, prompt: string) {
  await run('git', ['add', '--all'], dir)
  const title = prompt.trim().split('\n')[0].slice(0, 72)
  if (await run('git', ['status', '--porcelain'], dir)) await run('git', ['commit', '-m', title], dir)
}

async function openPr(task: Task) {
  if (opening.has(task.id)) return
  opening.add(task.id)
  const dir = path.join(WORKTREES, task.id)
  try {
    await commitAll(dir, task.prompt)
    await run('git', ['push', '-u', 'origin', `machinefish/${task.id}`], dir)
    const base = await run('git', ['config', baseKey(task.id)], dir)
    const onto = /^[0-9a-f]{40}$/.test(base) ? [] : ['--base', base]
    const url = await run('gh', ['pr', 'create', '--fill', '--head', `machinefish/${task.id}`, ...onto], dir)
    report(task.id, { type: 'pr', url })
  } catch (e) {
    report(task.id, { type: 'error', message: errorText(e) })
  } finally {
    opening.delete(task.id)
  }
}

const MCP_URL = HUB_URL.replace(/^ws/, 'http').replace(/\/agent$/, '/mcp')
// Permission rules match a command's start, so chained, piped or flagged forms of an allowed command fall through to
// an approval that a headless run can't give: seen when agents tried `pnpm -s typecheck && pnpm -s lint | tail`.
const ONE_COMMAND = `Run each shell command on its own, written plainly (for example \`pnpm typecheck\`, then \
\`pnpm lint\`): chaining with && or ;, pipes, redirects or extra flags make it need an approval you cannot get.`
const ORCHESTRATOR = `You are a machinefish orchestrator. Plan the work, then delegate independent parts to worker \
agents with the machinefish tools: start_worker runs each in parallel in its own git worktree and branch, on this \
machine or another one; use wait, read and send to follow up. Workers commit to their branches, so you can merge \
them (git merge machinefish/<id>) into yours. Do small things yourself and review what workers return. Before \
you finish, commit and run start_verifier on your branch; fix or delegate what it finds until it passes. End \
with a summary. ${ONE_COMMAND}`
const WORKER = (commit: string) => `You are a machinefish worker: an orchestrator gave you this task and sees only \
your final message. Work in your worktree, ${commit}, and end with a short summary of what you did and anything \
left undone.`
const VERIFIER = `You are a machinefish verifier. Strictly check, and never change, the code in your worktree: the \
branch under review. Run its type checks, linters and tests (install dependencies first if needed), check it \
against the repository's rules (CLAUDE.md, contributing docs, conventions), and review it for security problems \
(injection, secrets, unsafe input handling, missing auth). End with one line, exactly "VERDICT: PASS" or \
"VERDICT: FAIL", then the findings (file:line, problem, fix), most severe first. ${ONE_COMMAND}`
// Commands a verifier may run. Default mode refuses everything else, writes included, since headless runs can't ask.
const CHECKS = [
  ...['install', 'typecheck', 'lint', 'test', 'build', 'run'].flatMap(c => [`Bash(pnpm ${c}:*)`, `Bash(npm ${c}:*)`]),
  'Bash(npm ci:*)',
  'Bash(npx tsc:*)',
  'Bash(cargo check:*)',
  'Bash(cargo clippy:*)',
  'Bash(cargo test:*)',
  'Bash(go vet:*)',
  'Bash(go test:*)',
  'Bash(git diff:*)',
  'Bash(git log:*)',
  'Bash(git show:*)',
]

/** Tells a run its role and what it may do; orchestrators also get the hub's tools, under their own token. */
// Headless runs can't approve tools, so orchestrators and workers may use the MCP servers of installed plugins:
// the user installed them for agents to use. Verifiers keep to their checks.
async function pluginTools() {
  const file = path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json')
  const json = (f: string) =>
    readFile(f, 'utf8')
      .then(JSON.parse)
      .catch(() => ({}))
  const servers = (v: unknown) => (v && typeof v === 'object' ? Object.keys(v) : []) // plugin.json may give a path
  const rules = new Set<string>()
  for (const [id, installs] of Object.entries<{ installPath: string }[]>((await json(file)).plugins ?? {}))
    for (const { installPath } of installs) {
      const mcp = await json(path.join(installPath, '.mcp.json'))
      const manifest = await json(path.join(installPath, '.claude-plugin', 'plugin.json'))
      for (const server of [...servers(mcp.mcpServers ?? mcp), ...servers(manifest.mcpServers)])
        rules.add(`mcp__plugin_${id.split('@')[0]}_${server}`)
    }
  return [...rules]
}

async function roleArgs(task: Task, token?: string) {
  if (task.role === 'verifier')
    return ['--permission-mode', 'default', '--append-system-prompt', VERIFIER, '--allowedTools', ...CHECKS]
  // acceptEdits: file edits (and filesystem-only shell commands) in the worktree run unprompted; anything else
  // needs a permission rule, since headless runs cannot ask.
  const commits = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(git add:*)', 'Bash(git commit:*)']
  // Workers also run the project's checks, so they can test what they wrote.
  const plugins = await pluginTools()
  if (task.role === 'worker' || !token)
    return [
      ...commits,
      ...CHECKS,
      ...plugins,
      '--append-system-prompt',
      `${WORKER('commit your changes to your branch with a clear message')} ${ONE_COMMAND}`,
    ]
  const servers = { machinefish: { type: 'http', url: MCP_URL, headers: { Authorization: `Bearer ${token}` } } }
  return [
    ...commits,
    '--append-system-prompt',
    ORCHESTRATOR,
    '--mcp-config',
    JSON.stringify({ mcpServers: servers }),
    '--allowedTools',
    'mcp__machinefish',
    'Bash(git merge:*)',
    ...plugins,
  ]
}

// The hub checks these too, but this is where they reach a command line. Codex has no effort flag, only its config key.
const modelArgs = ({ model, effort, cli = 'claude' }: Task) => [
  ...(model && MODELS[cli].includes(model) ? ['--model', model] : []),
  ...(!effort || !EFFORTS.includes(effort)
    ? []
    : cli === 'codex'
      ? ['-c', `model_reasoning_effort="${effort}"`]
      : ['--effort', effort]),
]

const fail = (id: string, message: string) => {
  report(id, { type: 'error', message })
  send({ t: 'task.exit', id, ok: false })
}

const saveSession = (id: string, session: unknown) =>
  gitWrite(['config', sessionKey(id), String(session)], path.join(WORKTREES, id)).catch(e =>
    report(id, { type: 'error', message: errorText(e) }),
  )

/** Runs an agent CLI in the task's worktree, handing each JSON line it prints to `onEvent`; `after` runs once it
 * exits cleanly, and the task counts as done only if that succeeds too. */
function spawnRun(
  id: string,
  cmd: Cli,
  args: string[],
  onEvent: (event: TaskEvent) => void,
  after?: () => Promise<unknown>,
) {
  const child = spawnProcess(cmd, args, { cwd: path.join(WORKTREES, id), stdio: ['ignore', 'pipe', 'inherit'] })
  children.set(id, child)
  createInterface({ input: child.stdout }).on('line', line => {
    let event: TaskEvent
    try {
      event = JSON.parse(line)
    } catch {
      return // not JSON: nothing to show
    }
    onEvent(event)
  })
  child.on('error', e => report(id, { type: 'error', message: e.message })) // 'close' still follows
  // A stopped run has no exit code, so it counts as failed.
  child.on('close', async code => {
    let ok = code === 0
    if (ok && after)
      ok = await after().then(
        () => true,
        e => {
          report(id, { type: 'error', message: errorText(e) })
          return false
        },
      )
    children.delete(id)
    send({ t: 'task.exit', id, ok })
  })
}

function claude(id: string, args: string[]) {
  spawnRun(id, 'claude', [...args, '--output-format', 'stream-json', '--verbose'], event => {
    if (event.type === 'system' && event.subtype === 'init') saveSession(id, event.session_id)
    if (event.type === 'rate_limit_event') {
      claudeRateLimit(event)
      reportUsage()
    }
    send({ t: 'task.event', id, event })
  })
}

type CodexItem = {
  id: string
  type: string
  text?: string
  command?: string
  aggregated_output?: string
  status?: string
  changes?: { path: string; kind: string }[]
}

/** A Codex worker, new or resumed. Its sandbox may write only the worktree, which leaves out the repository's .git, so
 * it can't commit; its changes are committed for it when it finishes. It never asks for approval: nobody could answer.
 * `-c`, since `exec resume` has no sandbox flag. */
function codex(task: Task, prompt: string, session?: string) {
  const dir = path.join(WORKTREES, task.id)
  const args = [
    '--json',
    ...modelArgs(task),
    '-c',
    'sandbox_mode="workspace-write"',
    '-c',
    'approval_policy="never"',
    '--',
  ]
  const role = WORKER('leave your changes uncommitted (machinefish commits them to your branch when you finish)')
  const runId = crypto.randomUUID() // item ids restart with each run, but the chat matches results to calls by id
  let answer = ''
  const tool = (content: Record<string, unknown>) => ({
    type: content.type === 'tool_use' ? 'assistant' : 'user',
    message: { content: [content] },
  })
  // Translated into Claude's stream-json shape, which the chat and the hub's tools read.
  const translate = (e: TaskEvent): TaskEvent | undefined => {
    const item = e.item as CodexItem | undefined
    if (e.type === 'thread.started') saveSession(task.id, e.thread_id)
    else if (e.type === 'turn.completed')
      return { type: 'result', subtype: 'success', is_error: false, result: answer, usage: e.usage }
    else if (e.type === 'turn.failed') return { type: 'error', message: (e.error as { message?: string })?.message }
    else if (e.type === 'error') return e
    else if (item?.type === 'agent_message' && e.type === 'item.completed') {
      answer = item.text ?? ''
      return { type: 'assistant', message: { content: [{ type: 'text', text: answer }] } }
    } else if (item?.type === 'command_execution' || item?.type === 'file_change') {
      const id = `${runId}-${item.id}`
      if (e.type === 'item.started') {
        const call = item.command
          ? { name: 'Bash', input: { command: item.command } }
          : { name: 'apply_patch', input: { path: item.changes?.map(c => c.path).join(' ') } }
        return tool({ type: 'tool_use', id, ...call })
      }
      if (e.type !== 'item.completed') return
      const content = item.aggregated_output ?? item.changes?.map(c => `${c.kind} ${c.path}`).join('\n')
      return tool({ type: 'tool_result', tool_use_id: id, is_error: item.status !== 'completed', content })
    }
  }
  spawnRun(
    task.id,
    'codex',
    ['exec', ...(session ? ['resume', ...args, session, prompt] : [...args, `${role}\n\n${prompt}`])],
    e => {
      const event = translate(e)
      if (event) report(task.id, event)
    },
    () => commitAll(dir, prompt),
  )
}

async function runTask(task: Task, token?: string) {
  const dir = path.join(WORKTREES, task.id)
  try {
    const repo = expandHome(task.repo)
    const base =
      task.ref ??
      (await run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], repo).catch(() =>
        run('git', ['rev-parse', 'HEAD'], repo),
      ))
    // --end-of-options: a ref is data, never a flag.
    const start = task.ref ? ['--end-of-options', dir, task.ref] : [dir]
    await gitWrite(['worktree', 'add', '-b', `machinefish/${task.id}`, ...start], repo)
    await gitWrite(['config', baseKey(task.id), base], repo)
  } catch (e) {
    return fail(task.id, errorText(e))
  }
  if (task.cli === 'codex') codex(task, task.prompt)
  else claude(task.id, ['-p', task.prompt, ...modelArgs(task), ...(await roleArgs(task, token))])
}

async function continueTask(task: Task, prompt: string, token?: string) {
  try {
    const session = await run('git', ['config', sessionKey(task.id)], path.join(WORKTREES, task.id))
    if (task.cli === 'codex') return codex(task, prompt, session)
    claude(task.id, ['-p', prompt, '--resume', session, ...modelArgs(task), ...(await roleArgs(task, token))])
  } catch (e) {
    fail(task.id, errorText(e))
  }
}

const SKILLS = path.join(os.homedir(), '.claude', 'skills')

/** Opted in, Claude Code's own cleanupPeriodDays follows the hub's retention; other settings are kept as they are. */
async function claudeRetention({ retentionDays, claudeCleanup }: Settings) {
  if (!claudeCleanup || !retentionDays) return
  const file = path.join(os.homedir(), '.claude', 'settings.json')
  const current = await readFile(file, 'utf8').then(JSON.parse, (e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return {}
    throw e
  })
  if (current.cleanupPeriodDays === retentionDays) return
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify({ ...current, cleanupPeriodDays: retentionDays }, null, 2)}\n`)
}
// Account skills (skills/synced) and built-in plugins arrive with Claude itself, so only the rest is shared.
const own = (rel: string) => !rel.startsWith(`synced${path.sep}`)
// Plugin commands share one queue and nobody can answer a prompt here, so a stuck one must not hold up the rest.
const INSTALL_TIMEOUT = 5 * 60_000

// Claude's own plugin directory isn't listed among the marketplaces, yet its plugins install anywhere.
const DIRECTORY = 'anthropic-plugin-directory'

/** This machine's plugins from marketplaces, the marketplaces, and the user's own skill files. */
async function readConfig(): Promise<Config> {
  const list = async (args: string[]) =>
    JSON.parse(await run('claude', [...args, '--json'], undefined, INSTALL_TIMEOUT)) as Record<string, string>[]
  const marketplaces = Object.fromEntries(
    (await list(['plugin', 'marketplace', 'list'])).map(m => [m.name, m.repo ?? m.url ?? m.path]),
  )
  // User scope only: applyConfig installs what's shared at user scope, which would spread one repo's plugins everywhere.
  const plugins = (await list(['plugin', 'list']))
    .filter(p => !p.scope || p.scope === 'user')
    .map(p => p.id)
    .filter(id => id.endsWith(`@${DIRECTORY}`) || Object.hasOwn(marketplaces, id.split('@')[1]))
  const skills: Record<string, string> = {}
  for (const f of await readdir(SKILLS, { recursive: true, withFileTypes: true }).catch(() => [])) {
    const file = path.join(f.parentPath, f.name)
    if (!f.isFile() || !own(path.relative(SKILLS, file))) continue
    const data = await readFile(file)
    if (data.length < 1 << 20) skills[path.relative(SKILLS, file)] = data.toString('base64')
  }
  return { plugins, marketplaces, skills }
}

type Listed = { id: string; pluginId: string; description?: string; installCount?: number; installPath: string }
/** Every plugin the marketplaces offer, cut down to what the Plugins search shows (the full list is megabytes). */
async function readDirectory() {
  const { installed, available } = JSON.parse(
    await run('claude', ['plugin', 'list', '--json', '--available'], undefined, INSTALL_TIMEOUT),
  ) as { installed: Listed[]; available: Listed[] }
  type Holds = { mcp?: unknown; skills?: unknown }
  const entry = (id: string, description = '', installs?: number, holds: Holds = {}): DirectoryEntry => ({
    id,
    // Cut at a word, marked, rather than mid-word.
    description: description.length > 200 ? `${description.slice(0, 200).replace(/\s+\S*$/, '')}…` : description,
    installs,
    mcp: holds.mcp ? true : undefined,
    skills: holds.skills ? true : undefined,
  })
  // Claude Code caches what each official plugin holds; other directory plugins say so only once installed.
  // It also counts installs, which the CLI leaves out for installed plugins.
  type Cached = { unique_installs?: number; components?: { mcpServers?: unknown[]; skills?: unknown[] } }
  const cached: Record<string, Cached> = await readFile(
    path.join(os.homedir(), '.claude', 'plugins', 'plugin-catalog-cache.json'),
    'utf8',
  ).then(
    text => JSON.parse(text).catalog?.plugins ?? {},
    () => ({}),
  )
  // The CLI leaves out what's installed here, so those come from each plugin's own manifest and files; built-in and
  // synced ones come from no marketplace and can't be installed.
  const markets = new Set(available.map(p => p.pluginId.split('@')[1]))
  const mine = installed
    .filter(p => markets.has(p.id.split('@')[1]))
    .map(async p => {
      const files = await readdir(p.installPath).catch((): string[] => [])
      const m = await readFile(path.join(p.installPath, '.claude-plugin', 'plugin.json'), 'utf8')
        .then(JSON.parse)
        .catch(() => ({}))
      return entry(p.id, m.description, cached[p.id]?.unique_installs, {
        mcp: m.mcpServers || files.includes('.mcp.json'),
        skills: m.skills || files.includes('skills'),
      })
    })
  const listed = available.map(p => {
    const c = cached[p.pluginId]?.components
    return entry(p.pluginId, p.description, p.installCount, { mcp: c?.mcpServers?.length, skills: c?.skills?.length })
  })
  return [...new Map([...(await Promise.all(mine)), ...listed].map(e => [e.id, e])).values()]
}

/** Adds what other machines have and this one lacks; never removes or overwrites anything. */
async function applyConfig(shared: Config) {
  const mine = await readConfig()
  let added = false
  const step = (what: string, args: string[]) =>
    run('claude', args, undefined, INSTALL_TIMEOUT).then(
      () => {
        added = true
      },
      e => console.error(`${what}:`, errorText(e)),
    )
  for (const [rel, data] of Object.entries(shared.skills)) {
    const file = path.resolve(SKILLS, rel)
    if (rel in mine.skills || !own(rel) || !file.startsWith(SKILLS + path.sep)) continue
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'), { flag: 'wx' }).then(() => {
      added = true
    }, console.error)
  }
  // Other machines' configs reach the command line, so nothing in them may pass as a flag.
  for (const [name, source] of Object.entries(shared.marketplaces))
    if (!Object.hasOwn(mine.marketplaces, name) && !String(source).startsWith('-'))
      await step(`marketplace ${name}`, ['plugin', 'marketplace', 'add', source])
  // User scope: synced plugins are there for every project, as skills should be. Plugins whose marketplace declares a
  // command to run need it accepted, which is left to the user (the install fails and is logged).
  for (const id of shared.plugins)
    if (!mine.plugins.includes(id) && PLUGIN_ID.test(id))
      await step(`plugin ${id}`, ['plugin', 'install', id, '--scope', 'user'])
  if (added) send({ t: 'config', config: await readConfig() })
}
let applying = Promise.resolve()

/** Installs a plugin at user scope, or project scope in `repo`; the agent executes it, so it checks the input again. */
async function installPlugin(plugin: string, repo?: string) {
  if (typeof plugin !== 'string' || !PLUGIN_ID.test(plugin)) throw new Error(`not a plugin id: ${plugin}`)
  let cwd: string | undefined
  if (repo !== undefined) {
    // Only ever the child's cwd, never an argument, so a path can't pass as a flag.
    cwd = expandHome(String(repo))
    if (!path.isAbsolute(cwd)) throw new Error(`not an absolute path: ${repo}`)
    cwd = await realpath(cwd)
    if (!(await stat(cwd)).isDirectory()) throw new Error(`not a folder: ${repo}`)
  }
  await run('claude', ['plugin', 'install', plugin, '--scope', cwd ? 'project' : 'user'], cwd, INSTALL_TIMEOUT)
}

type Output = { code?: unknown; stdout?: string; stderr?: string }
// Both CLIs exit non-zero when signed out, so the output is read either way.
const status = (cmd: string, args: string[]) =>
  promisify(execFile)(cmd, args, { timeout: 30_000 }).then(
    r => `${r.stdout}${r.stderr}`,
    (e: Output) => (e.code === 'ENOENT' ? '' : `${e.stdout ?? ''}${e.stderr ?? ''}`),
  )

/** Each CLI's sign-in, from its own status command; a CLI that isn't installed (or too old to say) has no entry. */
async function readAccounts(): Promise<Accounts> {
  const [claude, codex] = await Promise.all([
    status('claude', ['auth', 'status', '--json']),
    status('codex', ['login', 'status']),
  ])
  const accounts: Accounts = {}
  try {
    const c = JSON.parse(claude)
    // oauth_token: a subscription token from `claude setup-token`. Absent fields are null.
    const methods: Record<string, Account['method']> = {
      'claude.ai': 'subscription',
      oauth_token: 'subscription',
      api_key: 'api-key',
    }
    const method = c.loggedIn ? (methods[c.authMethod] ?? 'other') : 'none'
    accounts.claude = { method, plan: c.subscriptionType ?? undefined, email: c.email ?? undefined }
  } catch {}
  // "Logged in using ChatGPT", "Logged in using an API key - sk-…" (never passed on) or "Not logged in".
  if (/Not logged in/.test(codex)) accounts.codex = { method: 'none' }
  else if (/ChatGPT/.test(codex)) accounts.codex = { method: 'subscription' }
  else if (/API key/i.test(codex)) accounts.codex = { method: 'api-key' }
  else if (/Logged in/.test(codex)) accounts.codex = { method: 'other' }
  return accounts
}
// The commands a terminal may run instead of a shell; the browser names one, and anything else is refused.
const ACCOUNT_COMMANDS: Record<AccountCommand, string[]> = {
  'claude auth login': ['claude', 'auth', 'login'],
  'claude auth login --console': ['claude', 'auth', 'login', '--console'],
  'claude auth logout': ['claude', 'auth', 'logout'],
  'codex login': ['codex', 'login'],
  'codex login --device-auth': ['codex', 'login', '--device-auth'],
  // Codex takes a key only on stdin; reading it unechoed keeps it out of the terminal's output and scrollback.
  'codex login --with-api-key': [
    'sh',
    '-c',
    'printf "Paste your OpenAI API key, then press Enter: "; stty -echo; read -r key; stty echo; echo; printf %s "$key" | codex login --with-api-key',
  ],
  'codex logout': ['codex', 'logout'],
}
const reportAccounts = () => readAccounts().then(accounts => send({ t: 'accounts', accounts }))

function connect(attempt = 0) {
  // A hub on another computer lets the agent in only with its join token.
  const token = process.env.MACHINEFISH_TOKEN
  const ws = new WebSocket(HUB_URL, token ? { headers: { authorization: `Bearer ${token}` } } : {})
  hub = ws

  ws.on('open', () => {
    attempt = 0
    console.log(`connected to ${HUB_URL} as ${info.id}`)
    send({ t: 'hello', machine: info, running: [...children.keys()] })
    reportAccounts()
    readConfig().then(
      config => send({ t: 'config', config }),
      e => console.error('config:', errorText(e)),
    )
    reportUsage()
  })
  ws.on('message', (data, binary) => {
    if (binary) {
      const { stream, data: bytes } = unframe(data as Buffer)
      return streamShells.get(stream)?.pty.write(Buffer.from(bytes))
    }
    const msg = JSON.parse(String(data)) as HubMessage
    if (msg.t === 'settings') claudeRetention(msg.settings).catch(e => console.error('settings:', errorText(e)))
    else if (msg.t === 'config') applying = applying.then(() => applyConfig(msg.config)).catch(console.error)
    else if (msg.t === 'plugin.install') {
      const { plugin, repo } = msg
      // Queued behind applyConfig: both write Claude's plugin files.
      applying = applying
        .then(() => installPlugin(plugin, repo))
        .then(
          async () => {
            send({ t: 'plugin.result', plugin, repo })
            send({ t: 'config', config: await readConfig() })
          },
          e => {
            send({ t: 'plugin.result', plugin, repo, error: errorText(e) })
          },
        )
        .catch(console.error)
    } else if (msg.t === 'plugins.directory')
      readDirectory().then(
        plugins => send({ t: 'plugins.directory', plugins }),
        e => console.error('directory:', errorText(e)),
      )
    else if (msg.t === 'task.start') runTask(msg.task, msg.token)
    else if (msg.t === 'task.send') continueTask(msg.task, msg.prompt, msg.token)
    else if (msg.t === 'task.stop') children.get(msg.id)?.kill()
    else if (msg.t === 'task.pr') openPr(msg.task)
    else if (msg.t === 'task.diff')
      taskDiff(msg.id).then(
        diff => send({ t: 'task.diff', id: msg.id, diff }),
        e => send({ t: 'task.diff', id: msg.id, diff: '', error: errorText(e) }),
      )
    else if (msg.t === 'term.open') {
      let shell = shells.get(msg.key)
      if (shell) {
        if (shell.stream !== undefined) detach(shell.stream)
        shell.pty.resize(msg.cols, msg.rows)
        if (shell.scrollback) ws.send(frame(msg.stream, Buffer.from(shell.scrollback)))
      } else {
        const allowed = typeof msg.command === 'string' && Object.hasOwn(ACCOUNT_COMMANDS, msg.command)
        if (msg.command !== undefined && !allowed) return send({ t: 'term.exit', stream: msg.stream })
        const detached = [...shells.entries()].filter(([, s]) => s.stream === undefined)
        if (detached.length >= MAX_DETACHED) detached[0][1].pty.kill()
        const [file, ...args] = msg.command ? ACCOUNT_COMMANDS[msg.command] : [SHELL]
        const pty = spawn(file, args, { cols: msg.cols, rows: msg.rows, cwd: shellDir(msg.cwd), env: process.env })
        const s: Shell = { pty, scrollback: '' }
        shell = s
        shells.set(msg.key, s)
        pty.onData(d => {
          s.scrollback = (s.scrollback + d).slice(-SCROLLBACK)
          if (s.stream !== undefined && hub?.readyState === WebSocket.OPEN) hub.send(frame(s.stream, Buffer.from(d)))
        })
        pty.onExit(() => {
          shells.delete(msg.key)
          if (msg.command) reportAccounts()
          if (s.stream === undefined) return
          streamShells.delete(s.stream)
          send({ t: 'term.exit', stream: s.stream })
        })
      }
      shell.stream = msg.stream
      streamShells.set(msg.stream, shell)
    } else if (msg.t === 'term.resize') streamShells.get(msg.stream)?.pty.resize(msg.cols, msg.rows)
    else if (msg.t === 'term.kill') shells.get(msg.key)?.pty.kill()
    else detach(msg.stream)
  })
  // Logged once per outage; retries follow via 'close'.
  ws.on('error', e => {
    if (!attempt) console.error(`can't connect to ${HUB_URL}: ${e.message}`)
  })
  ws.on('close', () => {
    for (const stream of [...streamShells.keys()]) detach(stream)
    // Exponential backoff with jitter so many agents don't reconnect in lockstep after a hub restart.
    const delay = Math.min(30_000, 1000 * 2 ** attempt) * (0.8 + Math.random() * 0.4)
    setTimeout(() => connect(attempt + 1), delay)
  })
}

connect()
sample(0)
setInterval(reportUsage, 60_000)
setInterval(reportAccounts, 5 * 60_000)
