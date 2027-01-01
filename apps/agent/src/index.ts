import { type ChildProcess, execFile, execFileSync, spawn as spawnProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify, stripVTControlCharacters } from 'node:util'
import {
  type Account,
  type AccountCommand,
  type Accounts,
  type AgentMessage,
  type Bounced,
  type Branch,
  type CarryOn,
  CHATS_FOLDER,
  type ChatAccess,
  CLAUDE_TRIGGER,
  type Cli,
  type CloudStep,
  CODEX_GITHUB,
  type Config,
  cloneTarget,
  DEFAULT_FOLDER,
  type DirectoryEntry,
  type Folder,
  findModel,
  frame,
  type GithubCheck,
  HUB_PORT,
  type HubMessage,
  type Image,
  interactiveArgs,
  MAX_BUNDLE,
  type MachineInfo,
  MCP_NAME,
  type McpChange,
  type McpServer,
  type Moved,
  type OS,
  originOf,
  PLUGIN_ID,
  type Port,
  PROVIDERS,
  type Proc,
  questionKeys,
  type Repo,
  type Runtimes,
  type Settings,
  type SharedMessage,
  type Task,
  type TaskEvent,
  type TaskReport,
  type TerminalCommand,
  type TerminalSession,
  unframe,
} from '@machinefish/protocol'
import { stayAwake } from '@machinefish/protocol/awake'
import { pipes } from '@machinefish/protocol/pipe'
import { type IPty, spawn } from 'node-pty'
import { WebSocket } from 'ws'
import { gitAct, gitShow, gitView } from './git.ts'
import {
  type CodexOrchestrator,
  cloudArgs,
  cloudError,
  cloudPrompt,
  codexArgs,
  codexEvents,
  modelArgs,
  roleArgs,
  toml,
  UNSANDBOXED,
} from './harness.ts'
import {
  follow,
  pastEvents,
  pastSessions,
  pastTranscript,
  pendingQuestion,
  projectOf,
  sessionFile,
  terminalSessions,
} from './sessions.ts'
import { baseKey, hubFile, openStorage, TASK_ID } from './storage.ts'
import { claudeRateLimit, claudeUsage, readUsage } from './usage.ts'

const HUB_URL = process.env.MACHINEFISH_HUB ?? `ws://127.0.0.1:${HUB_PORT}/agent`
const STATS_MS = 2000
const platforms: Record<string, OS> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }
const SHELL = process.env.SHELL ?? (process.platform === 'win32' ? 'powershell.exe' : 'bash')
// Started from another terminal, the agent inherits its identity (and Wave's session token); shells and runs
// it starts are machinefish's, not that terminal's.
for (const key of Object.keys(process.env))
  if (/^(WAVETERM|VSCODE|ITERM|KITTY|WEZTERM|GHOSTTY|ALACRITTY|TERM_SESSION_ID|LC_TERMINAL)/.test(key))
    delete process.env[key]
// Where the CLIs machinefish installs go; the user's own come first.
const BIN = path.join(os.homedir(), '.machinefish/bin')
process.env.PATH = [process.env.PATH, BIN, path.join(os.homedir(), '.local/bin')].join(path.delimiter)
Object.assign(process.env, { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'machinefish' })
// Claude gives up on an MCP tool after 60 s, and machinefish's wait blocks for up to 600.
process.env.MCP_TOOL_TIMEOUT ||= '660000'
// Shells outlive the hub connection and the page, so a reload or hub restart reattaches to them by key; each keeps
// its recent output to replay. Detached shells beyond MAX_DETACHED are closed, oldest first. `command`: a CLI run
// in place of a shell, which isn't restored. `unsaved`: output not yet in its file (see OUTPUT), and
// `written`: that file's size.
type Shell = {
  pty: IPty
  stream?: number
  scrollback: string
  unsaved: string
  written?: number
  cwd?: string
  command?: TerminalCommand
  token?: string
}
const shells = new Map<string, Shell>()
const streamShells = new Map<number, Shell>()
const SCROLLBACK = 256 * 1024
const MAX_DETACHED = 16
// A program's queries to the terminal (colours, device attributes, cursor position, …) in replayed output would be
// answered again by the reattaching terminal, typing the answers into whatever reads input now, so they're left out.
const [ESC, BEL] = ['\x1b', '\x07']
const QUERIES = new RegExp(
  `${ESC}\\](?:1\\d|4;\\d+);\\?(?:${BEL}|${ESC}\\\\)|${ESC}\\[[>=?]?[\\d;]*[cn]|${ESC}\\[\\?[\\d;]*\\$p|${ESC}\\[>\\d*q|${ESC}\\[\\?u`,
  'g',
)
// zsh marks output that didn't end in a newline with a `%` padded to the terminal's width, then returns to the line's
// start and blanks it, so on its own line it vanishes. Replayed into a narrower terminal the padding wraps, leaving the
// `%` behind, so it's padded to the width it's replayed at.
const EOL_MARK = new RegExp(`(%(?:${ESC}\\[[\\d;]*m)*) +\r \r`, 'g')
// Shells end with the agent (an app update restarts it), so each one's folder, recent output and Claude session are
// saved, and a terminal block asking for its key afterwards gets a shell there with that output and session back. It's
// the user's own terminal output: private to them, and only ever replayed into that block. A hub on another port (a
// dev build next to the app) keeps its own, as the hub does its data, and so does an agent a hub runs to share this
// computer with a network it joined (MACHINEFISH_DATA).
const DATA =
  process.env.MACHINEFISH_DATA ?? path.join(os.homedir(), '.machinefish', HUB_PORT === 7070 ? '' : `hub-${HUB_PORT}`)
const TERMINALS = path.join(DATA, 'terminals.json')
// Each shell's output goes to its own file a moment after it arrives, so a crash loses at most that moment and no save
// rewrites every shell's. Past twice the scrollback, a file is rewritten as just the scrollback.
const OUTPUT = path.join(DATA, 'terminals')
const outputFile = (key: string) => path.join(OUTPUT, createHash('sha256').update(key).digest('hex'))
const FLUSH_MS = 100
let flushing: NodeJS.Timeout | undefined
function flushOutput() {
  clearTimeout(flushing)
  flushing = undefined
  for (const [key, s] of shells) {
    if (!s.unsaved) continue
    const file = outputFile(key)
    try {
      if (s.written === undefined || s.written + s.unsaved.length > 2 * SCROLLBACK) {
        // A shell's first write replaces what a previous one left.
        writeFileSync(`${file}.tmp`, s.scrollback, { mode: 0o600 })
        renameSync(`${file}.tmp`, file)
        s.written = s.scrollback.length
      } else {
        appendFileSync(file, s.unsaved, { mode: 0o600 })
        s.written += s.unsaved.length
      }
    } catch (e) {
      // Rewritten whole next time, so what this write missed isn't lost for good.
      s.written = undefined
      console.error("couldn't save terminal output:", e)
    }
    s.unsaved = ''
  }
}
// Run by a hub to share this computer (as Node, from the desktop app's binary), it ends with that hub, and the shells
// and runs it starts are ordinary ones, not pointed at that hub.
process.on('disconnect', () => process.exit())
// Its chats are that hub's, which may not loosen what they can do here.
const SHARED = !!process.env.MACHINEFISH_SHARED
// Its machine's id, from the hub sharing it: the one that hub's own agent there has.
const UID = process.env.MACHINEFISH_UID
for (const name of [
  'ELECTRON_RUN_AS_NODE',
  'MACHINEFISH_HUB',
  'MACHINEFISH_DATA',
  'MACHINEFISH_MCP_TOKEN',
  'MACHINEFISH_SHARED',
  'MACHINEFISH_UID',
])
  delete process.env[name]
// `scrollback`: the output, as an older version saved it in place of a file.
type Saved = { cwd?: string; sessionId?: string; scrollback?: string }
// Saved shells not yet reopened.
const saved = new Map<string, Saved>()
try {
  for (const [key, s] of Object.entries(JSON.parse(readFileSync(TERMINALS, 'utf8')))) saved.set(key, s as Saved)
} catch {} // none saved yet
const SAVE_MS = 5000
const LSOF_MS = 1000
const RESUME_QUIET_MS = 500
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// The saved output may end inside a program (claude, vim) that had the alternate screen, mouse reporting or a hidden
// cursor on; that program is gone, so they're turned off before the restored shell starts. Leaving an alternate screen
// that isn't on would move the cursor to the top, so that's only done when it is. Focus reporting is taken out of the
// output instead: turning it on makes the terminal report focus at once, which would type into the shell.
const [ALT_ON, ALT_OFF, FOCUS] = [`${ESC}[?1049h`, `${ESC}[?1049l`, `${ESC}[?1004h`]
const RESTORED = `${ESC}[0m${ESC}[?1000;1002;1003;1006l${ESC}[?25h\r\n${ESC}[2m— restored after restart —${ESC}[0m\r\n`
function restoredOutput(out: string) {
  // A restart with nothing run since leaves only a prompt after the last mark: drop it, so marks don't pile up.
  for (
    let i = out.lastIndexOf(RESTORED);
    i >= 0 && !out.includes('\n', i + RESTORED.length);
    i = out.lastIndexOf(RESTORED)
  )
    out = out.slice(0, i)
  return `${out.replaceAll(FOCUS, '')}${out.lastIndexOf(ALT_ON) > out.lastIndexOf(ALT_OFF) ? ALT_OFF : ''}${RESTORED}`
}
function savedOutput(key: string, s: Saved) {
  if (s.scrollback !== undefined) return s.scrollback
  try {
    return readFileSync(outputFile(key), 'utf8').slice(-SCROLLBACK)
  } catch {
    return ''
  }
}
let dirty = false

/** Writes every shell's state now; the desktop app calls it as it quits. */
export function saveTerminals(cwds = true) {
  // Ones not reopened since are kept, as many as there may be detached shells.
  const state = Object.fromEntries([...saved].slice(-MAX_DETACHED))
  if (cwds) refreshCwds()
  for (const [key, { cwd, command }] of shells)
    if (!command) state[key] = { cwd, sessionId: sessions.find(s => s.key === key)?.sessionId }
  try {
    mkdirSync(OUTPUT, { recursive: true, mode: 0o700 })
    flushOutput()
    writeFileSync(TERMINALS, JSON.stringify(state), { mode: 0o600 })
    // Files of shells closed for good go; a saved shell dropped from the list keeps its file until a restart.
    const kept = new Set([...Object.keys(state), ...saved.keys()].map(key => path.basename(outputFile(key))))
    for (const name of readdirSync(OUTPUT)) if (!kept.has(name.split('.')[0])) rmSync(path.join(OUTPUT, name))
  } catch (e) {
    console.error("couldn't save terminals:", e)
  }
}

/** Each shell's working folder: shells don't report it unless their rc files emit OSC 7, so ask the system, with one
 * lsof for every shell. Synchronously when the app saves as it quits (right after a `cd`, perhaps), with a short
 * timeout; in the background otherwise, as the agent shares the app's main process. */
function refreshCwds(): void
function refreshCwds(async: true): Promise<void>
function refreshCwds(async?: true) {
  const own = [...shells.values()].filter(s => !s.command)
  if (process.platform === 'linux')
    for (const s of own)
      try {
        s.cwd = realpathSync(`/proc/${s.pty.pid}/cwd`)
      } catch {} // the shell has just exited
  if (process.platform !== 'darwin' || !own.length) return async && Promise.resolve()
  const args = ['-a', '-d', 'cwd', '-Fpn', '-p', own.map(s => s.pty.pid).join(',')]
  // Each `p` line names a pid, and the `n` line after it that pid's folder.
  const read = (out = '') => {
    let shell: Shell | undefined
    for (const line of out.split('\n'))
      if (line[0] === 'p') shell = own.find(s => s.pty.pid === Number(line.slice(1)))
      else if (line[0] === 'n' && shell) shell.cwd = line.slice(1)
  }
  // lsof exits 1 when any pid has gone, still listing the others.
  const listed = (e: unknown) => read((e as { stdout?: string }).stdout)
  if (async)
    return new Promise<void>(done =>
      execFile('lsof', args, { encoding: 'utf8', timeout: LSOF_MS }, (e, out) => done(e ? listed(e) : read(out))),
    )
  try {
    read(execFileSync('lsof', args, { encoding: 'utf8', timeout: LSOF_MS }))
  } catch (e) {
    listed(e)
  }
}

// Saved every few seconds while there's new output, so a crash loses little; each save finishes before the next.
async function persist() {
  if (dirty) {
    dirty = false
    await refreshCwds(true)
    saveTerminals(false)
  }
  setTimeout(persist, SAVE_MS)
}

/** What restarting would interrupt: runs in progress, and the terminals whose foreground process isn't their shell
 * (`vim`, a dev server, a working `claude`; Windows reports the shell). Terminals come back, and an idle Claude
 * session resumes, so those don't count. The desktop app asks this before it restarts for an update. */
export const busy = () => ({
  runs: children.size,
  terminals: [...shells]
    .filter(
      ([key, s]) => s.pty.process !== path.basename(SHELL) && sessions.find(t => t.key === key)?.status !== 'idle',
    )
    .map(([, s]) => s.pty.process),
})
function detach(stream: number) {
  const shell = streamShells.get(stream)
  streamShells.delete(stream)
  if (shell?.stream === stream) shell.stream = undefined
}
const WORKTREES = path.join(os.homedir(), '.machinefish', 'worktrees')
// Files (images and others) sent with a chat message, per task; outside the worktree so they aren't committed.
const IMAGES = path.join(os.homedir(), '.machinefish', 'images')
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i
let hub: WebSocket | undefined
// The hub that runs this agent to share its computer follows the chats run here, which its user sees go on and may
// carry on while their own hub is away: `away`, from when that's lost until it's back.
const toHost = (msg: SharedMessage) => SHARED && process.send?.(msg)
let away = false
// Tasks outlive a hub connection, so they report through whichever socket is current.
function send(msg: AgentMessage) {
  if (msg.t === 'task.closed' || (away && msg.t === 'task.event')) toHost(msg)
  return hub?.readyState === WebSocket.OPEN && hub.send(JSON.stringify(msg))
}
// Moves underway, then how each went until the hub acknowledges it: each hello tells them, so a hub that was away
// doesn't lose track of a chat's worktree.
const moves = new Map<string, Moved>()
function moveEnded(moved: Moved) {
  moves.set(moved.id, moved)
  send({ t: 'task.moved', ...moved })
}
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

const BASE_NAME = process.env.MACHINEFISH_MACHINE ?? os.hostname().split('.')[0]
const NAME_TAKEN = 4009
let renamed = 0
// Until the hub takes the new name, so its user hears why once.
let tell = false
// Kept in its data folder, which is also the hub's on this computer, so that hub gives the same id to agents it runs to
// share this computer.
function machineUid() {
  const file = path.join(DATA, 'machine-id')
  mkdirSync(DATA, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(file, crypto.randomUUID(), { flag: 'wx' })
  } catch {} // kept from before
  return readFileSync(file, 'utf8')
}
const info: MachineInfo = {
  id: BASE_NAME,
  uid: UID ?? machineUid(),
  os: platforms[process.platform] ?? 'Linux',
  osVersion: osVersion() ?? os.release(),
  arch: os.arch(),
  cpuModel: os.cpus()[0]?.model ?? 'unknown',
  cores: os.availableParallelism(),
  memTotal: os.totalmem(),
  home: os.homedir(),
  steers: true,
  bundles: true,
  carries: SHARED ? undefined : true,
  storage: SHARED ? undefined : true,
  // A paired computer's code mustn't go out on this machine's accounts.
  cloud: SHARED ? undefined : 'both',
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

// macOS counts cached files and reclaimable pages as used in `freemem`, so a Mac always looked nearly full; count what
// Activity Monitor calls Memory Used instead: app memory, wired and compressed.
async function memUsed() {
  if (process.platform !== 'darwin') return os.totalmem() - os.freemem()
  const out = await run('vm_stat', [])
  const pages = (name: string) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(out)?.[1] ?? 0)
  const page = Number(/page size of (\d+)/.exec(out)?.[1] ?? 4096)
  return (
    (pages('Anonymous pages') -
      pages('Pages purgeable') +
      pages('Pages wired down') +
      pages('Pages occupied by compressor')) *
    page
  )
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
  const [net, top, memory] = await Promise.all([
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
    memUsed().catch(() => os.totalmem() - os.freemem()),
  ])
  procs = top
  send({ t: 'stats', ...cpuLoad(), memUsed: memory, load: os.loadavg(), uptime: os.uptime(), ...net, procs })
  setTimeout(() => sample(n + 1), STATS_MS)
}

const expandHome = (p: string) => p.replace(/^~(?=$|\/)/, os.homedir())
const shown = (p: string) => {
  const home = os.homedir()
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p
}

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

/** `input`: what the command reads; `onLine` gets the last line of its output as it grows. */
function run(
  cmd: string,
  args: string[],
  cwd?: string,
  timeout?: number,
  input?: string | Buffer,
  onLine?: (line: string) => void,
) {
  const done = promisify(execFile)(cmd, args, { cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 64 << 20 })
  // One that exits without reading it all tells why by how it ends, not by breaking the pipe.
  done.child.stdin?.on('error', () => {})
  if (input !== undefined) done.child.stdin?.end(input)
  if (onLine)
    done.child.stdout?.on('data', d => {
      const line = stripVTControlCharacters(`${d}`)
        .trim()
        .split(/[\r\n]+/)
        .at(-1)
      if (line) onLine(line)
    })
  return done.then(r => r.stdout.trim())
}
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

// The id of the hub that started an orchestrator's agent, since several can run agents on one computer: each sweeps up
// only its own.
const ownerKey = (id: string) => `branch.machinefish/${id}.machinefishowner`
// Kept with the branch rather than in memory so follow-ups still resume the conversation after an agent restart.
const sessionKey = (id: string) => `branch.machinefish/${id}.machinefishsession`
const cloudKey = (id: string) => `branch.machinefish/${id}.machinefishrun`
// The run whose start the hub hasn't confirmed, and when it was asked for: kept here to outlast an agent restart.
const firedKey = (id: string) => `branch.machinefish/${id}.machinefishfired`
const FIRE_WAIT = 2 * 3_600_000
const children = new Map<string, ChildProcess>()
// Each run's process id, for any other agent on this computer, or this one restarted, to see it's still going.
const RUNS = path.join(os.homedir(), '.machinefish', 'runs')
mkdirSync(RUNS, { recursive: true })
const pidFile = (id: string) => path.join(RUNS, id)
function alive(id: string) {
  try {
    return process.kill(Number(readFileSync(pidFile(id), 'utf8')) || Number.NaN, 0)
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM' // it's another user's
  }
}
// Runs stopped while their worktree was still being prepared, which then end before they spawn.
const stopped = new Set<string>()
// Runs still being prepared, which a hello names as running too so the hub doesn't count them out.
const preparing = new Set<string>()
/** Whether a run uses a chat's worktree, or is about to. */
const working = (id: string) => children.has(id) || preparing.has(id) || alive(id)
// A run outliving its agent can't report anything, so stop runs with it (node --watch restarts send SIGTERM).
process.once('SIGTERM', () => {
  saveTerminals()
  for (const child of children.values()) child.kill()
  process.exit()
})

// A run outlives the hub connection, and the hub may restart, so its events and exit are numbered and kept in the
// task's outbox until the hub acknowledges them, and resent with each hello (see TaskReport). They're the user's
// transcripts, so only the owner can read them; beside the terminals, so each hub has its own.
const OUTBOX = path.join(path.dirname(TERMINALS), 'outbox')
const outboxFile = (id: string) => path.join(OUTBOX, `${id}.jsonl`)
// The last number each task's reports got.
const seqs = new Map<string, number>()
function readOutbox(id: string): TaskReport[] {
  let text = ''
  try {
    text = readFileSync(outboxFile(id), 'utf8')
  } catch {} // nothing kept
  return text.split('\n').flatMap(line => {
    try {
      return [JSON.parse(line)]
    } catch {
      return [] // the last line's end, if the agent died writing it
    }
  })
}
function deliver(msg: { t: 'task.event'; id: string; event: TaskEvent } | { t: 'task.exit'; id: string; ok: boolean }) {
  if (msg.t === 'task.exit') preparing.delete(msg.id)
  const seq = (seqs.get(msg.id) ?? 0) + 1
  seqs.set(msg.id, seq)
  const report = { ...msg, seq }
  try {
    mkdirSync(OUTBOX, { recursive: true, mode: 0o700 })
    appendFileSync(outboxFile(msg.id), `${JSON.stringify(report)}\n`, { mode: 0o600 })
  } catch (e) {
    console.error("couldn't keep a task's report:", e)
  }
  send(report)
  if (msg.t !== 'task.exit') return
  const chat = chats.get(msg.id)
  if (chat) chat.task.status = msg.ok ? 'done' : 'failed'
  tellHost(msg.id)
  sendQueued(msg.id)
}
// The chats this agent ran, as the hub last told them, each with its key to the hub's tools.
const chats = new Map<string, { task: Task; token?: string }>()
/** With the hub away, sends a chat its next queued message, as the hub would have, so a chat another computer's hub
 * started here doesn't wait for that computer. Only after a run whose end the hub hasn't acknowledged: once it has,
 * the queue is its to send or hold. */
function sendQueued(id: string) {
  const chat = chats.get(id)
  const [next, ...rest] = chat?.task.queue ?? []
  if (!chat || !next || children.has(id) || preparing.has(id) || moves.get(id)?.moving) return
  // A cloud turn's run id comes from the hub, which sends the queue itself once it's back.
  if (chat.task.cloud) return
  if (hub?.readyState === WebSocket.OPEN || readOutbox(id).at(-1)?.t !== 'task.exit') return
  chat.task.queue = rest
  // One queued here by this computer's user (see below) goes as theirs, and not to the hub to queue again.
  const relayed = bounced.get(next.id)?.relayed
  bounced.delete(next.id)
  report(id, { type: 'prompt', text: next.prompt, key: next.id, relayed })
  continueTask(chat.task, next.prompt, chat.token)
  tellHost(id)
}
/** Tells the hub sharing this computer a chat as it is now. `peer` only on one without a key to its hub's tools: that
 * is what lets that hub's user carry it on without its hub's trust. */
function tellHost(id: string) {
  const chat = chats.get(id)
  if (!chat) return
  const status = children.has(id) || preparing.has(id) ? 'running' : chat.task.status
  toHost({ t: 'task', task: { ...chat.task, status, peer: chat.token ? undefined : chat.task.peer } })
}
// The user of the hub sharing this computer carries a chat on while its hub is away, where that would let their view:
// their message goes to it now, told to its hub as a prompt of theirs, or behind its run and what waits; and to its
// hub to queue, as a steer its run couldn't take goes, once that's back, or at once if it already is.
if (SHARED)
  process.on('message', (msg: CarryOn) => {
    const chat = chats.get(msg.id)
    if (!chat) return
    if (msg.t === 'task.stop') {
      if (!children.get(msg.id)?.kill()) stopped.add(msg.id)
      return
    }
    // Only one queued here: its hub would still send one of its own.
    if (msg.t === 'task.unqueue') {
      if (bounced.delete(msg.item)) chat.task.queue = chat.task.queue?.filter(q => q.id !== msg.item)
    } else if (away && !children.has(msg.id) && !preparing.has(msg.id) && !chat.task.queue?.length) {
      report(msg.id, { type: 'prompt', text: msg.prompt, relayed: true })
      continueTask(chat.task, msg.prompt, chat.token, msg.images)
    } else if (msg.images?.length) {
      // A queue keeps only text, so its files would be lost.
      const text = "A message with files wasn't sent, as the chat was busy or its hub just came back: send it again"
      report(msg.id, { type: 'note', text })
    } else {
      const b: Bounced = { key: crypto.randomUUID().slice(0, 8), id: msg.id, prompt: msg.prompt, relayed: true }
      bounced.set(b.key, b)
      if (away) chat.task.queue = [...(chat.task.queue ?? []), { id: b.key, prompt: b.prompt }]
      else send({ t: 'task.steer', ...b })
    }
    tellHost(msg.id)
  })
/** Drops the reports the hub has up to `acked`, and the task's outbox once that's all of them. */
function trim(id: string, acked: number) {
  seqs.set(id, Math.max(seqs.get(id) ?? 0, acked))
  const kept = readOutbox(id)
  const rest = kept.filter(r => r.seq && r.seq > acked)
  if (!rest.length) rmSync(outboxFile(id), { force: true })
  else if (rest.length < kept.length) writeFileSync(outboxFile(id), rest.map(r => `${JSON.stringify(r)}\n`).join(''))
}
const unacked = () => {
  try {
    return readdirSync(OUTBOX).flatMap(file => readOutbox(path.basename(file, '.jsonl')))
  } catch {
    return [] // no outbox yet
  }
}

const report = (id: string, event: TaskEvent) =>
  deliver({ t: 'task.event', id, event: { ...event, uuid: crypto.randomUUID() } })

/** Everything the task changed relative to its base, untracked files included. */
async function taskDiff(id: string) {
  const dir = path.join(WORKTREES, id)
  await run('git', ['add', '--all', '--intent-to-add'], dir)
  // merge-base, not the recorded commit, so a rebase in the worktree doesn't pull upstream commits into the diff.
  const base = await run('git', ['merge-base', await run('git', ['config', baseKey(id)], dir), 'HEAD'], dir)
  const diff = await run('git', ['diff', base], dir)
  return diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n… diff truncated` : diff
}

// The agent's own commits and pushes run unsandboxed, so they skip hooks: core.hooksPath can point into the worktree
// (as husky's does), where an agent could have written them.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

/** Commits whatever the worktree holds: the prompt's first line as the subject, cut at a word to 72 characters, and
 * the rest (all of it when the subject was cut) as the body. */
async function commitAll(dir: string, prompt: string) {
  await run('git', ['add', '--all'], dir)
  const [first, ...rest] = prompt.trim().split('\n')
  const line = first.trim()
  const cut = line.length > 72
  const subject = cut ? `${line.slice(0, 71).replace(/\s+\S*$/, '')}…` : line
  const body = (cut ? prompt : rest.join('\n')).trim()
  if (await run('git', ['status', '--porcelain'], dir))
    await run('git', [...NO_HOOKS, 'commit', '-m', subject, ...(body ? ['-m', body] : [])], dir)
}

async function openPr(task: Task) {
  if (opening.has(task.id)) return
  opening.add(task.id)
  const dir = path.join(WORKTREES, task.id)
  try {
    await commitAll(dir, task.prompt)
    await run('git', [...NO_HOOKS, 'push', '-u', 'origin', `machinefish/${task.id}`], dir)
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

// Each shell gets the hub's tools under a token of its own, which the hub takes only from agents on its computer: mf
// on its PATH, and for zsh and bash, claude and codex defined to add the hub's MCP server after the user's own rc
// files have run. They read the token from the environment, never a command line, and it's kept from saved state.
const SHELL_DIR = path.join(DATA, 'shell')
const MF = ['mf.js', 'mf.ts'].map(f => path.join(import.meta.dirname, f)).find(f => existsSync(f))
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`
const sendTokens = () =>
  send({
    t: 'terminal.tokens',
    tokens: Object.fromEntries([...shells].flatMap(([key, s]) => (s.token ? [[key, s.token]] : []))),
  })
if (process.platform !== 'win32' && MF)
  try {
    const at = (f: string) => path.join(SHELL_DIR, f)
    // Each CLI reads the token, and the folder it runs in (where the agents it starts begin), from its environment.
    const codex = {
      url: MCP_URL,
      bearer_token_env_var: 'MACHINEFISH_MCP_TOKEN',
      env_http_headers: { 'X-Machinefish-Repo': 'PWD' },
      tool_timeout_sec: 660,
    }
    const rc = `function claude { command claude --mcp-config=${quote(at('claude.json'))} "$@"; }
function codex { command codex -c ${quote(`mcp_servers.machinefish=${toml(codex)}`)} "$@"; }
`
    const files = {
      'claude.json': JSON.stringify({
        mcpServers: {
          machinefish: {
            type: 'http',
            url: MCP_URL,
            headers: { Authorization: `Bearer \${MACHINEFISH_MCP_TOKEN}`, 'X-Machinefish-Repo': `\${PWD}` },
            timeout: 660_000,
          },
        },
      }),
      'bin/mf': `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} ${quote(MF)} "$@"\n`,
      bashrc: `[ -r ~/.bashrc ] && . ~/.bashrc\n${rc}`,
      // zsh reads its rc files from ZDOTDIR: these run the user's from where they'd be, then put it back.
      'zsh/.zshenv': `ZDOTDIR=\${MACHINEFISH_ZDOTDIR:-$HOME}
[[ -r "$ZDOTDIR/.zshenv" ]] && . "$ZDOTDIR/.zshenv"
MACHINEFISH_ZDOTDIR=$ZDOTDIR ZDOTDIR=${quote(at('zsh'))}
`,
      'zsh/.zshrc': `ZDOTDIR=$MACHINEFISH_ZDOTDIR
unset MACHINEFISH_ZDOTDIR
[[ $HISTFILE = ${quote(at('zsh/.zsh_history'))} ]] && HISTFILE=$ZDOTDIR/.zsh_history
[[ -r "$ZDOTDIR/.zshrc" ]] && . "$ZDOTDIR/.zshrc"
${rc}`,
    }
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(at(file)), { recursive: true })
      writeFileSync(at(file), text, { mode: 0o755 })
    }
  } catch (e) {
    console.error("couldn't set up mf:", e)
  }
/** A new shell's token, and the arguments and environment that give it the tools. */
function shellTools() {
  const token = randomBytes(32).toString('base64url')
  const shell = path.basename(SHELL)
  const env = {
    PATH: `${path.join(SHELL_DIR, 'bin')}:${process.env.PATH}`,
    MACHINEFISH_MCP_URL: MCP_URL,
    MACHINEFISH_MCP_TOKEN: token,
    ...(shell === 'zsh' && { ZDOTDIR: path.join(SHELL_DIR, 'zsh'), MACHINEFISH_ZDOTDIR: process.env.ZDOTDIR ?? '' }),
  }
  return { token, env, args: shell === 'bash' ? ['--rcfile', path.join(SHELL_DIR, 'bashrc')] : [] }
}

const fail = (id: string, message: string) => {
  report(id, { type: 'error', message })
  deliver({ t: 'task.exit', id, ok: false })
}

const saveSession = (id: string, session: unknown) =>
  gitWrite(['config', sessionKey(id), String(session)], path.join(WORKTREES, id)).catch(e =>
    report(id, { type: 'error', message: errorText(e) }),
  )

/** Runs an agent CLI in the task's worktree, handing each JSON line it prints to `onEvent`; `after` runs once it
 * exits cleanly, and the task counts as done only if that succeeds too. */
function spawnRun(
  task: Task,
  cmd: Cli,
  args: string[],
  onEvent?: (event: TaskEvent) => undefined | Promise<unknown>,
  after?: () => Promise<unknown>,
  extraEnv: Record<string, string> = {},
) {
  const { id, cloud } = task
  preparing.delete(id)
  // Like a stopped run's, its exit has no code, so it counts as failed.
  if (stopped.delete(id)) {
    deliver({ t: 'task.exit', id, ok: false })
    return
  }
  // Codex's sandbox can't write the repository's .git, so its `git status` mustn't try to lock the index there.
  const env = cmd === 'codex' ? { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...extraEnv } : claudeEnv(task)
  // Claude takes its messages on stdin (see claude()).
  const stdin = cmd === 'claude' && !cloud ? 'pipe' : 'ignore'
  // Why a cloud run can't start (its environment is wrong, say) is told only there.
  const stderr = cloud ? 'pipe' : 'inherit'
  const child = spawnProcess(cmd, args, { cwd: path.join(WORKTREES, id), env, stdio: [stdin, 'pipe', stderr] })
  children.set(id, child)
  awake()
  if (child.pid) writeFileSync(pidFile(id), String(child.pid))
  child.on('exit', () => rmSync(pidFile(id), { force: true }))
  // Below the window and the user's own apps, with all it starts, so agents never make this computer feel slow.
  try {
    if (child.pid) os.setPriority(child.pid, 5)
  } catch {} // already gone, or not allowed
  let told = ''
  let remote: 'running' | 'done' | 'failed' | undefined
  let saved: Promise<unknown> | undefined
  child.stderr?.on('data', chunk => (told = (told + chunk).slice(-4096)))
  createInterface({ input: child.stdout as NodeJS.ReadableStream }).on('line', line => {
    let event: TaskEvent
    try {
      event = JSON.parse(line)
    } catch {
      return // not JSON: nothing to show
    }
    if (cloud && cmd === 'claude') {
      if (event.ok && typeof event.session_id === 'string' && /^(session|cse)_[\w-]+$/.test(event.session_id)) {
        remote = 'running'
        saved = saveSession(id, event.session_id)
        report(id, { type: 'note', text: `Follow or cancel in Claude: ${event.url ?? event.session_id}` })
      } else if (event.error) told = String(event.error)
      return
    }
    if (cloud) {
      if (event.type === 'thread.started' || event.type === 'turn.started') remote = 'running'
      if (event.type === 'turn.completed') remote = 'done'
      if (event.type === 'turn.failed') remote = 'failed'
      if (event.type === 'error' && cloudError(String(event.message)) === CODEX_GITHUB) remote = 'failed'
    }
    saved = onEvent?.(event)
  })
  child.on('error', e => report(id, { type: 'error', message: e.message })) // 'close' still follows
  child.on('close', async code => {
    if (saved) await saved
    const why = cloudError(told).trim().split('\n').at(-1)
    if (why === CODEX_GITHUB && remote !== 'done') remote = 'failed'
    // A lost stream says nothing about the remote outcome. Claude exits as soon as it queues the turn.
    if (remote === 'done' || (cloud && !child.killed && (remote === 'running' || (!remote && code === null)))) {
      children.delete(id)
      awake()
      if (code && why) report(id, { type: 'note', text: why })
      return followCloud(task, remote === 'done')
    }
    let ok = !cloud && code === 0
    if (cloud && child.killed)
      report(id, { type: 'note', text: 'Check the cloud session if cancellation was not confirmed.' })
    if (!ok && why) report(id, { type: 'error', message: why })
    if (ok && after)
      ok = await after().then(
        () => true,
        e => {
          report(id, { type: 'error', message: errorText(e) })
          return false
        },
      )
    children.delete(id)
    awake()
    deliver({ t: 'task.exit', id, ok })
    reportBranches()
  })
  return child
}

type StreamEvent = {
  type: string
  content_block?: { type: string; name?: string }
  delta?: { type: string; text?: string }
}

const userMessage = (text: string, uuid?: string) =>
  `${JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: text } })}\n`
type Steer = { key: string; prompt: string; text: string }
// Messages sent while a run is still being set up, for it to read right after its prompt.
const early = new Map<string, Steer[]>()
// Messages written to a run, by the uuid Claude echoes once it has read one (--replay-user-messages); any it hasn't
// when it exits go back to the hub.
const unread = new Map<string, Steer & { id: string }>()
/** Writes a message to a running Claude, which the chat shows, telling the hub it arrived (by `key`), once Claude has
 * read it; one that can't take it any more goes back to the hub to queue. */
function steer(id: string, s: Steer) {
  const input = children.get(id)?.stdin
  if (input?.writable) {
    const uuid = crypto.randomUUID()
    unread.set(uuid, { ...s, id })
    input.write(userMessage(s.prompt, uuid))
  } else if (early.has(id)) early.get(id)?.push(s)
  else bounce(id, s)
}
// Sent back until the hub acknowledges them: each hello tells them too, so a hub that was away still queues them.
const bounced = new Map<string, Bounced>()
function bounce(id: string, { key, text }: Steer) {
  const b = { key, id, prompt: text }
  bounced.set(b.key, b)
  send({ t: 'task.steer', ...b })
}

// How big a chat gets before Claude summarizes it (it starts some 30k short of this): each request sends the whole
// chat, and its own limit lets it grow half as big again. Models that hold less keep theirs.
const CHAT_TOKENS = 280_000
const claudeEnv = ({ model }: Task) => {
  const holds = findModel(model)?.context
  return holds && holds <= CHAT_TOKENS
    ? process.env
    : { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CHAT_TOKENS), ...process.env }
}
// A subscription's prompt cache lasts an hour, after which a chat's next message sends all of it anew, at many times
// the price: one this big that rests nearly that long is summarized while that's still cheap.
const REST = 50 * 60_000
const CACHED = 58 * 60_000
const BIG = 100_000
const resting = new Map<string, { timer: NodeJS.Timeout; child?: ChildProcess }>()
process.on('exit', () => {
  for (const { child } of resting.values()) child?.kill()
})
/** Keeps this computer awake while a run or a summary goes on. */
const awake = () => stayAwake(children.size > 0 || [...resting.values()].some(r => r.child))
/** Ends a chat's rest, for its next run or its end: a summary under way is dropped, and the chat stays as it was. */
async function rouse(id: string) {
  const { timer, child } = resting.get(id) ?? {}
  clearTimeout(timer)
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const force = setTimeout(() => child.kill('SIGKILL'), 2000)
    child.kill()
    await once(child, 'exit')
    clearTimeout(force)
  }
  resting.delete(id)
  awake()
}
/** `last`: when its last request was, from when the cache lasts. */
function rest(task: Task, last: number, token?: string) {
  const { id } = task
  const cwd = path.join(WORKTREES, id)
  const mine: { timer: NodeJS.Timeout; child?: ChildProcess } = {
    timer: setTimeout(
      async () => {
        const session = await run('git', ['config', sessionKey(id)], cwd).catch(() => '')
        const args = session && (await claudeArgs(task, token).catch(() => undefined))
        // Not if this computer slept past the hour, nor if a message came meanwhile.
        if (!args || Date.now() - last > CACHED || resting.get(id) !== mine) return
        const flags = ['-p', '--output-format', 'stream-json', '--verbose']
        const child = spawnProcess('claude', ['--resume', session, ...args, ...flags], {
          cwd,
          env: claudeEnv(task),
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        mine.child = child
        awake()
        const over = () => {
          mine.child = undefined
          awake()
        }
        child.on('error', over).on('exit', over)
        child.stdin.on('error', () => {})
        child.stdin.end('/compact')
        createInterface({ input: child.stdout }).on('line', line => {
          if (!line.includes('"compact_boundary"')) return
          const { pre_tokens: from, post_tokens: to } = JSON.parse(line).compact_metadata ?? {}
          const size = from && to ? `, from ${Math.round(from / 1000)}k tokens to ${Math.round(to / 1000)}k` : ''
          const text = `Summarized while idle, so your next message uses less of your plan${size}`
          report(id, { type: 'note', text })
        })
      },
      Math.max(0, last + REST - Date.now()),
    ),
  }
  mine.timer.unref()
  resting.set(id, mine)
}

/** A Claude run that reads its prompt, and any the user sends while it runs (task.steer), from stdin. */
function claude(task: Task, prompt: string, args: string[], token?: string) {
  const { id, fast } = task
  let size = 0
  let last = 0
  // What an orchestrator's agent leaves uncommitted, or a chat that started from another machine's branch, is
  // committed when it finishes, so its branch holds it all when that goes to the other machine.
  const leaves = (task.parentId || task.home) && task.role !== 'verifier'
  const keep = leaves ? () => commitAll(path.join(WORKTREES, id), task.prompt) : undefined
  // The block being written, sent at most every 100 ms as the whole text so far rather than each delta: a browser
  // that connects mid-reply still sees all of it, and the hub relays it without keeping it.
  let partial: { text: string; thinking: boolean; tool?: string } | undefined
  let timer: NodeJS.Timeout | undefined
  const flush = () => {
    timer = undefined
    if (partial && (partial.text || partial.thinking || partial.tool))
      send({ t: 'task.event', id, event: { type: 'partial', ...partial } })
  }
  const flags = ['--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  const input = ['-p', '--input-format', 'stream-json', '--replay-user-messages']
  const onEvent = (event: TaskEvent): undefined => {
    // Claude has read a message: the hub shows its prompt already, and a steer's now.
    if (event.type === 'user' && event.isReplay) {
      const s = unread.get(String(event.uuid))
      if (s && unread.delete(String(event.uuid))) report(id, { type: 'prompt', text: s.text, key: s.key })
      return
    }
    if (event.type === 'stream_event') {
      const e = event.event as StreamEvent
      if (event.parent_tool_use_id) return // a subagent's: its tool call's row shows its messages
      if (e.type === 'content_block_start') {
        const block = e.content_block
        partial = { text: '', thinking: block?.type === 'thinking', tool: block?.name }
      } else if (partial && e.delta?.type === 'text_delta') partial.text += e.delta.text ?? ''
      else return
      timer ??= setTimeout(flush, 100)
      return
    }
    // Claude sends each block complete as it ends, and that replaces the partial.
    if (event.type === 'assistant') {
      const { usage } = event.message as { usage?: Record<string, number> }
      if (usage && !event.parent_tool_use_id) {
        size = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
        last = Date.now()
      }
      clearTimeout(timer)
      timer = undefined
      partial = undefined
    }
    if (event.type === 'system' && event.subtype === 'init') {
      saveSession(id, event.session_id)
      // Full access runs unsandboxed by choice.
      if (!event.sandbox_enabled && !args.includes('bypassPermissions'))
        report(id, { type: 'error', message: UNSANDBOXED })
    }
    // Fast mode falls back to standard speed (e.g. no usage credits), which the result says.
    if (fast && event.type === 'result' && event.fast_mode_state === 'off' && event.fast_mode_disabled_reason)
      report(id, {
        type: 'note',
        text: `Fast mode unavailable: ${String(event.fast_mode_disabled_reason).replaceAll('_', ' ')}; ran at standard speed`,
      })
    if (event.type === 'rate_limit_event') {
      claudeRateLimit(event)
      reportUsage()
    }
    // Its turn is over: without more input it exits, once it has answered any message it hadn't read yet.
    if (event.type === 'result') child?.stdin?.end()
    deliver({ t: 'task.event', id, event })
  }
  const child = spawnRun(task, 'claude', [...args, ...input, ...flags], onEvent, keep)
  child?.stdin?.on('error', () => {}) // it ended without reading; 'close' reports how
  child?.stdin?.write(userMessage(prompt))
  child?.on('close', () => {
    for (const [uuid, s] of unread) if (s.id === id && unread.delete(uuid)) bounce(id, s)
    if (size > BIG && !task.parentId && account === 'subscription') rest(task, last, token)
  })
}

async function githubOrigin(dir: string) {
  if (!existsSync(dir)) throw new Error('Missing cloud worktree')
  const urls = (await run('git', ['remote', 'get-url', '--all', 'origin'], dir).catch(() => ''))
    .concat('\n', await run('git', ['remote', 'get-url', '--all', '--push', 'origin'], dir).catch(() => ''))
    .split('\n')
    .filter(Boolean)
  const github = /^(https:\/\/([^@/?#]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/
  if (!urls.length || !urls.every(u => github.test(u)))
    throw new Error('Cloud chats need a repository whose origin is on GitHub (see Settings › Cloud)')
}

class FetchUnavailable extends Error {}

/** A turn may push several times. Only its last commit carries this run's marker. Merge exactly what we checked. */
async function pullCloud(id: string, dir: string, runId?: string) {
  await githubOrigin(dir)
  try {
    await run('git', [...NO_HOOKS, 'fetch', '--no-tags', 'origin', `refs/heads/machinefish/${id}`], dir, 60_000)
  } catch (e) {
    const network =
      /could not resolve|failed to connect|connection (reset|refused|closed)|network is (down|unreachable)|no route to host|timed? ?out|early EOF|returned error: (429|5\d\d)/i
    const message = errorText(e)
    if ((e as { killed?: boolean }).killed || network.test(message)) throw new FetchUnavailable(message)
    throw e
  }
  const head = await run('git', ['rev-parse', 'FETCH_HEAD'], dir)
  if (runId) {
    // Keep whitespace at both ends. The marker may precede another paragraph.
    const { stdout } = await promisify(execFile)('git', ['log', '-1', '--format=%B', head], { cwd: dir })
    if (!stdout.split(/\r?\n/).includes(`Machinefish-Run: ${runId}`)) return
  }
  if (stopped.has(id)) return
  await gitWrite([...NO_HOOKS, 'merge', '--ff-only', head], dir)
  return head
}

// A passive follower counts as running on hello and holds the queue. Never resubmit a prompt to probe for completion.
const following = new Map<string, AbortController>()
async function followCloud({ id, cli, cloudRun }: Task, completed = false, recovering = false) {
  preparing.add(id)
  const controller = new AbortController()
  following.set(id, controller)
  const { signal } = controller
  const dir = path.join(WORKTREES, id)
  if (recovering) {
    const started = await run('git', ['config', cloudKey(id)], dir).catch(() => '')
    if (!started || started !== cloudRun) {
      following.delete(id)
      const reason = existsSync(dir) ? 'Cloud run' : 'Missing worktree. Cloud run'
      return fail(id, `${reason} never started, send again`)
    }
  }
  if (!completed) {
    const session = await run('git', ['config', sessionKey(id)], dir).catch(() => '')
    const where = cli === 'codex' && UUID.test(session) ? `codex resume --cloud ${session}` : 'the provider'
    report(id, {
      type: 'note',
      text: `Waiting for the final push. Check ${where} for the full reply. Stop ends tracking only.`,
    })
  }
  const [fired, at] = (await run('git', ['config', firedKey(id)], dir).catch(() => '')).split(' ')
  let deadline = fired === cloudRun ? Number(at) + FIRE_WAIT : Number.POSITIVE_INFINITY
  let warned = false
  while (!signal.aborted) {
    try {
      if (completed) {
        const before = await run('git', ['rev-parse', 'HEAD'], dir)
        if ((await pullCloud(id, dir)) === before) report(id, { type: 'note', text: 'The cloud run pushed no commits' })
        break
      }
      const head = await pullCloud(id, dir, cloudRun)
      if (head) {
        const subject = await run('git', ['log', '-1', '--format=%s', head], dir)
        const text = `Cloud push received (${head.slice(0, 8)}): ${subject}`
        report(id, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
        break
      }
      // Any push shows that the session started.
      if ((await run('git', ['rev-list', '--count', 'HEAD..FETCH_HEAD'], dir)) !== '0')
        deadline = Number.POSITIVE_INFINITY
    } catch (e) {
      if (!(e instanceof FetchUnavailable)) {
        following.delete(id)
        return fail(id, errorText(e))
      }
      if (!warned) report(id, { type: 'note', text: `Will retry the cloud pull: ${e.message}` })
      warned = true
    }
    if (!signal.aborted && Date.now() > deadline) {
      following.delete(id)
      return fail(
        id,
        'Stopped waiting: the hub disconnected as this run started, and nothing was pushed in 2 hours. Look for its session at claude.ai/code; if there is none, send again.',
      )
    }
    await sleep(30_000, undefined, { signal }).catch(() => {})
  }
  following.delete(id)
  if (stopped.delete(id)) report(id, { type: 'note', text: 'Stopped following. The cloud run may still be active.' })
  deliver({ t: 'task.exit', id, ok: !signal.aborted })
  reportBranches()
}

/** Pushes a cloud run's branch; resolves to its CLI's arguments, or to none for a Claude run the hub's trigger starts. */
async function toCloud(task: Task, prompt: string, dir: string, session?: string, trigger?: boolean) {
  if (SHARED || task.peer) throw new Error("A paired computer's chats can't run in the cloud")
  await githubOrigin(dir)
  const codexRun = task.cli === 'codex'
  const key = codexRun ? 'machinefish.codexenv' : 'machinefish.claudeenv'
  const env = await run('git', ['config', key], dir).catch(() => '')
  if (!codexRun && env && !/^ccpool_[\w-]+$/.test(env)) throw new Error(`git config ${key} must be a ccpool_… id`)
  if (!codexRun && !env && !trigger) throw new Error(CLAUDE_TRIGGER)
  await commitAll(dir, prompt)
  // What a run cut off here (stopped, or its connection lost) pushed since.
  if (session || (await run('git', ['config', cloudKey(task.id)], dir).catch(() => ''))) await pullCloud(task.id, dir)
  await run('git', [...NO_HOOKS, 'push', '-u', 'origin', `machinefish/${task.id}`], dir).catch(e => {
    throw new Error(`Can't push to GitHub (see Settings › Cloud): ${errorText(e)}`)
  })
  task.cloudRun ??= crypto.randomUUID()
  if (!codexRun && !env) await gitWrite(['config', firedKey(task.id), `${task.cloudRun} ${Date.now()}`], dir)
  // The hub marks the turn running before it sends it. Only record it once we're ready to spawn.
  await gitWrite(['config', cloudKey(task.id), task.cloudRun], dir)
  return codexRun || env ? cloudArgs(task, prompt, env, session) : undefined
}

// Runs waiting on the hub to start their Claude session, until it answers or the connection drops.
type Fired = { url?: string; error?: string; lost?: true }
const firing = new Map<string, (answer: Fired) => void>()
/** A Claude run in the cloud: on a self-hosted pool through the CLI, else in a session the hub's trigger starts. */
async function claudeCloud(task: Task, prompt: string, dir: string, session?: string, trigger?: boolean) {
  const { id } = task
  const args = await toCloud(task, prompt, dir, session, trigger)
  if (args) return void spawnRun(task, 'claude', args)
  if (stopped.delete(id)) return deliver({ t: 'task.exit', id, ok: false })
  const text = cloudPrompt(task, prompt, (await identity(dir)).origin)
  const { url, error, lost } = await new Promise<Fired>(resolve => {
    firing.set(id, resolve)
    if (send({ t: 'cloud.fire', id, text }) === false) resolve({ error: 'The hub is away: send again once it is back' })
  })
  firing.delete(id)
  if (error) throw new Error(error)
  if (!lost) await gitWrite(['config', '--unset', firedKey(id)], dir).catch(() => {})
  const link = url
    ? `[Open the cloud session in Claude](${url})`
    : 'Look for the session in [Claude](https://claude.ai/code). If there is none, stop this run and send again.'
  report(id, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: link }] } })
  followCloud(task)
  // Stopped while it started, before there was anything to abort.
  if (stopped.has(id)) following.get(id)?.abort()
}

/** A Codex run, new or resumed; what a worker or orchestrator leaves uncommitted is committed when it finishes. */
async function codex(task: Task, prompt: string, token?: string, session?: string, images: string[] = []) {
  const dir = path.join(WORKTREES, task.id)
  // What Codex looked at with view_image, if it's where its sandbox writes: its worktree, images folder or temp dirs.
  const roots = [dir, path.join(IMAGES, task.id), os.tmpdir(), '/tmp']
  const translate = codexEvents(
    thread => saveSession(task.id, thread),
    file => imageIn(file, roots).catch(() => undefined),
  )
  // Events in order, though translating one may wait for an image.
  let translated = Promise.resolve()
  let orchestrator: CodexOrchestrator | undefined
  if (task.role === 'orchestrator' && !task.peer && token)
    orchestrator = { mcpUrl: MCP_URL, gitDir: await run('git', ['rev-parse', '--absolute-git-dir'], dir) }
  else if (token) orchestrator = { mcpUrl: MCP_URL }
  // The repository's git dir, which an orchestrator's commits write and a sandboxed run may read only some of.
  const commonDir =
    orchestrator?.gitDir || task.role === 'verifier' || access(task) === 'sandboxed'
      ? await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], dir)
      : ''
  const cloud = task.cloud && (await toCloud(task, prompt, dir, session))
  spawnRun(
    task,
    'codex',
    cloud || codexArgs(task, prompt, commonDir, session, images, orchestrator, access(task)),
    e => {
      translated = translated
        .then(async () => {
          for (const event of await translate(e))
            report(
              task.id,
              cloud && event.type === 'error' ? { ...event, message: cloudError(`${event.message}`) } : event,
            )
        })
        .catch(e => report(task.id, { type: 'error', message: errorText(e) }))
      return translated
    },
    task.role === 'verifier' || cloud ? undefined : () => commitAll(dir, prompt),
    token && !cloud ? { MACHINEFISH_MCP_TOKEN: token } : {},
  )
}

/** Claude's flags for the task; its role's sandbox needs the repository's git data, shared by all its worktrees. */
async function claudeArgs(task: Task, token?: string) {
  const dir = path.join(WORKTREES, task.id)
  const gitDir = await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], dir)
  return [
    ...modelArgs(task),
    ...(await roleArgs(task, MCP_URL, gitDir, token, access(task))),
    // Claude Code's own schedules end with the run; /loop is what lasts.
    '--disallowedTools',
    ...['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'RemoteTrigger'],
  ]
}

/** The branch a repository has checked out, or its commit if HEAD is detached; fails if it has no commit. */
const head = (repo: string) =>
  run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], repo).catch(() => run('git', ['rev-parse', 'HEAD'], repo))

/** Makes a folder a repository if it isn't one, and commits the files already there, so a worktree can branch from
 * it (by machinefish if no one is configured); `name` is how the user knows the folder. */
async function firstCommit(repo: string, name: string) {
  const repository = await run('git', ['rev-parse', '--git-dir'], repo).then(
    () => true,
    // Any other failure (such as a repository owned by someone else) is git's to report below.
    e => !/not a git repository/.test(errorText(e)),
  )
  if (!repository) {
    // Every folder under a home that's a repository would seem to be in it.
    if ((await realpath(repo)) === (await realpath(os.homedir())))
      throw new Error("Pick a folder in your home folder; machinefish won't make it a git repository")
    await gitWrite(['init'], repo)
  }
  // A folder this big is likely not a project (a home or downloads folder), so it's left for the user to set up.
  const files = (await run('git', ['ls-files', '--others', '--exclude-standard'], repo)).split('\n').length
  if (files > MAX_FIRST_COMMIT)
    throw new Error(`${name} has over ${MAX_FIRST_COMMIT} files; make it a git repository yourself first`)
  const named = await run('git', ['config', 'user.email'], repo).catch(() => '')
  const author = named ? [] : ['-c', 'user.name=machinefish', '-c', 'user.email=machinefish@localhost']
  await gitWrite(['add', '-A'], repo)
  await gitWrite([...author, 'commit', '--allow-empty', '-m', 'Initial commit'], repo)
}

/** Gives a task its worktree, on a new branch from `ref` (unset: what the repository has checked out), or if `ref` is
 * its own branch, on that as it is: one a bundle from another machine made (see unbundle), or it kept when closed. */
async function addWorktree({ id, parentId }: Task, repo: string, ref?: string, hubId?: string) {
  const dir = path.join(WORKTREES, id)
  const branch = `machinefish/${id}`
  const own = ref === branch
  // A kept branch's stays where it began: from its tip, it would count as merged.
  const kept = own && (await run('git', ['config', baseKey(id)], repo).catch(() => ''))
  const base = kept || (own ? await run('git', ['rev-parse', branch], repo) : (ref ?? (await head(repo))))
  // --end-of-options: a ref is data, never a flag.
  const start = own ? [dir, branch] : ['-b', branch, ...(ref ? ['--end-of-options', dir, ref] : [dir])]
  await gitWrite(['worktree', 'add', ...start], repo)
  await gitWrite(['config', baseKey(id), base], repo)
  if (parentId && hubId) await gitWrite(['config', ownerKey(id), hubId], repo)
  if (hubId) await writeFile(hubFile(await run('git', ['rev-parse', '--absolute-git-dir'], dir)), hubId)
  reportBranches()
}

async function runTask(task: Task, token?: string, trigger?: boolean, hubId?: string) {
  // A stop that came after this task's last run ended isn't for this one.
  stopped.delete(task.id)
  preparing.add(task.id)
  const dir = path.join(WORKTREES, task.id)
  try {
    // An imported session's transcript shows first, so its chat has it even if its folder can't take a worktree.
    const transcript = task.session && (await pastTranscript(task.cli ?? 'claude', task.session, WORKTREES))
    if (task.session && !transcript) throw new Error(`There's no session ${task.session} on this machine`)
    if (transcript) for (const event of await pastEvents(task.cli ?? 'claude', transcript)) report(task.id, event)
    const repo = expandHome(task.repo)
    if (task.repo === DEFAULT_FOLDER || task.repo === CHATS_FOLDER) await mkdir(repo, { recursive: true })
    // machinefish's own folder, so unlike the user's it's made a repository unasked, of its own even inside another;
    // never through a link, which could lead git init anywhere.
    if (task.repo === CHATS_FOLDER) {
      const st = await lstat(repo)
      if (!st.isDirectory()) throw new Error(`${CHATS_FOLDER} must be a folder of its own, not a link`)
      if (!existsSync(path.join(repo, '.git'))) await gitWrite(['init'], repo)
    }
    // Otherwise git fails to start in it and reports "spawn git ENOENT", which reads as if git were missing.
    if (!existsSync(repo)) throw new Error(`There's no folder ${task.repo} on this machine`)
    // Any folder can take a task: one that isn't a repository yet becomes one, and a worktree needs a commit to
    // branch from, so a repository without one gets a first commit of the files already there, which the task's
    // worktree then has too (by machinefish if no one is configured).
    if (!task.ref && !(await run('git', ['rev-parse', '--verify', '-q', 'HEAD'], repo).catch(() => ''))) {
      // An imported session's folder is the user's own, which isn't made a repository or committed to unasked.
      if (task.session && task.repo !== CHATS_FOLDER)
        throw new Error(`${task.repo} has no git commits, so this session can't go on in a worktree`)
      await firstCommit(repo, task.repo)
    }
    await addWorktree(task, repo, task.ref, hubId)
    if (task.session && transcript) {
      // Claude Code resumes only the sessions of the folder it runs in, so the worktree gets a copy to carry on.
      if (task.cli !== 'codex') {
        const project = projectOf(await realpath(dir))
        await mkdir(project, { recursive: true })
        await copyFile(transcript, path.join(project, `${task.session}.jsonl`))
      }
      await saveSession(task.id, task.session)
      return deliver({ t: 'task.exit', id: task.id, ok: true })
    }
    if (task.cli === 'codex') await codex(task, task.prompt, token)
    else if (task.cloud) await claudeCloud(task, task.prompt, dir, undefined, trigger)
    else claude(task, task.prompt, await claudeArgs(task, token), token)
  } catch (e) {
    fail(task.id, errorText(e))
  }
}

/** Saves a message's files under their names, made safe and unique; returns their paths. */
async function saveFiles(id: string, files: Image[] = []) {
  const dir = path.join(IMAGES, id)
  await mkdir(dir, { recursive: true })
  return Promise.all(
    files.slice(0, 5).map(async ({ name, data }, i) => {
      const file = path.join(dir, `${Date.now()}-${i}-${name.replace(/[^\w.-]/g, '_')}`)
      await writeFile(file, Buffer.from(data, 'base64'))
      return file
    }),
  )
}
const withFiles = (prompt: string, files: string[]) =>
  files.length ? `${prompt}\n\nAttached files:\n${files.join('\n')}` : prompt

async function continueTask(
  task: Task,
  prompt: string,
  token?: string,
  attached?: Image[],
  trigger?: boolean,
  hubId?: string,
) {
  stopped.delete(task.id)
  preparing.add(task.id)
  try {
    const dir = path.join(WORKTREES, task.id)
    await rouse(task.id)
    await closings.get(task.id)
    // A closed agent's follow-up: on its branch if that was kept, else on its orchestrator's, which has its work.
    if (task.parentId && !existsSync(dir)) {
      const repo = repoDir(task.repo)
      const refs = [task.id, task.parentId].map(id => `machinefish/${id}`)
      const tips = await commitsOf(refs, repo)
      await addWorktree(task, repo, refs.find((_, i) => tips[i]) ?? task.tip ?? task.ref, hubId)
      // Its conversation went with a deleted branch's settings.
      if (!tips[0] && task.session) await saveSession(task.id, task.session)
    }
    // /clear: the next message starts a new session in the same worktree.
    if (prompt.trim() === '/clear') {
      await gitWrite(['config', '--unset', sessionKey(task.id)], dir).catch(() => {})
      report(task.id, { type: 'note', text: 'Cleared: the next message starts a new session' })
      return deliver({ t: 'task.exit', id: task.id, ok: true })
    }
    if (task.cloud && attached?.length) throw new Error("Cloud chats can't take attached files")
    const session = await run('git', ['config', sessionKey(task.id)], dir).catch(() => undefined)
    if (task.cloud && task.cli !== 'codex') return await claudeCloud(task, prompt, dir, session, trigger)
    const files = await saveFiles(task.id, attached)
    // Codex is given images to look at, and reads other files by path in its sandbox.
    const images = files.filter(f => IMAGE_FILE.test(f))
    const others = files.filter(f => !IMAGE_FILE.test(f))
    if (task.cli === 'codex') return await codex(task, withFiles(prompt, others), token, session, images)
    // Claude reads them with its Read tool, which needs their folder added.
    const dirs = files.length ? ['--add-dir', path.join(IMAGES, task.id)] : []
    const resume = session ? ['--resume', session] : []
    claude(task, withFiles(prompt, files), [...resume, ...dirs, ...(await claudeArgs(task, token))], token)
  } catch (e) {
    fail(task.id, errorText(e))
  }
}

const CLONE_TIMEOUT = 10 * 60_000
// A clone goes into a `.cloning-` sibling that becomes the folder once it's whole, so one cut short never leaves a
// folder that blocks the retry. Each is recorded here, and only recorded ones are swept up when the agent starts: git
// outlives an agent killed mid-clone, and may leave its folder behind.
const CLONES = path.join(DATA, 'clones')
const CLONING = /\.cloning-[0-9a-f]+$/
for (const record of existsSync(CLONES) ? readdirSync(CLONES) : []) {
  const file = path.join(CLONES, record)
  const folder = readFileSync(file, 'utf8')
  if (CLONING.test(folder)) rmSync(folder, { recursive: true, force: true })
  rmSync(file)
}
/** Clones a repository into a new folder in `parent`, handing on git's progress as it goes; resolves to that folder
 * (home as `~`). */
function cloneRepo(typed: string, parent: string, progress: (line: string) => void) {
  const target = cloneTarget(String(typed))
  const dir = expandHome(String(parent))
  if (!target) return Promise.reject(new Error('Not a repository URL git can clone'))
  if (!path.isAbsolute(dir)) return Promise.reject(new Error('The folder must start with ~ or /'))
  const dest = path.join(dir, target.name)
  if (existsSync(dest)) return Promise.reject(new Error(`${shown(dest)} already exists`))
  const temp = `${dest}.cloning-${randomBytes(4).toString('hex')}`
  const record = path.join(CLONES, path.basename(temp))
  mkdirSync(CLONES, { recursive: true, mode: 0o700 })
  writeFileSync(record, temp)
  const done = () => {
    rmSync(record, { force: true })
    rmSync(temp, { recursive: true, force: true })
  }
  // `--`: neither can be taken as an option. No prompts: nobody can answer them, so a sign-in or host key git needs
  // fails instead; detached, so ssh has no terminal to ask on either.
  const git = spawnProcess('git', ['clone', '--progress', '--', target.url, temp], {
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    // Its whole group, as git's helpers (ssh, git-remote-https) would otherwise keep going; Windows has no groups.
    try {
      if (git.pid) process.kill(-git.pid, 'SIGKILL')
    } catch {
      git.kill('SIGKILL')
    }
  }, CLONE_TIMEOUT)
  let tail = ''
  let sent = 0
  const last = () => tail.split(/[\r\n]+/).findLast(l => l.trim()) ?? ''
  git.stderr?.on('data', (chunk: Buffer) => {
    tail = (tail + chunk).slice(-4096)
    if (Date.now() - sent < 500) return
    sent = Date.now()
    progress(last())
  })
  git.on('error', e => (tail = e.message)) // git missing; 'close' still follows
  return new Promise<string>((resolve, reject) =>
    git.on('close', code => {
      clearTimeout(timer)
      if (code === 0 && !existsSync(dest)) {
        try {
          renameSync(temp, dest)
          rmSync(record)
          return resolve(shown(dest))
        } catch (e) {
          tail = (e as Error).message
        }
      } else if (code === 0) tail = `${shown(dest)} already exists`
      done()
      // Over ssh, advice follows the line that says what went wrong.
      const fatal = tail.split('\n').findLast(l => l.startsWith('fatal: '))
      const error = timedOut ? `Stopped after ${CLONE_TIMEOUT / 60_000} minutes` : (fatal ?? last())
      reject(new Error(error || 'git failed'))
    }),
  )
}

/** Moves a chat's worktree into the repository at `typed`, or one it clones there, and returns that repository (home
 * as `~`). What the chat left uncommitted is committed to its branch first, and it doesn't move while files git
 * ignores remain, which no branch keeps. The new worktree is at the same path, on a branch of the same name from the
 * repository's HEAD, so the chat's CLI session resumes there; the old one waits aside until the new one is set up, and
 * comes back if it can't be, and its branch stays in the old repository unless it holds nothing new. */
async function moveTask(task: Task, typed: string, parent: string) {
  if (!TASK_ID.test(task.id)) throw new Error('not a task id')
  const dir = path.join(WORKTREES, task.id)
  const aside = `${dir}.moving`
  const old = expandHome(task.repo)
  const branch = `machinefish/${task.id}`
  // The chat's worktree first, so nothing is cloned or committed elsewhere for a move that can't happen.
  await commitAll(dir, task.prompt)
  const ignored = await run('git', ['status', '--porcelain', '--ignored'], dir)
  if (ignored)
    throw new Error(
      `Your worktree has files git doesn't keep; delete them or move them out, then move again:\n${ignored}`,
    )
  const found = expandHome(cloneTarget(typed) ? await cloneRepo(typed, parent, () => {}) : typed)
  if (!path.isAbsolute(found)) throw new Error('The repository must be a URL, or a path that starts with ~ or /')
  if (!existsSync(found)) throw new Error(`There's no folder ${typed} on this machine`)
  // Git finds a repository in any folder above, which the user didn't pick: checked before anything is committed.
  const within = await run('git', ['rev-parse', '--show-toplevel'], found).catch(() => '')
  if (within && within !== (await realpath(found)))
    throw new Error(`${typed} is inside the repository ${shown(within)}; give that instead`)
  // A worktree branches from a commit, so a new or empty repository gets a first one, as a chat started there would.
  if (!(await run('git', ['rev-parse', '--verify', '-q', 'HEAD'], found).catch(() => '')))
    await firstCommit(found, typed)
  const top = await run('git', ['rev-parse', '--show-toplevel'], found)
  const base = await head(top)
  // Undoing a failed move deletes the branch it made, which mustn't be one that was there already.
  if (await run('git', ['rev-parse', '--verify', '-q', `refs/heads/${branch}`], top).catch(() => ''))
    throw new Error(`${shown(top)} already has a branch ${branch}`)
  const session = await run('git', ['config', sessionKey(task.id)], dir).catch(() => '')
  await gitWrite(['worktree', 'move', dir, aside], old)
  let added = false
  try {
    await gitWrite(['worktree', 'add', '-b', branch, dir], top)
    added = true
    await gitWrite(['config', baseKey(task.id), base], top)
    if (session) await gitWrite(['config', sessionKey(task.id), session], top)
  } catch (e) {
    // Only what this move made, and not forced, so nothing written there since is lost.
    if (added)
      await gitWrite(['worktree', 'remove', dir], top)
        .then(() => gitWrite(['branch', '-d', branch], top))
        .catch(() => {})
    await gitWrite(['worktree', 'move', aside, dir], old).catch(back => {
      throw new Error(
        `${errorText(e)}\nThe chat's worktree couldn't come back from ${aside} either: ${errorText(back)}`,
      )
    })
    throw e
  }
  // Not forced: anything written there since it was committed keeps it, and its branch, where they are; the branch
  // goes only if it holds nothing new.
  await gitWrite(['worktree', 'remove', aside], old)
    .then(() => gitWrite(['branch', '-d', branch], old))
    .catch(() => {})
  reportBranches()
  return shown(top)
}

const MAX_IMAGE = 10e6
// For the @ menu: enough for most repositories, few enough to send each time it opens.
const MAX_FILES = 20_000
const MAX_FIRST_COMMIT = 5000
// How each image type's files begin, in hex: PNG, JPEG, GIF, WebP.
const IMAGE_MAGIC = /^(89504e470d0a1a0a|ffd8ff|474946383[79]61|52494646.{8}57454250)/

/** An image file under one of `roots`, after resolving links so none leads elsewhere, that is one: a regular file of
 * up to MAX_IMAGE bytes that begins as an image does. Base64-encoded. */
async function imageIn(asked: string, roots: string[]) {
  const file = await realpath(asked)
  const real = await Promise.all(roots.map(d => realpath(d).catch(() => '')))
  if (!IMAGE_FILE.test(file) || !real.some(root => root && file.startsWith(root + path.sep))) return
  // Checked before opening it, which for a FIFO would wait for a writer.
  const info = await stat(file)
  if (!info.isFile() || info.size > MAX_IMAGE) return
  const handle = await open(file)
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(info.size), 0, info.size, 0)
    const data = buffer.subarray(0, bytesRead)
    if (IMAGE_MAGIC.test(data.toString('hex', 0, 12))) return data.toString('base64')
  } finally {
    await handle.close()
  }
}

/** An image file its chat may show: one in the task's worktree or images folder; relative paths are the worktree's. */
async function readImage(id: string, asked: string) {
  if (!TASK_ID.test(id) || !IMAGE_FILE.test(asked)) return
  const dir = path.join(WORKTREES, id)
  return imageIn(path.resolve(dir, expandHome(asked)), [dir, path.join(IMAGES, id)])
}

/** Removes the worktrees an agent made inside its own, which would go along with it; fails if one holds work. */
async function closeInside(dir: string) {
  const own = await realpath(dir)
  const list = await run('git', ['worktree', 'list', '--porcelain'], dir)
  const within = [...list.matchAll(/^worktree (.*)$/gm)]
    .map(([, inner]) => inner)
    .filter(inner => inner.startsWith(own + path.sep) && existsSync(inner))
  for (const inner of within) {
    const changes = await run('git', ['status', '--porcelain'], inner)
    if (changes || (await loose(inner))) throw new Error(`The worktree ${shown(inner)} inside it holds work`)
  }
  // Those inside another of them first. Force twice: locked ones too, as Claude Code leaves its own.
  for (const inner of within.sort((a, b) => b.length - a.length))
    await gitWrite(['worktree', 'remove', '--force', '--force', inner], dir)
}
/** Whether a worktree has commits that are on no branch. */
const loose = async (dir: string) =>
  !!(await run('git', ['rev-list', '-1', 'HEAD', '--not', '--branches', '--tags', '--remotes'], dir))

/** Removes a finished task's worktree, committing what it left uncommitted, then its branch if that is merged into
 * the repo's HEAD, its parent's branch or what it started from; returns whether the branch was kept, so no work is
 * lost. `discard`: the worktree's changes and the branch go, merged or not. */
async function closeTask(
  { id, parentId, repo, prompt }: Pick<Task, 'id' | 'parentId' | 'repo' | 'prompt'>,
  discard = false,
) {
  if (!TASK_ID.test(id)) throw new Error('not a task id')
  // A terminal's agents have the terminal for a parent, which has no branch.
  const parent = parentId && TASK_ID.test(parentId) ? parentId : undefined
  if (working(id)) throw new Error('still running')
  await rouse(id)
  const dir = path.join(WORKTREES, id)
  const cwd = expandHome(repo)
  shells.get(id)?.pty.kill()
  chats.delete(id)
  rmSync(outboxFile(id), { force: true })
  // Otherwise git fails to start in it and reports "spawn git ENOENT", which reads as if git were missing.
  if (!existsSync(cwd)) throw new Error(`There's no folder ${repo} on this machine`)
  if (await stat(dir).catch(() => undefined)) {
    await closeInside(dir)
    if (!discard) {
      await commitAll(dir, prompt)
      // Its branch wouldn't keep what its agent committed after checking out something else.
      if (await loose(dir)) throw new Error('It has commits that are on no branch')
    }
    // Not in turn with git's other writes: deleting a large node_modules would hold up the tasks starting meanwhile.
    await run('git', ['worktree', 'remove', '--force', dir], cwd)
  }
  await gitWrite(['worktree', 'prune'], cwd)
  await rm(path.join(IMAGES, id), { recursive: true, force: true })
  const branch = `machinefish/${id}`
  // Where it started, too: on another machine than its parent, that is all of the parent's branch there is.
  const base = await run('git', ['config', baseKey(id)], cwd).catch(() => '')
  const into = [...MAINS, ...(parent ? [`machinefish/${parent}`] : []), ...(base ? [base] : [])]
  if (!discard && !(await mergedInto(branch, into, cwd))) {
    keepRepo(repo)
    return true
  }
  await gitWrite(['branch', '-D', branch], cwd)
  return false
}

// What a branch counts as merged into, besides what it started from; a repository may lack some.
const MAINS = ['HEAD', 'main', 'master', 'origin/HEAD']
/** How `branch` is merged into any of `into`: whole, or squashed, when merging it would change nothing. */
async function mergedInto(branch: string, into: string[], cwd: string) {
  for (const ref of into)
    if (
      await run('git', ['merge-base', '--is-ancestor', branch, ref], cwd).then(
        () => true,
        () => false,
      )
    )
      return 'whole'
  for (const ref of into) {
    const tree = await run('git', ['rev-parse', '--verify', '-q', `${ref}^{tree}`], cwd).catch(() => '')
    // Fails on a conflict, and in a git before 2.38.
    if (tree && (await run('git', ['merge-tree', '--write-tree', ref, branch], cwd).catch(() => '')) === tree)
      return 'squashed'
  }
}
/** The commit each ref names, or '' for one there isn't: asked apart, as git stops at the first it lacks. */
const commitsOf = (refs: string[], cwd: string) =>
  Promise.all(refs.map(ref => run('git', ['rev-parse', '--verify', '-q', `${ref}^{commit}`], cwd).catch(() => '')))
// Whether each branch was merged when last looked, by its repository and name, and the commits that was of.
const mergedAt = new Map<string, { of: string; merged: Promise<boolean> }>()
/** Whether a task's branch has commits of its own that are all merged; looked at again only once a branch moves. */
async function isMerged(id: string, cwd: string, mains: string[]) {
  const branch = `machinefish/${id}`
  const base = await run('git', ['config', baseKey(id)], cwd).catch(() => '')
  const into = [...MAINS, ...(base ? [base] : [])]
  const of = [...mains, ...(await commitsOf([branch, base], cwd))].join()
  const key = `${cwd}:${id}`
  const known = mergedAt.get(key)
  if (known?.of === of) return known.merged
  const look = async () => {
    const how = await mergedInto(branch, into, cwd)
    // One with no start recorded is a finished agent's, brought from another machine.
    if (how !== 'whole' || !base) return !!how
    // One without commits yet is in what it started from, but not done: its log has only where it began.
    const log = await run('git', ['log', '-g', '--format=%H', branch, '--'], cwd).catch(() => '')
    return new Set(log.split('\n')).size > 1
  }
  const merged = look()
  mergedAt.set(key, { of, merged })
  return merged
}

// Worktrees are removed one at a time, so many at once don't swamp the disk; `cleanups` counts those still to go.
let cleaning = Promise.resolve()
let cleanups = 0
// Those under way, and what the Git drawer does, which a follow-up waits for.
const closings = new Map<string, Promise<void>>()
/** Does `work` in a chat's worktree once what's under way there is done; a run starting meanwhile waits for it. */
function alone<T>(id: string, work: () => Promise<T>) {
  const done = (closings.get(id) ?? Promise.resolve()).then(work)
  const mine: Promise<void> = done
    .then(
      () => {},
      () => {},
    )
    .then(() => {
      if (closings.get(id) === mine) closings.delete(id)
    })
  closings.set(id, mine)
  return done
}
/** Closes a task once those before it are, then tells the hub the branches left when none remain. */
const closeInTurn = (...args: Parameters<typeof closeTask>) => inTurn(args[0].id, () => closeTask(...args))
function inTurn<T>(id: string, work: () => Promise<T>) {
  cleanups++
  const turn = cleaning
  const done = alone(id, () => turn.then(work))
  cleaning = done
    .then(
      () => {},
      () => {},
    )
    .then(() => {
      if (!--cleanups) reportBranches()
    })
  return done
}
/** Removes the worktrees left of agents `hubId` started and closed, or no longer has (see the `sweep` message), as
 * closing them would, and git's records of worktrees that are gone. */
async function sweep(hubId: string, open: string[]) {
  ownHub = hubId
  for (const id of await readdir(WORKTREES).catch(() => [])) {
    // One the hub started since it listed them is in `chats`.
    if (!TASK_ID.test(id) || open.includes(id) || chats.has(id)) continue
    const dir = path.join(WORKTREES, id)
    const paths = await run('git', ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], dir)
      .then(out => out.split('\n'))
      .catch(() => [])
    // Half removed, it's no worktree, and git would take the repository around it, if any, for its own.
    if (paths[0] !== (await realpath(dir).catch(() => '')) || path.basename(paths[1]) !== '.git') continue
    const owner = await run('git', ['config', ownerKey(id)], dir).catch(() => '')
    if (!hubId || owner !== hubId) continue
    await closeInTurn({ id, repo: shown(path.dirname(paths[1])), prompt: 'Work in progress' }).then(
      () => console.log(`removed the worktree left of ${id}`),
      e => console.error(`couldn't remove the worktree left of ${id}:`, errorText(e)),
    )
  }
  for (const { path: repo } of (await readBranches()).repos)
    await gitWrite(['worktree', 'prune'], expandHome(repo)).catch(e => console.error('prune:', errorText(e)))
}

// Repositories that kept a closed task's branch, so it's still listed once no worktree leads to it.
const REPOS = path.join(path.dirname(TERMINALS), 'repos.json')
const keptIn = new Set<string>()
try {
  for (const repo of JSON.parse(readFileSync(REPOS, 'utf8'))) keptIn.add(String(repo))
} catch {} // none kept yet
function keepRepo(repo: string) {
  if (keptIn.has(repo)) return
  keptIn.add(repo)
  mkdir(path.dirname(REPOS), { recursive: true })
    .then(() => writeFile(REPOS, JSON.stringify([...keptIn])))
    .catch(e => console.error("couldn't save repos:", e))
}

// Each repository's first commit, by folder: finding it walks the whole history, and it doesn't change.
const roots = new Map<string, string>()
const originUrl = (cwd: string) => run('git', ['remote', 'get-url', 'origin'], cwd).catch(() => '')
/** What tells a repository on another machine (see Repo); neither for a folder that isn't one. */
async function identity(cwd: string) {
  const origin = originOf(await originUrl(cwd))
  if (!roots.get(cwd)) roots.set(cwd, await run('git', ['rev-list', '--max-parents=0', 'HEAD'], cwd).catch(() => ''))
  return { origin: origin || undefined, root: roots.get(cwd)?.split('\n')[0] || undefined }
}
/** The .git folder of the repository `dir` is in. A worktree's own .git file names it, which saves a git process for
 * each of what may be hundreds. */
const gitDirOf = async (dir: string) =>
  /^gitdir: (.*)\/worktrees\/[^/]+$/m.exec(await readFile(path.join(dir, '.git'), 'utf8').catch(() => ''))?.[1] ??
  run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], dir).catch(() => '')
// How far each branch is ahead, by the commits compared, which never changes.
let aheads = new Map<string, number>()
/** The repositories of the open worktrees, of closed tasks' kept branches, the default folders and those the user
 * added. */
async function knownRepos() {
  const dirs = [
    ...(await readdir(WORKTREES).catch(() => [])).map(id => path.join(WORKTREES, id)),
    ...keptIn,
    DEFAULT_FOLDER,
    settings.folders?.[info.id] ?? DEFAULT_FOLDER,
    ...(settings.added?.[info.id] ?? []),
  ]
  const gitDirs = await Promise.all(dirs.map(d => gitDirOf(expandHome(d))))
  return [...new Set(gitDirs.filter(d => path.basename(d) === '.git' && existsSync(d)))].map(d => path.dirname(d))
}
/** The task branches in them, with how far each is ahead of what its repository has checked out. */
async function readBranches() {
  const counted = new Map<string, number>()
  const branches: Branch[] = []
  const repos: Repo[] = []
  for (const cwd of await knownRepos()) {
    const pool = await run('git', ['config', 'machinefish.claudeenv'], cwd).catch(() => '')
    repos.push({ path: shown(cwd), ...(await identity(cwd)), pool: !!pool || undefined })
    const base = await run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], cwd).catch(() => 'HEAD')
    const head = await run('git', ['rev-parse', '-q', '--verify', 'HEAD'], cwd).catch(() => '')
    // A repository git can't read (a broken .git) has none to list, and mustn't hide the others'.
    const refs = await run(
      'git',
      ['for-each-ref', '--format=%(refname:lstrip=3) %(objectname)', 'refs/heads/machinefish/'],
      cwd,
    ).catch(() => '')
    const mains = await commitsOf(MAINS, cwd)
    for (const [id, sha] of refs.split('\n').map(r => r.split(' '))) {
      if (!TASK_ID.test(id)) continue
      const range = `${head}..${sha}`
      const ahead =
        aheads.get(range) ?? Number(await run('git', ['rev-list', '--count', range], cwd).catch(() => Number.NaN))
      // Deleted since they were listed, as its agent closed.
      if (Number.isNaN(ahead)) continue
      counted.set(range, ahead)
      const dir = path.join(WORKTREES, id)
      const worktree = existsSync(dir)
      const changes =
        worktree && !!(await run('git', ['--no-optional-locks', 'status', '--porcelain'], dir).catch(() => ''))
      branches.push({ id, repo: shown(cwd), base, ahead, worktree, changes, merged: await isMerged(id, cwd, mains) })
    }
  }
  aheads = counted
  return { branches, repos }
}
let reporting: Promise<void> | undefined
let stale = false
/** Reads take seconds with many worktrees, so changes that come during one share a single read after it. */
function reportBranches(): Promise<void> {
  if (reporting) stale = true
  reporting ??= readBranches()
    .then(
      ({ branches, repos }) => void send({ t: 'branches', branches, repos }),
      e => console.error('branches:', errorText(e)),
    )
    .then(() => {
      reporting = undefined
      if (!stale) return
      stale = false
      return reportBranches()
    })
  return reporting
}

/** Answers the Git drawer, about a chat's worktree or the folder of a repository. */
async function drawer(msg: Extract<HubMessage, { t: 'git.view' | 'git.show' | 'git.do' }>) {
  const { t, id, repo, task } = msg
  try {
    // Another computer's hub has no say over the repositories here.
    if (SHARED) throw new Error("This computer's repositories are for its own hub to open")
    if (task !== undefined && !TASK_ID.test(task)) throw new Error('not a task id')
    const own = await realpath(WORKTREES).catch(() => WORKTREES)
    const asked = task ? path.join(own, task) : repoDir(repo)
    const dir = await run('git', ['rev-parse', '--show-toplevel'], asked).catch(() => '')
    // Half removed, git would take the repository around it, if any, for its own.
    if (task && dir !== asked) throw new Error("This chat's worktree is gone")
    if (!dir) throw new Error(`${repo} isn't a git repository`)
    if (t === 'git.show') return send({ t, id, ...(await gitShow(dir, msg.sha)) })
    if (t === 'git.view') {
      const taskOf = (at: string) =>
        path.dirname(at) === own && TASK_ID.test(path.basename(at)) ? path.basename(at) : undefined
      return send({ t, id, ...(await gitView(dir, msg.limit, msg.key, taskOf, shown)) })
    }
    const { act } = msg
    // The chat whose worktree it's in, however the folder was given.
    const [chat] = dir.startsWith(own + path.sep) ? path.relative(own, dir).split(path.sep) : ['']
    const work = async () => {
      if (TASK_ID.test(chat) && working(chat)) throw new Error('An agent is working here; try again once it ends')
      return gitAct(dir, act)
    }
    send({ t, id, done: await (act.act === 'fetch' ? gitAct(dir, act) : alone(chat || dir, work)) })
    reportBranches()
  } catch (e) {
    send({ t, id, error: errorText(e).replace(/^Error: /, '') })
  }
}

// The hub this agent is connected to, as its `sweep` names it.
let ownHub: string | undefined
const storage = openStorage({
  worktrees: WORKTREES,
  data: DATA,
  repos: knownRepos,
  running: working,
  merged: async (repo, head, id) =>
    id ? isMerged(id, repo, await commitsOf(MAINS, repo)) : !!(await mergedInto(head, MAINS, repo)),
  hub: () => ownHub,
  shown,
  inTurn,
  settled: () => cleaning,
})

// A commit, by its SHA-1 or SHA-256 name.
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const CHUNK = 1 << 20
// A repository's folder, which must be there: git fails to start in none and reports "spawn git ENOENT".
function repoDir(repo: string) {
  const cwd = expandHome(repo)
  if (!existsSync(cwd)) throw new Error(`There's no folder ${repo} on ${info.id}`)
  return cwd
}
// How long making or taking a bundle may take, all its steps together: less than the hub waits for it, so the agent is
// free again by then.
const GIT_LIMIT = 4 * 60_000
const timeLeft = (until: number) => Math.max(1, until - Date.now())
/** Bundles `revs` of a repository into memory, never onto disk: its size, and the bundle if it's to `keep`. Stopped
 * once it's past MAX_BUNDLE, or `until`. */
function pack(cwd: string, revs: string, keep: boolean, until: number) {
  return new Promise<{ size: number; data?: Buffer }>((resolve, reject) => {
    const child = spawnProcess('git', ['bundle', 'create', '-', '--ignore-missing', '--stdin'], {
      cwd,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: timeLeft(until),
      killSignal: 'SIGKILL',
    })
    const parts: Buffer[] = []
    let size = 0
    child.stdout?.on('data', (part: Buffer) => {
      size += part.length
      if (size > MAX_BUNDLE) child.kill('SIGKILL')
      else if (keep) parts.push(part)
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(revs)
    child.on('error', reject)
    child.on('close', code => {
      if (size > MAX_BUNDLE)
        reject(
          new Error(
            `The code is over ${MAX_BUNDLE / 2 ** 20} MB ahead of the other machine's copy, more than goes between machines; fetch or pull there first`,
          ),
        )
      else if (code !== 0)
        reject(new Error(code === null ? 'Bundling the code took too long' : "git couldn't bundle it"))
      else resolve({ size, data: keep ? Buffer.concat(parts) : undefined })
    })
  })
}
/** Bundles the commit `ref` names in a repository for another machine, without what the commits in `have` (that
 * machine's; the ones unknown here don't count) lead to: the commit, and the bundle and its size unless `have` has it
 * all. `dry`: only its size, with none of it held. */
async function bundle(
  repo: string,
  ref: string,
  have: string[],
  dry?: true,
): Promise<{ sha: string; size?: number; data?: Buffer }> {
  const cwd = repoDir(repo)
  const until = Date.now() + GIT_LIMIT
  const sha = await run('git', ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], cwd, timeLeft(until))
  const not = have.filter(h => SHA.test(h)).map(h => `^${h}`)
  const revs = (tip: string) => [tip, ...not].join('\n')
  const news = ['rev-list', '-1', '--ignore-missing', '--stdin']
  if (!(await run('git', news, cwd, timeLeft(until), revs(sha)))) return { sha }
  // A bundle takes only refs, and `ref` may be any commit: so one of its own, for as long as this takes.
  const name = `refs/machinefish/${randomBytes(4).toString('hex')}`
  await gitWrite([...NO_HOOKS, 'update-ref', name, sha], cwd)
  try {
    return { sha, ...(await pack(cwd, revs(name), !dry, until)) }
  } finally {
    await gitWrite([...NO_HOOKS, 'update-ref', '-d', name], cwd).catch(() => {})
  }
}

/** Takes a bundle from another machine into a repository as its branch machinefish/<id>, at commit `sha`; with no
 * bundle, the repository has that commit already. Another computer's bundle is untrusted: its header must be whole,
 * build only on commits here and bring that commit alone, and every object pass the checks of a fetch that fscks
 * (which a fetch from a bundle skips in older gits), before any gets in. No hook runs, and nothing else changes: no
 * other ref, and no branch a worktree has checked out, which git refuses to move. */
async function unbundle(repo: string, id: string, sha: string, data: Buffer) {
  if (!TASK_ID.test(id) || !SHA.test(sha)) throw new Error('not a task id and a commit')
  const cwd = repoDir(repo)
  if (data.length) {
    const until = Date.now() + GIT_LIMIT
    // Beside the terminals, so only the owner can read the code in it, for as long as git reads its header.
    mkdirSync(DATA, { recursive: true, mode: 0o700 })
    const file = path.join(DATA, `bundle-${randomBytes(8).toString('hex')}`)
    await writeFile(file, data, { mode: 0o600 })
    const heads = await run('git', ['bundle', 'verify', file], cwd, timeLeft(until))
      .then(() => run('git', ['bundle', 'list-heads', file], cwd, timeLeft(until)))
      .finally(() => rm(file, { force: true }))
    // One head, a line of its commit and name.
    if (heads.split(' ')[0] !== sha || heads.includes('\n')) throw new Error("The bundle isn't of the commit it names")
    // Its pack, which follows the blank line that ends the header.
    const pack = data.subarray(data.indexOf('\n\n') + 2)
    await run('git', ['index-pack', '--stdin', '--fix-thin', '--strict'], cwd, timeLeft(until), pack)
  }
  await gitWrite([...NO_HOOKS, 'branch', '-f', `machinefish/${id}`, sha], cwd)
}
// The one bundle this agent takes at a time, as each is held whole in memory: by the hub's id for it, with what has
// arrived of it, until its last chunk; of one past MAX_BUNDLE, only its size. And whether it makes one, also one at a
// time.
let transfer: { id: number; parts: Buffer[]; size: number; at: number } | undefined
let making = false
const occupied = () => new Error(`${info.id} is busy with another transfer of code; try again in a moment`)
/** The bundle `id` it takes, unless it takes another; one the hub never finished sending is given up. */
function hold(id: number) {
  if (transfer && transfer.id !== id && Date.now() - transfer.at > 2 * GIT_LIMIT) transfer = undefined
  transfer ??= { id, parts: [], size: 0, at: Date.now() }
  return transfer.id === id ? transfer : undefined
}
/** Tells the hub how something it asked of a repository went. */
const answerGit = (
  id: number,
  did: Promise<{ have?: string[]; root?: string; origin?: string; sha?: string; size?: number } | undefined>,
) =>
  did.then(
    said => send({ t: 'git', id, ...said }),
    e => send({ t: 'git', id, error: errorText(e).replace(/^Error: /, '') }),
  )

/** Merges a task's branch into the branch its repository has checked out, committing its worktree's changes first;
 * not over uncommitted changes there, and never forced: a conflict leaves both as they were. */
async function mergeBranch(repo: string, id: string, prompt = 'Work in progress') {
  if (!TASK_ID.test(id)) throw new Error('not a task id')
  if (children.has(id)) throw new Error('still running')
  const cwd = expandHome(repo)
  const branch = `machinefish/${id}`
  const base = await run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], cwd).catch(() => '')
  if (!base) throw new Error(`${repo} has no branch checked out to merge ${branch} into`)
  if (await run('git', ['status', '--porcelain', '--untracked-files=no'], cwd))
    throw new Error(`${repo} has uncommitted changes on ${base}; commit or stash them, then merge again`)
  const dir = path.join(WORKTREES, id)
  if (existsSync(dir)) await commitAll(dir, prompt)
  try {
    await gitWrite([...NO_HOOKS, 'merge', '--no-edit', branch], cwd)
  } catch (e) {
    const conflicts = await run('git', ['diff', '--name-only', '--diff-filter=U'], cwd).catch(() => '')
    if (!conflicts) throw e
    await gitWrite(['merge', '--abort'], cwd)
    throw new Error(`${branch} conflicts with ${base} in ${conflicts.split('\n').join(', ')}; nothing was merged`)
  }
  return `Merged ${branch} into ${base} in ${repo}`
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

const MAX_DIRS = 500
/** What the start form may know about a folder: whether it's there and in a git work tree, and the names of the
 * folders in it to browse. Never file names or contents; a link is listed by its own name when it leads to a folder,
 * and only opened when the user browses into it. */
async function readFolder(asked: string): Promise<Folder | undefined> {
  const full = expandHome(asked)
  // A relative path would resolve against wherever the agent happens to run.
  if (!path.isAbsolute(full)) return
  const dir = path.resolve(full)
  if (!(await stat(dir).catch(() => undefined))?.isDirectory()) return
  const entries = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(e => !e.name.startsWith('.'))
  const isDir = await Promise.all(
    entries.map(
      async e =>
        e.isDirectory() ||
        (e.isSymbolicLink() && (await stat(path.join(dir, e.name)).catch(() => undefined))?.isDirectory()),
    ),
  )
  const dirs = entries
    .filter((_, i) => isDir[i])
    .map(e => e.name)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_DIRS)
  // Fails outside a work tree; the top level comes back with links resolved, so it's only used below it.
  const [top, prefix] = (
    await run('git', ['rev-parse', '--show-toplevel', '--show-prefix'], dir, 5000).catch(() => '')
  ).split('\n')
  const git = !!top
  const empty = git && !(await run('git', ['rev-parse', '--verify', '-q', 'HEAD'], dir, 5000).catch(() => ''))
  return { path: shown(dir), dirs, git, empty, root: prefix ? shown(top) : undefined }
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
  // Claude Code runs a command it's started with, which asks before it sends anything.
  'claude /web-setup': ['claude', '/web-setup'],
  'gh auth login --web': ['gh', 'auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'],
}
// Not starting with a hyphen, so a name can't pass as a flag; plugins' servers are `plugin:<plugin>:<server>` and
// claude.ai connectors `claude.ai <name>`, which only sign in.
const MCP_LOGIN = /^(claude|codex) mcp login (\w[\w .:-]*)$/
/** The program and arguments for a command the browser named, or undefined for one a terminal may not run. */
function commandArgs(command: unknown) {
  if (typeof command !== 'string') return
  if (Object.hasOwn(ACCOUNT_COMMANDS, command)) return ACCOUNT_COMMANDS[command as AccountCommand]
  const login = MCP_LOGIN.exec(command)
  return login ? [login[1], 'mcp', 'login', login[2]] : undefined
}

// Check the machine's own checkout, without fetching, prompting for credentials or changing any refs.
async function checkCloud(cwd: string, confirmed?: string) {
  const git = (...args: string[]) => run('git', args, cwd, 5000).catch(() => '')
  const urls = await git('remote', 'get-url', '--all', 'origin')
  const github =
    /^(?:https:\/\/(?:[^@/?#]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)[\w.-]+\/[\w.-]+\/?$/i
  if (!urls.split('\n').every(url => github.test(url))) return { error: 'Cloud sessions need a GitHub origin.' }
  const branch = await git('branch', '--show-current')
  if (!branch) return { error: 'Check out a branch before opening a cloud session.' }
  if (branch !== confirmed && (await git('rev-list', '--count', `refs/remotes/origin/${branch}..HEAD`)) !== '0')
    return { unpushed: branch }
}

/** What cloud runs need of GitHub here. Only whether each command succeeds is read, never its output, which may name an
 * account or a masked token. */
async function checkGithub(repo?: string): Promise<GithubCheck> {
  const ok = [() => true, () => false] as const
  const dir = expandHome(repo ?? '')
  const [gh, origin] = await Promise.all([
    // Without a timeout: stopped as it refreshes its token, gh can lose it.
    run('gh', ['auth', 'status', '--hostname', 'github.com']).then(
      () => 'in' as const,
      e => (e.code === 'ENOENT' ? 'missing' : 'out'),
    ),
    repo ? githubOrigin(dir).then(...ok) : false,
  ])
  const dry = [...NO_HOOKS, 'push', '--dry-run', 'origin', 'HEAD:refs/heads/machinefish/check']
  return { gh, push: origin && (await run('git', dry, dir, 60_000).then(...ok)) }
}

type Tell = (progress: string) => void
const INSTALL_MS = 15 * 60_000
async function download(url: string) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Couldn't download ${url} (HTTP ${res.status})`)
  return res
}
const installer =
  (cmd: string, ...args: string[]) =>
  (tell: Tell) =>
    run(cmd, args, os.homedir(), INSTALL_MS, '', tell)
/** A provider's own install script, run as its docs do; it checks what it downloads. */
const script = (url: string) => async (tell: Tell) =>
  process.platform === 'win32'
    ? installer('powershell', '-ExecutionPolicy', 'ByPass', '-c', `irm ${url}.ps1 | iex`)(tell)
    : run(
        'env',
        ['CODEX_NON_INTERACTIVE=1', 'bash'],
        os.homedir(),
        INSTALL_MS,
        await (await download(`${url}.sh`)).text(),
        tell,
      )
/** GitHub CLI's latest release for this machine, into BIN. */
async function ghRelease(tell: Tell) {
  const release = await (await download('https://api.github.com/repos/cli/cli/releases/latest')).json()
  const system = { darwin: 'macOS', linux: 'linux', win32: 'windows' }[process.platform as string]
  const name = new RegExp(`_${system}_${process.arch === 'x64' ? 'amd64' : process.arch}\\.(zip|tar\\.gz)$`)
  const asset = release.assets.find((a: { name: string }) => name.test(a.name))
  if (!asset) throw new Error('GitHub CLI has no release for this computer')
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of (await download(asset.browser_download_url)).body ?? []) {
    parts.push(part)
    size += part.length
    tell(`${Math.floor((size / asset.size) * 100)}%`)
  }
  const file = Buffer.concat(parts)
  if (asset.digest !== `sha256:${createHash('sha256').update(file).digest('hex')}`)
    throw new Error("GitHub CLI's download doesn't match its checksum")
  await mkdir(BIN, { recursive: true })
  const dir = await mkdtemp(path.join(BIN, '.gh-'))
  try {
    await writeFile(path.join(dir, asset.name), file)
    await run('tar', ['-xf', asset.name], dir)
    const gh = (await readdir(dir, { recursive: true })).find(f => /(^|[\\/])bin[\\/]gh(\.exe)?$/.test(f))
    if (!gh) throw new Error("GitHub CLI's download has no gh in it")
    renameSync(path.join(dir, gh), path.join(BIN, path.basename(gh)))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
// Each CLI's official installs, the next tried when one isn't there or fails.
const INSTALLS: Record<Exclude<CloudStep, 'verify'>, ((tell: Tell) => Promise<unknown>)[]> = {
  gh: [installer('brew', 'install', 'gh'), ghRelease],
  claude: [script('https://claude.ai/install')],
  codex: [
    installer('brew', 'install', '--cask', 'codex'),
    installer('npm', 'install', '-g', '@openai/codex'),
    script('https://chatgpt.com/codex/install'),
  ],
}
async function install(tool: keyof typeof INSTALLS, tell: Tell) {
  let failed: unknown
  for (const attempt of INSTALLS[tool])
    try {
      await attempt(tell)
      return await run(WHICH, [tool]).catch(() => {
        throw new Error(`Installed, but ${tool} isn't on this machine's PATH`)
      })
    } catch (e) {
      failed = e
    }
  throw failed
}

/** Runs a tiny Codex cloud task, which alone tells whether it can read the repository. */
async function verifyCodex(repo = '') {
  if (!repo) throw new Error('Add a GitHub repository in the sidebar first')
  const dir = expandHome(repo)
  await githubOrigin(dir)
  const env = await run('git', ['config', 'machinefish.codexenv'], dir).catch(() => '')
  const args = ['exec', '--cloud', '--json', ...(env ? ['--env', env] : []), '--']
  const out = await run(
    'codex',
    [...args, 'machinefish setup check: reply OK and change nothing.'],
    dir,
    INSTALL_MS,
    '',
  )
    // Codex tells why on either stream.
    .catch(e => {
      throw cloudError(`${e.stdout}${e.stderr}`) === CODEX_GITHUB ? new Error(CODEX_GITHUB) : e
    })
  if (cloudError(out) === CODEX_GITHUB) throw new Error(CODEX_GITHUB)
  if (!out.includes('"turn.completed"')) throw new Error("Codex's cloud task didn't finish")
}

// Each setup step under way and the requests waiting on it: a page opened again, or an orchestrator, asks again.
const steps = new Map<CloudStep, Set<number>>()
async function cloudStep(id: number, step: CloudStep, repo?: string) {
  const waiting = steps.get(step)
  if (waiting) return waiting.add(id)
  const ids = new Set([id])
  steps.set(step, ids)
  let last = ''
  const tell = (progress: string) => {
    if (progress === last) return
    last = progress
    for (const id of ids) send({ t: 'cloud.step', id, progress: progress.slice(0, 200) })
  }
  const error = await (step === 'verify' ? verifyCodex(repo) : install(step, tell)).then(
    () => undefined,
    e =>
      errorText(e)
        .split('\n')
        .at(-1)
        ?.replace(/^Error: /, '')
        .slice(0, 300),
  )
  await reportAccounts()
  for (const id of ids) send({ t: 'cloud.step', id, error })
  steps.delete(step)
}

// The local model servers Codex can use, and where each lists its models.
const SERVERS = {
  ollama: ['http://127.0.0.1:11434/api/tags', 'models', 'name'],
  lmstudio: ['http://127.0.0.1:1234/v1/models', 'data', 'id'],
} as const
const WHICH = process.platform === 'win32' ? 'where' : 'which'
/** What the machine has to run models with; API keys only as whether their env var is set. */
async function readRuntimes(): Promise<Runtimes> {
  const found = await Promise.all(
    ['claude', 'codex', 'gemini'].map(cli =>
      run(WHICH, [cli]).then(
        () => cli,
        () => '',
      ),
    ),
  )
  const local: Runtimes['local'] = {}
  for (const [provider, [url, list, name]] of Object.entries(SERVERS)) {
    const body = await fetch(url, { signal: AbortSignal.timeout(1000) })
      .then(r => r.json())
      .catch(() => undefined) // not running
    if (Array.isArray(body?.[list]))
      local[provider as keyof typeof SERVERS] = body[list].map((m: Record<string, unknown>) => String(m[name]))
  }
  const keys = Object.values(PROVIDERS).flatMap(p => ('key' in p && process.env[p.key] ? [p.key] : []))
  return { clis: found.filter(Boolean), keys, local }
}
// Claude Code answers /usage itself, without a model; bare of the user's hooks and servers, in a second or two.
const CLAUDE_USAGE = [
  '-p',
  '/usage',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--setting-sources=',
  '--tools=',
]
// How Claude is paid for here.
let account: Account['method'] | undefined
const reportAccounts = () =>
  Promise.all([readAccounts(), readRuntimes()]).then(async ([accounts, runtimes]) => {
    account = accounts.claude?.method
    send({ t: 'accounts', accounts, runtimes })
    if (accounts.claude?.method !== 'subscription') return
    claudeUsage(await run('claude', CLAUDE_USAGE, os.homedir(), 30_000, '').catch(() => ''))
    reportUsage()
  })

// Claude Code connects to every server to check it.
const MCP_TIMEOUT = 60_000
/** Each CLI's MCP servers from its own list, which never shows tokens; local-scope servers are the home folder's. */
async function readMcp(): Promise<McpServer[]> {
  const home = os.homedir()
  const [claude, codex] = await Promise.all([
    run('claude', ['mcp', 'list'], home, MCP_TIMEOUT).catch(() => ''),
    run('codex', ['mcp', 'list', '--json'], home, MCP_TIMEOUT).catch(() => '[]'),
  ])
  // `name: url (HTTP) - ! Needs authentication`, with a stdio server's command in place of the URL; Claude Code has
  // no JSON for it.
  const states: [RegExp, McpServer['status']][] = [
    [/Connected/, 'connected'],
    [/Needs authentication/, 'needs-auth'],
    [/Failed/, 'failed'],
  ]
  const servers = claude.split('\n').flatMap((line): McpServer[] => {
    const [, name, target, state] = /^(.+?): (.*) - (.+)$/.exec(line) ?? []
    if (!name) return []
    // claude.ai connectors list their URL without a transport.
    const url = /^(https?:\/\/\S+)(?: \((?:HTTP|SSE)\))?$/.exec(target)?.[1]
    return [{ cli: 'claude', name, url, status: states.find(([re]) => re.test(state))?.[1] ?? 'unchecked' }]
  })
  const auth: Record<string, McpServer['status']> = {
    not_logged_in: 'needs-auth',
    o_auth: 'signed-in',
    bearer_token: 'signed-in',
  }
  try {
    type Listed = { name: string; transport?: { url?: string | null }; auth_status?: string }
    for (const c of JSON.parse(codex) as Listed[])
      servers.push({
        cli: 'codex',
        name: c.name,
        url: c.transport?.url ?? undefined,
        status: auth[c.auth_status ?? ''] ?? 'unchecked',
      })
  } catch {}
  return servers
}
const reportMcp = (error?: string) => readMcp().then(mcp => void send({ t: 'mcp', mcp, error }))

/** Adds or removes an MCP server; the browser names it, so it's checked again here. */
async function changeMcp(change: McpChange) {
  if (typeof change.name !== 'string' || !MCP_NAME.test(change.name))
    throw new Error(`not a server name: ${change.name}`)
  const home = os.homedir()
  if (change.t === 'mcp.remove')
    return run(change.cli === 'codex' ? 'codex' : 'claude', ['mcp', 'remove', change.name], home, INSTALL_TIMEOUT)
  const url = new URL(change.url)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`not a web address: ${change.url}`)
  // User scope, as plugins install, so the server is there in every project. Codex starts signing in as it adds a
  // server and waits for it, so only Claude Code's are added here.
  await run(
    'claude',
    ['mcp', 'add', '--transport', 'http', '--scope', 'user', change.name, url.href],
    home,
    INSTALL_TIMEOUT,
  )
}

// Claude sessions in the terminals, sent when they change; each poll finishes before the next is scheduled.
let sessions: TerminalSession[] = []
let settings: Settings = {}
/** This machine's access level for a run as it starts, so a change applies from the next run on; anything else the
 * hub might send counts as sandboxed, as do another computer's chats. */
function access(task?: Task): ChatAccess {
  const level = settings.access?.[info.id]
  return !SHARED && !task?.peer && (level === 'tools' || level === 'full') ? level : 'sandboxed'
}

/** An orchestrator's `run`: a shell command, answered with its exit code and the last of its output. */
function runCommand({ id, command, cwd, timeout }: Extract<HubMessage, { t: 'run' }>) {
  // A relative folder is from home, not from wherever the agent started.
  const dir = path.resolve(os.homedir(), expandHome(cwd))
  const fail = (error: string) => send({ t: 'run', id, error })
  if (access() !== 'full') return fail("chat access here isn't Full access")
  if (!existsSync(dir)) return fail(`there's no folder ${cwd}`)
  // Detached, so a timeout stops all it started; Windows has no process groups.
  const child = spawnProcess(SHELL, ['-c', command], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr])
    stream?.setEncoding('utf8').on('data', chunk => (output = (output + chunk).slice(-4096)))
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }, timeout * 1000)
  child.on('error', e => fail(e.message))
  child.on('close', code => {
    clearTimeout(timer)
    const note = timedOut ? `\n[killed after ${timeout} s]` : ''
    send({ t: 'run', id, code: code ?? (timedOut ? 124 : 1), output: output + note })
  })
}
// The hub's session.watch requests by its id, which end with its connection, and the file each follows: from when its
// session is listed (a restored terminal's shows up a moment later) and anew when the terminal starts another session.
type Watch = { key: string; worker?: string; file?: string; stop?: () => void }
const watches = new Map<number, Watch>()
function follows() {
  for (const [id, w] of watches) {
    const session = sessions.find(t => t.key === w.key)
    const found = session && sessionFile(session, w.worker)
    if (!found || found.file === w.file) continue
    w.stop?.()
    w.file = found.file
    w.stop = follow(found, events => watches.get(id) === w && send({ t: 'session.events', id, events }))
  }
}
// Each key or paste goes a moment after the one before, so Claude Code takes none as part of another (an Enter as part
// of a paste would be a newline).
const KEY_MS = 100
/** A terminal's pty while it runs a Claude session (that one, given `sessionId`), as the user could type there; one
 * whose Claude has just exited, back at its shell, would run what's typed as a command. */
function claudeIn(key: string, sessionId?: string) {
  const session = sessions.find(t => t.key === key && (!sessionId || t.sessionId === sessionId))
  const pty = session && shells.get(key)?.pty
  return session && pty && pty.process !== path.basename(SHELL) ? { session, pty } : undefined
}
/** Types `keys` into the terminal one by one, checking before each that it still runs the session. */
function typeInto(key: string, sessionId: string, [next, ...rest]: string[]) {
  const pty = next !== undefined && claudeIn(key, sessionId)?.pty
  if (!pty) return
  pty.write(next)
  setTimeout(() => typeInto(key, sessionId, rest), KEY_MS)
}
// Images sent to a terminal's Claude session, which Claude Code attaches when their paths are pasted; private to this
// user, and removed after a day, as Claude Code has read them by then.
const SESSION_IMAGES = path.join(DATA, 'session-images')
const DAY = 24 * 60 * 60_000
/** Writes a message's images under random names, checking the hub's limits again (5 images, by extension, of up to
 * 10 MB), so a message can write no other file nor a huge one; returns their paths. */
async function saveSessionImages(images: unknown) {
  const list: (Partial<Image> | null)[] = Array.isArray(images) ? images.slice(0, 5) : []
  if (!list.length) return []
  await mkdir(SESSION_IMAGES, { recursive: true, mode: 0o700 })
  for (const name of await readdir(SESSION_IMAGES)) {
    const file = path.join(SESSION_IMAGES, name)
    const at = (await stat(file).catch(() => undefined))?.mtimeMs ?? Date.now()
    if (Date.now() - at > DAY) await rm(file, { force: true })
  }
  return Promise.all(
    list.flatMap(i => {
      const ext = typeof i?.name === 'string' && IMAGE_FILE.exec(i.name)?.[0].toLowerCase()
      const bytes = typeof i?.data === 'string' && i.data.length < 14e6 && Buffer.from(i.data, 'base64')
      if (!ext || !bytes || bytes.length > MAX_IMAGE) return []
      const file = path.join(SESSION_IMAGES, `${randomBytes(16).toString('hex')}${ext}`)
      return [writeFile(file, bytes, { mode: 0o600, flag: 'wx' }).then(() => file)]
    }),
  )
}
/** Types the answers to the question the session waits on, only while its prompt shows that question: the session
 * waiting on the user, with that call as the only one in its transcript without a result, so the keys can neither go
 * as a message of their own nor answer a permission prompt; and once until the next poll reads its status again. */
async function answer(key: string, id: unknown, answers: unknown) {
  const found = claudeIn(key)?.session
  const file = found?.status === 'waiting' && sessionFile(found)?.file
  const call = file && (await pendingQuestion(file).catch(() => undefined))
  const keys = call && call.id === id && questionKeys(answers, call.input?.questions)
  // Again, as another answer may have gone while the transcript was read.
  const session = found && claudeIn(key, found.sessionId)?.session
  if (!keys || session?.status !== 'waiting')
    return send({ t: 'notice', text: "Couldn't answer that question from the chat; answer it in the terminal" })
  session.status = 'busy'
  typeInto(key, session.sessionId, keys)
}
async function pollSessions() {
  const next = await terminalSessions(
    new Map([...shells].filter(([, s]) => typeof s.command !== 'object').map(([key, s]) => [key, s.pty.pid])),
  ).catch(() => [])
  if (JSON.stringify(next) !== JSON.stringify(sessions)) send({ t: 'terminal.sessions', sessions: next })
  sessions = next
  follows()
  setTimeout(pollSessions, 3000)
}

// The app's, the dev hub's and the dev UI's ports: machinefish's when the dev scripts beside this agent run them.
const DEV_PORTS = [7070, 7071, 5173]
const STOP_MS = 3000
const SCAN_MS = 5000
// Lists asked for within so long of a scan (by several browsers, or polled) share it.
const PORTS_MS = 2000
let scan: { at: number; ports: Promise<Port[]> } | undefined
function ports() {
  if (!scan || Date.now() - scan.at > PORTS_MS) scan = { at: Date.now(), ports: listPorts() }
  return scan.ports
}
// What a server is, by a word of its command line or its process's name.
const KINDS: [RegExp, string][] = (
  [
    ['ollama', 'Ollama, local models'],
    ['vite', 'Vite dev server'],
    ['next|next-server', 'Next.js server'],
    ['webpack|webpack-dev-server', 'Webpack dev server'],
    ['storybook|start-storybook', 'Storybook'],
    ['astro', 'Astro dev server'],
    ['expo|metro', 'React Native dev server'],
    ['wrangler|workerd', 'Cloudflare Workers dev server'],
    ['http\\.server|http-server|\\.bin/serve', 'Static file server'],
    ['uvicorn|gunicorn|flask|hypercorn', 'Python web server'],
    ['manage\\.py', 'Django server'],
    ['rails|puma', 'Rails server'],
    ['jupyter(-\\w+)?', 'Jupyter'],
    ['postgres', 'Postgres database'],
    ['redis-server', 'Redis'],
    ['mongod', 'MongoDB'],
    ['mysqld', 'MySQL database'],
    ['com\\.docker\\.backend|dockerd|docker-proxy', 'Docker containers'],
    ['ControlCenter', 'AirPlay receiver (macOS)'],
    ['rapportd', 'Handoff between Apple devices (macOS)'],
    ['sshd', 'Remote login (SSH)'],
  ] as const
).map(([words, what]) => [new RegExp(`(^|[/\\s])(${words})(\\.[cm]?js)?:?(\\s|$)`), what])
/** What a server looks to be and the folder it runs in, by its executable `exe`, `args` and `cwd`. Its command line may
 * hold secrets, so of that it tells only a name of ours or the script an interpreter was given first. */
function aboutOf(exe: string, args: string, cwd: string) {
  const app = /\/([^/]+)\.app\//.exec(exe)?.[1]
  const script =
    /^\S*?(?:node|bun|deno|python[\d.]*|ruby|php|tsx|bash|zsh|sh) (?!-)(?:\S*\/)?([\w.-]+\.(?:[cm]?[jt]sx?|py|rb|php|sh))(?=\s|$)/i.exec(
      args,
    )?.[1]
  const what = KINDS.find(([words]) => words.test(args))?.[1] ?? app ?? script
  const [id, ...inside] = path.relative(WORKTREES, cwd).split(path.sep)
  const folder = TASK_ID.test(id) ? inside : path.relative(os.homedir(), cwd).split(path.sep)
  const shown = /^(\.|Library$)/.test(folder[0] ?? '') ? '' : folder.slice(-2).join('/')
  return [what, shown].filter(Boolean).join(' · ')
}
/** The TCP ports listening here (the user's own processes', as only those show): who started each, a chat (its run or
 * worktree) or a terminal, and which are machinefish's own. */
async function listPorts(): Promise<Port[]> {
  const found = new Map<string, { pid: number; port: number; addresses: string[] }>()
  const add = (pid: number, host: string, port: number) => {
    const key = `${pid}:${port}`
    const p = found.get(key) ?? { pid, port, addresses: [] }
    found.set(key, p)
    const address = ['0.0.0.0', '::'].includes(host) ? '*' : host
    if (!p.addresses.includes(address)) p.addresses.push(address)
  }
  // An address as "127.0.0.1:80", "[::1]:80", "*:80", or "[fe80::1%en0]:80" with its interface.
  const ADDRESS = /^\[?(.*?)(?:%[^\]]*)?\]?:(\d+)$/
  if (process.platform === 'darwin') {
    // Each `p` line names a pid, and the `n` lines after it what it listens at; lsof exits 1 when nothing does.
    let pid = 0
    for (const line of (
      await run('lsof', ['-bwnP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], undefined, SCAN_MS).catch(() => '')
    ).split('\n')) {
      const m = ADDRESS.exec(line.slice(1))
      if (line[0] === 'p') pid = Number(line.slice(1))
      else if (line[0] === 'n' && m) add(pid, m[1], Number(m[2]))
    }
  } else if (process.platform === 'linux')
    // "LISTEN 0 4096 127.0.0.1:7288 0.0.0.0:* users:(("python3",pid=123,fd=3))"
    for (const line of (await run('ss', ['-Hltnp'], undefined, SCAN_MS)).split('\n')) {
      const [, , , local = '', , users = ''] = line.trim().split(/\s+/)
      const m = ADDRESS.exec(local)
      if (m) for (const [, pid] of users.matchAll(/pid=(\d+)/g)) add(Number(pid), m[1], Number(m[2]))
    }
  else return []
  const listening = [...found.values()]
  if (!listening.length) return []
  const procs = new Map<number, { ppid: number; up: number; exe: string; name: string }>()
  for (const l of (await run('ps', ['-eo', 'pid=,ppid=,etime=,comm='], undefined, SCAN_MS)).split('\n')) {
    const [pid, ppid, etime, ...comm] = l.trim().split(/\s+/)
    // [[dd-]hh:]mm:ss
    const [days, time] = etime.includes('-') ? etime.split('-') : ['0', etime]
    const up = Number(days) * 86400 + time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
    procs.set(Number(pid), { ppid: Number(ppid), up, exe: comm.join(' '), name: path.basename(comm.join(' ')) })
  }
  const cwds = new Map<number, string>()
  const pids = [...new Set(listening.map(p => p.pid))]
  // Fails when one of them has gone, still listing the others.
  const lines = await run('ps', ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')], undefined, SCAN_MS).catch(e =>
    String(e.stdout ?? ''),
  )
  const args = new Map(
    lines.split('\n').flatMap(l => {
      const m = /^\s*(\d+) (.*)/.exec(l)
      return m ? [[Number(m[1]), m[2]] as const] : []
    }),
  )
  if (process.platform === 'linux')
    for (const pid of pids)
      await realpath(`/proc/${pid}/cwd`).then(
        cwd => cwds.set(pid, cwd),
        () => {},
      )
  else {
    let pid = 0
    const out = await run('lsof', ['-bwa', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], undefined, SCAN_MS).catch(e =>
      String(e.stdout ?? ''),
    )
    for (const line of out.split('\n'))
      if (line[0] === 'p') pid = Number(line.slice(1))
      else if (line[0] === 'n') cwds.set(pid, line.slice(1))
  }
  const ancestry = (pid: number) => {
    const up: number[] = []
    for (; pid > 1 && up.length < 64; pid = procs.get(pid)?.ppid ?? 0) up.push(pid)
    return up
  }
  // This agent and what it runs under (the app, or the dev hub's tsx and pnpm, perhaps another hub's agent), the
  // process on this hub's port, and the app itself, as another copy of it runs.
  const above = new Set(ancestry(process.pid))
  const own = new Set(listening.filter(p => p.port === HUB_PORT).map(p => p.pid))
  for (const [pid, proc] of procs) if (above.has(pid) || proc.name === 'machinefish') own.add(pid)
  const runs = new Map([...children].map(([id, child]) => [child.pid, id]))
  const terminals = new Map([...shells].map(([key, s]) => [s.pty.pid, key]))
  return listening.map(p => {
    const ancestors = ancestry(p.pid)
    // Started beside this agent, not by it: what chats and terminals run comes through the agent.
    const beside = ancestors.find(pid => above.has(pid))
    const dev = DEV_PORTS.includes(p.port) && beside !== undefined && beside !== process.pid
    const [worktree] = path.relative(WORKTREES, cwds.get(p.pid) ?? '/').split(path.sep)
    return {
      ...p,
      name: procs.get(p.pid)?.name ?? '',
      about: aboutOf(procs.get(p.pid)?.exe ?? '', args.get(p.pid) ?? '', cwds.get(p.pid) ?? '/'),
      up: procs.get(p.pid)?.up,
      task: ancestors.map(pid => runs.get(pid)).find(Boolean) ?? (TASK_ID.test(worktree) ? worktree : undefined),
      terminal: ancestors.map(pid => terminals.get(pid)).find(Boolean),
      run: runs.has(p.pid) || undefined,
      own: own.has(p.pid) || dev || undefined,
    }
  })
}

/** Stops the process listening on `port`, if it's still `pid` and not machinefish's own: asks it to end, and ends it
 * if it hasn't after a few seconds. */
async function stopPort(pid: number, port: number) {
  const listed = (await listPorts()).find(p => p.pid === pid && p.port === port)
  if (!listed) throw new Error(`Nothing listens on port ${port} as process ${pid} any more`)
  if (listed.own) throw new Error(`${listed.name} on port ${port} is machinefish's own`)
  process.kill(pid, 'SIGTERM')
  for (let waited = 0; waited < STOP_MS; waited += 250) {
    await sleep(250)
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
  }
  process.kill(pid, 'SIGKILL')
}

async function reportPorts(id: number, stop?: { pid: number; port: number }) {
  let error: string | undefined
  if (stop) {
    await stopPort(Number(stop.pid), Number(stop.port)).catch(e => (error = e.message))
    scan = undefined
  }
  const listed = await ports().catch(e => {
    error ??= errorText(e)
    return []
  })
  send({ t: 'ports', id, ports: listed, error })
}

// Connections other computers have to servers here, over the hub.
const carried = pipes(data => hub?.readyState === WebSocket.OPEN && hub.send(data))
// Ports found to be the user's own servers, until when: a page opens many connections, and each look takes a while.
const servers = new Map<number, number>()
/** Refuses a port that isn't one Ports lists, and machinefish's own, through which another computer could do here
 * whatever the user can. */
async function mayCarry(port: number) {
  if (SHARED) throw new Error("This computer's servers are for its own hub to open.")
  if ((servers.get(port) ?? 0) > Date.now()) return
  let on = (await ports()).filter(p => p.port === port)
  if (!on.length) {
    // It may have started since the last look.
    scan = undefined
    on = (await ports()).filter(p => p.port === port)
  }
  if (!on.length) throw new Error(`Nothing listens on port ${port} on ${info.id} any more.`)
  if (on.some(p => p.own)) throw new Error(`Port ${port} on ${info.id} is machinefish's own.`)
  servers.set(port, Date.now() + 30_000)
}
function carry(stream: number, port: number) {
  const socket = new Socket({ allowHalfOpen: true })
  // `localhost`, whichever of its addresses the server took.
  const ready = mayCarry(port).then(
    () => void socket.connect({ port, host: 'localhost' }, () => carried.tell({ t: 'port.ack', stream, bytes: 0 })),
    e => void socket.destroy(e),
  )
  carried.add(stream, socket, ready)
}

function connect(attempt = 0) {
  // A hub on another computer lets the agent in only with its join token.
  const token = process.env.MACHINEFISH_TOKEN
  const ws = new WebSocket(HUB_URL, token ? { headers: { authorization: `Bearer ${token}` } } : {})
  hub = ws

  ws.on('open', () => {
    attempt = 0
    console.log(`connected to ${HUB_URL} as ${info.id}`)
    away = false
    toHost({ t: 'hub', machine: info })
    send({
      t: 'hello',
      machine: info,
      running: [...children.keys(), ...preparing],
      outbox: unacked(),
      moves: [...moves.values()],
      bounced: [...bounced.values()],
    })
    if (tell) send({ t: 'notice', text: `renamed from ${BASE_NAME}, which another machine already uses` })
    reportAccounts()
    reportMcp()
    send({ t: 'terminal.sessions', sessions })
    sendTokens()
    reportBranches()
    readConfig().then(
      config => send({ t: 'config', config }),
      e => console.error('config:', errorText(e)),
    )
    reportUsage()
  })
  const checking = new Map<string, number>()
  ws.on('message', async (data, binary) => {
    // The hub answers only an agent it took.
    tell = false
    if (binary) {
      const { stream, data: bytes } = unframe(data as Buffer)
      const shell = streamShells.get(stream)
      return shell ? shell.pty.write(Buffer.from(bytes)) : carried.bytes(data as Buffer)
    }
    const msg = JSON.parse(String(data)) as HubMessage
    if (msg.t === 'settings') {
      settings = msg.settings
      claudeRetention(settings).catch(e => console.error('settings:', errorText(e)))
      // The folders the user added are repositories to tell of.
      reportBranches()
    } else if (msg.t === 'config') applying = applying.then(() => applyConfig(msg.config)).catch(console.error)
    else if (msg.t === 'plugin.install') {
      const { plugin, repo } = msg
      // Queued behind applyConfig: both write Claude's plugin files.
      applying = applying
        .then(() => installPlugin(plugin, repo))
        .then(
          async () => {
            send({ t: 'plugin.result', plugin, repo })
            send({ t: 'config', config: await readConfig() })
            reportMcp()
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
    else if (msg.t === 'mcp.list') reportMcp()
    else if (msg.t === 'mcp.add' || msg.t === 'mcp.remove')
      // Queued with plugin installs: both write Claude's config.
      applying = applying
        .then(() => changeMcp(msg))
        .then(() => undefined, errorText)
        .then(reportMcp)
        .catch(console.error)
    else if (msg.t === 'folder') {
      if (typeof msg.path !== 'string') return send({ t: 'folder', id: msg.id })
      readFolder(msg.path).then(folder => send({ t: 'folder', id: msg.id, folder }))
    } else if (msg.t === 'sessions.list')
      pastSessions(WORKTREES).then(
        found => send({ t: 'sessions.list', id: msg.id, sessions: found.map(s => ({ ...s, cwd: shown(s.cwd) })) }),
        () => send({ t: 'sessions.list', id: msg.id, sessions: [] }),
      )
    else if (msg.t === 'git.view' || msg.t === 'git.show' || msg.t === 'git.do') drawer(msg)
    else if (msg.t === 'storage') {
      const { id, check, ...act } = msg
      // Another computer's hub has no say over what's on this one.
      if (SHARED) return send({ t: 'storage', id, error: 'Only its own hub may see that' })
      const done = check
        ? storage.check(check, act)
        : act.free || act.remove
          ? storage.change(act)
          : storage.measure().then(storage => ({ storage }))
      done.then(
        done => send({ t: 'storage', id, ...done }),
        e => send({ t: 'storage', id, error: errorText(e) }),
      )
    } else if (msg.t === 'repo.clone') {
      const { id } = msg
      cloneRepo(msg.url, msg.parent, progress => send({ t: 'repo.clone', id, progress })).then(
        folder => send({ t: 'repo.clone', id, path: folder }),
        e => send({ t: 'repo.clone', id, error: e.message }),
      )
    } else if (msg.t === 'task.moved') {
      if (!moves.get(msg.id)?.moving) moves.delete(msg.id)
    } else if (msg.t === 'task.move') {
      moves.set(msg.task.id, { id: msg.task.id, moving: true })
      moveTask(msg.task, msg.repo, msg.parent).then(
        repo => moveEnded({ id: msg.task.id, repo }),
        // With where its worktree is now, so the hub follows it even if the move stopped halfway.
        async e => {
          const gitDir = await run(
            'git',
            ['rev-parse', '--path-format=absolute', '--git-common-dir'],
            path.join(WORKTREES, msg.task.id),
          ).catch(() => '')
          const repo = path.basename(gitDir) === '.git' ? shown(path.dirname(gitDir)) : undefined
          moveEnded({ id: msg.task.id, repo, error: errorText(e).replace(/^Error: /, '') })
        },
      )
    } else if (msg.t === 'image')
      readImage(msg.task, String(msg.path))
        .catch(() => undefined)
        .then(data => send({ t: 'image', id: msg.id, data }))
    else if (msg.t === 'files')
      (TASK_ID.test(msg.task)
        ? run('git', ['ls-files', '--cached', '--others', '--exclude-standard'], path.join(WORKTREES, msg.task))
        : Promise.reject()
      ).then(
        out => send({ t: 'files', id: msg.id, files: out.split('\n').filter(Boolean).slice(0, MAX_FILES) }),
        () => send({ t: 'files', id: msg.id }),
      )
    else if (msg.t === 'task.acked') {
      // The hub no longer has those tasks.
      if (msg.all)
        for (const r of unacked()) if (!Object.hasOwn(msg.seqs, r.id)) rmSync(outboxFile(r.id), { force: true })
      for (const [id, seq] of Object.entries(msg.seqs)) if (TASK_ID.test(id)) trim(id, seq)
    } else if (msg.t === 'task') {
      const chat = chats.get(msg.task.id)
      if (!chat) return
      chat.task = msg.task
      tellHost(chat.task.id)
    } else if (msg.t === 'task.follow') {
      const { id, seq } = msg.task
      if (SHARED || msg.task.peer || !msg.task.cloud || !TASK_ID.test(id) || preparing.has(id) || children.has(id))
        return
      // Hello's full acknowledgment can arrive after the first recovered event.
      trim(id, seq ?? 0)
      followCloud(msg.task, msg.completed, true)
    } else if (msg.t === 'task.start' || msg.t === 'task.send') {
      const { id } = msg.task
      // Its queue only as a `task` told it: an older hub tells none, so none is sent for it.
      chats.set(id, { task: { ...msg.task, queue: chats.get(id)?.task.queue }, token: msg.token })
      tellHost(id)
      early.set(id, [])
      const started =
        msg.t === 'task.start'
          ? runTask(msg.task, msg.token, msg.trigger, msg.hub)
          : continueTask(msg.task, msg.prompt, msg.token, msg.images, msg.trigger, msg.hub)
      // Its Claude has its prompt by now; without one (it failed, or ran Codex) they go back to the hub.
      started.finally(() => {
        const waiting = early.get(id) ?? []
        early.delete(id)
        for (const s of waiting) steer(id, s)
      })
    } else if (msg.t === 'task.steer') steer(msg.id, msg)
    else if (msg.t === 'task.unsteered') bounced.delete(msg.key)
    else if (msg.t === 'cloud.fired') firing.get(msg.id)?.(msg)
    else if (msg.t === 'cloud.check') {
      if (SHARED) return
      reportAccounts()
      if (msg.repo) reportBranches()
      checkGithub(msg.repo).then(found => send({ t: 'cloud.check', id: msg.id, ...found }))
    } else if (msg.t === 'cloud.step') {
      // A paired hub may have installs made, as its terminals here could; the hub decides for whom.
      if (msg.step === 'verify' ? !SHARED : Object.hasOwn(INSTALLS, msg.step)) cloudStep(msg.id, msg.step, msg.repo)
    } else if (msg.t === 'run') {
      runCommand(msg)
    } else if (msg.t === 'task.stop') {
      const child = children.get(msg.id)
      if (child) {
        // Cloud exec forwards Ctrl-C to turn/interrupt. SIGTERM only drops the follower.
        const task = chats.get(msg.id)?.task
        const cloud = task?.cloud && task.cli === 'codex'
        if (cloud && !child.killed) {
          child.kill('SIGINT')
          setTimeout(() => {
            if (children.get(msg.id) === child) child.kill('SIGTERM')
          }, 10_000).unref()
        } else child.kill('SIGTERM')
      } else {
        stopped.add(msg.id)
        following.get(msg.id)?.abort()
      }
    } else if (msg.t === 'task.pr') openPr(msg.task)
    else if (msg.t === 'task.close') {
      const { id, repo } = msg.task
      const read = (args: string[]) => run('git', args, expandHome(repo)).catch(() => undefined)
      const session = read(['config', sessionKey(id)])
      const tip = read(['rev-parse', '--verify', '-q', `machinefish/${id}`])
      closeInTurn(msg.task, msg.discard).then(
        async kept => send({ t: 'task.closed', id, kept, session: await session, tip: await tip }),
        e => send({ t: 'task.closed', id, kept: true, error: errorText(e) }),
      )
    } else if (msg.t === 'sweep') sweep(msg.hub, msg.open).catch(e => console.error('sweep:', errorText(e)))
    else if (msg.t === 'branch.merge' || msg.t === 'branch.delete')
      (msg.t === 'branch.merge'
        ? mergeBranch(msg.repo, msg.id, msg.prompt)
        : closeTask({ id: msg.id, repo: msg.repo, prompt: '' }, true).then(() => `Deleted machinefish/${msg.id}`)
      )
        .then(
          text => send({ t: 'notice', text }),
          e => send({ t: 'notice', text: errorText(e).replace(/^Error: /, '') }),
        )
        .then(reportBranches)
    else if (msg.t === 'task.diff')
      taskDiff(msg.id).then(
        diff => send({ t: 'task.diff', id: msg.id, diff }),
        e => send({ t: 'task.diff', id: msg.id, diff: '', error: errorText(e) }),
      )
    else if (msg.t === 'term.open') {
      const replay = (output: string) => {
        const text = output.replace(QUERIES, '').replace(EOL_MARK, `$1${' '.repeat(msg.cols - 1)}\r \r`)
        ws.send(frame(msg.stream, Buffer.from(text)))
      }
      let shell = shells.get(msg.key)
      if (shell) {
        if (shell.stream !== undefined) detach(shell.stream)
        shell.pty.resize(msg.cols, msg.rows)
      } else {
        if (checking.has(msg.key)) return send({ t: 'term.exit', stream: msg.stream })
        const cloud = typeof msg.command === 'object' && msg.command
        const command = cloud ? interactiveArgs(cloud) : commandArgs(msg.command)
        let repo: string | undefined
        if (cloud) {
          const exit = { t: 'term.exit', stream: msg.stream } as const
          if (cloud.action === 'attach') {
            const previous = saved.get(msg.key)
            if (previous) replay(savedOutput(msg.key, previous))
            return send(exit)
          }
          if (SHARED || !command || typeof msg.cwd !== 'string' || !path.isAbsolute(expandHome(msg.cwd)))
            return send({ ...exit, error: 'Invalid cloud command or repository.' })
          repo = expandHome(msg.cwd)
          checking.set(msg.key, msg.stream)
          const problem = await checkCloud(repo, cloud.confirmed)
          if (checking.get(msg.key) !== msg.stream || ws !== hub || ws.readyState !== WebSocket.OPEN) return
          checking.delete(msg.key)
          if (problem) return send({ ...exit, ...problem })
        }
        if (msg.command !== undefined && !command) return send({ t: 'term.exit', stream: msg.stream })
        const detached = [...shells.entries()].filter(([, s]) => s.stream === undefined)
        if (detached.length >= MAX_DETACHED) detached[0][1].pty.kill()
        const tools = command || process.platform === 'win32' || !MF ? undefined : shellTools()
        const [file, ...args] = command ?? [SHELL, ...(tools?.args ?? [])]
        const restored = msg.command ? undefined : saved.get(msg.key)
        saved.delete(msg.key)
        // The saved folder is the agent's own record, so unlike one the browser names it needn't be a worktree.
        const cwd = repo ?? (restored?.cwd && existsSync(restored.cwd) ? restored.cwd : shellDir(msg.cwd))
        // Claude in a terminal keeps a task list on any model, for the Tasks view; the user's own setting wins.
        const env = { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', ...process.env, ...tools?.env }
        let pty: IPty
        try {
          pty = spawn(file, args, { cols: msg.cols, rows: msg.rows, cwd, env })
        } catch {
          return send({ t: 'term.exit', stream: msg.stream, error: `Couldn't start ${file}.` })
        }
        const scrollback = restored ? restoredOutput(savedOutput(msg.key, restored)) : ''
        // Written out by the save below, so output an older version kept in the saved list isn't lost with it.
        const s: Shell = { pty, scrollback, unsaved: scrollback, cwd, command: msg.command, token: tools?.token }
        shell = s
        shells.set(msg.key, s)
        sendTokens()
        // Saved at once, so a crash keeps even a shell just opened.
        // Claude can print a session URL and exit. Keep the output for the user to copy after a reload.
        if (cloud) saved.set(msg.key, {})
        if (!msg.command || cloud) saveTerminals(false)
        // Typed once the shell has started and gone quiet (its prompt drawn); typed sooner, the terminal would echo it
        // ahead of the prompt. The id comes from the saved file, so only a UUID is typed.
        const id = restored?.sessionId
        let resume = id && UUID.test(id) && settings.resumeClaude !== false ? `claude --resume ${id}\r` : ''
        let typing: NodeJS.Timeout | undefined
        pty.onData(d => {
          s.scrollback = (s.scrollback + d).slice(-SCROLLBACK)
          if (!s.command || cloud) {
            s.unsaved += d
            flushing ??= setTimeout(flushOutput, FLUSH_MS)
          }
          dirty = true
          if (s.stream !== undefined && hub?.readyState === WebSocket.OPEN) hub.send(frame(s.stream, Buffer.from(d)))
          if (!resume) return
          clearTimeout(typing)
          typing = setTimeout(() => {
            pty.write(resume)
            resume = ''
          }, RESUME_QUIET_MS)
        })
        pty.onExit(() => {
          if (cloud) flushOutput()
          shells.delete(msg.key)
          sendTokens()
          dirty = true
          clearTimeout(typing)
          if (msg.command && !cloud) {
            reportAccounts()
            reportMcp()
          }
          if (s.stream === undefined) return
          streamShells.delete(s.stream)
          send({ t: 'term.exit', stream: s.stream })
        })
      }
      if (shell.scrollback) replay(shell.scrollback)
      shell.stream = msg.stream
      streamShells.set(msg.stream, shell)
    } else if (msg.t === 'session.watch') {
      watches.get(msg.id)?.stop?.()
      watches.set(msg.id, { key: msg.key, worker: msg.worker })
      follows()
    } else if (msg.t === 'session.unwatch') {
      watches.get(msg.id)?.stop?.()
      watches.delete(msg.id)
    } else if (msg.t === 'session.send') {
      const { session } = claudeIn(msg.key) ?? {}
      if (session && typeof msg.text === 'string')
        saveSessionImages(msg.images).then(
          files => typeInto(msg.key, session.sessionId, [...files.map(f => `\x1b[200~${f}\x1b[201~`), msg.text, '\r']),
          e => send({ t: 'notice', text: `Couldn't send the images, so nothing was typed: ${errorText(e)}` }),
        )
    } else if (msg.t === 'session.answer') answer(msg.key, msg.id, msg.answers)
    else if (msg.t === 'git.have') {
      const cwd = expandHome(String(msg.repo))
      const tips = ['for-each-ref', '--sort=-committerdate', '--count=1000', '--format=%(objectname)']
      answerGit(
        msg.id,
        identity(cwd).then(async repo => ({
          ...repo,
          // Without credentials it may carry: another machine clones with its own.
          url: cloneTarget((await originUrl(cwd)).replace(/^(https:\/\/)[^/]*@/, '$1'))?.url,
          have: (await run('git', [...tips, 'refs/heads', 'refs/remotes'], cwd).catch(() => '')).split('\n'),
          sha:
            msg.ref === undefined
              ? undefined
              : await run('git', ['rev-parse', '--verify', '-q', '--end-of-options', `${msg.ref}^{commit}`], cwd).catch(
                  () => undefined,
                ),
        })),
      )
    } else if (msg.t === 'git.bundle') {
      const { id, dry } = msg
      // Measuring one holds none.
      if (!dry && making) return void answerGit(id, Promise.reject(occupied()))
      making ||= !dry
      answerGit(
        id,
        bundle(String(msg.repo), String(msg.ref), Array.isArray(msg.have) ? msg.have : [], dry).then(
          ({ sha, size, data }) => {
            for (let at = 0; at < (data?.length ?? 0); at += CHUNK)
              send({ t: 'git', id, data: data?.subarray(at, at + CHUNK).toString('base64') })
            return { sha, size }
          },
        ),
      ).then(() => {
        if (!dry) making = false
      })
    } else if (msg.t === 'git.chunk') {
      const part = Buffer.from(String(msg.data), 'base64')
      // A commit that's here already comes with no bundle, in the one chunk: that waits for no other.
      const bare = !part.length && msg.branch !== undefined && transfer?.id !== msg.id
      const mine = bare ? { parts: [] as Buffer[], size: 0 } : hold(msg.id)
      if (mine) {
        mine.size += part.length
        mine.parts = mine.size > MAX_BUNDLE ? [] : [...mine.parts, part]
      }
      if (msg.branch === undefined) return
      const took = !mine
        ? Promise.reject(occupied())
        : mine.size > MAX_BUNDLE
          ? Promise.reject(new Error('The bundle is too large'))
          : unbundle(String(msg.repo), msg.branch, String(msg.sha), Buffer.concat(mine.parts))
      answerGit(
        msg.id,
        took.then(() => undefined),
      ).then(() => {
        if (mine && transfer === mine) transfer = undefined
        reportBranches()
      })
    } else if (msg.t === 'ports') reportPorts(msg.id)
    else if (msg.t === 'port.stop') reportPorts(msg.id, msg)
    else if (msg.t === 'port.connect') carry(msg.stream, msg.port)
    else if (msg.t === 'term.resize') streamShells.get(msg.stream)?.pty.resize(msg.cols, msg.rows)
    else if (msg.t === 'term.kill') {
      // Closing the block forgets the shell, saved state included.
      checking.delete(msg.key)
      shells.get(msg.key)?.pty.kill()
      dirty = saved.delete(msg.key) || dirty
    } else {
      detach(msg.stream)
      carried.take(msg)
    }
  })
  // Logged once per outage; retries follow via 'close'.
  ws.on('error', e => {
    if (!attempt) console.error(`can't connect to ${HUB_URL}: ${e.message}`)
  })
  ws.on('close', code => {
    // The hub has another machine by this name: try the next, "name-2", "name-3"…, which it then keeps for us.
    if (code === NAME_TAKEN) {
      info.id = `${BASE_NAME}-${++renamed + 1}`
      tell = true
    }
    for (const stream of [...streamShells.keys()]) detach(stream)
    carried.end()
    for (const w of watches.values()) w.stop?.()
    watches.clear()
    transfer = undefined
    // Whether their sessions started is unknown, so they follow the branch, for a while, as if they had.
    for (const answer of firing.values()) answer({ lost: true })
    // Once per outage, with what the hub hasn't got of each run, so its chat here starts with that.
    if (!away) {
      away = true
      toHost({ t: 'hub' })
      for (const r of unacked()) if (r.t === 'task.event') toHost(r)
    }
    for (const id of chats.keys()) sendQueued(id)
    // Exponential backoff with jitter so many agents don't reconnect in lockstep after a hub restart.
    const delay = Math.min(10_000, 1000 * 2 ** attempt) * (0.8 + Math.random() * 0.4)
    setTimeout(() => connect(attempt + 1), delay)
  })
}

connect()
sample(0)
pollSessions()
persist()
setInterval(reportUsage, 60_000)
setInterval(reportAccounts, 5 * 60_000)
// The user's own commits change how far ahead a branch is; anything machinefish does reports them at once.
setInterval(reportBranches, 5 * 60_000)
