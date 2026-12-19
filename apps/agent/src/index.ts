import { type ChildProcess, execFile, spawn as spawnProcess } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import {
  type AgentMessage,
  frame,
  HUB_PORT,
  type HubMessage,
  type MachineInfo,
  type OS,
  type Task,
  type TaskEvent,
  unframe,
} from '@fleet/protocol'
import { type IPty, spawn } from 'node-pty'
import { WebSocket } from 'ws'

const HUB_URL = process.env.FLEET_HUB ?? `ws://127.0.0.1:${HUB_PORT}/agent`
const STATS_MS = 2000
const platforms: Record<string, OS> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }
const SHELL = process.env.SHELL ?? (process.platform === 'win32' ? 'powershell.exe' : 'bash')
const terminals = new Map<number, IPty>()
const WORKTREES = path.join(os.homedir(), '.fleet', 'worktrees')
let hub: WebSocket | undefined
// Tasks outlive a hub connection, so they report through whichever socket is current.
const send = (msg: AgentMessage) => hub?.readyState === WebSocket.OPEN && hub.send(JSON.stringify(msg))

const info: MachineInfo = {
  id: os.hostname().split('.')[0],
  os: platforms[process.platform] ?? 'Linux',
  arch: os.arch(),
  cpuModel: os.cpus()[0]?.model ?? 'unknown',
  cores: os.availableParallelism(),
  memTotal: os.totalmem(),
}

// CPU % is busy time over total time since the previous sample, across all cores.
let last = os.cpus()
function cpuPercent() {
  const now = os.cpus()
  let busy = 0
  let total = 0
  now.forEach((c, i) => {
    const p = last[i]?.times ?? c.times
    const t = (Object.keys(c.times) as (keyof typeof c.times)[]).reduce((sum, k) => sum + c.times[k] - p[k], 0)
    busy += t - (c.times.idle - p.idle)
    total += t
  })
  last = now
  return total ? Math.round((busy / total) * 100) : 0
}

const run = (cmd: string, args: string[], cwd: string) =>
  promisify(execFile)(cmd, args, { cwd, maxBuffer: 64 << 20 }).then(r => r.stdout.trim())
const errorText = (e: unknown) => String((e as { stderr?: string }).stderr || e).trim()
const MAX_DIFF = 2 << 20
const opening = new Set<string>()
// Recorded at creation: the branch the task forked from, or the commit if HEAD was detached.
const baseKey = (id: string) => `branch.fleet/${id}.fleetbase`
// Kept with the branch rather than in memory so follow-ups still resume the conversation after an agent restart.
const sessionKey = (id: string) => `branch.fleet/${id}.fleetsession`
const children = new Map<string, ChildProcess>()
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

async function openPr(task: Task) {
  if (opening.has(task.id)) return
  opening.add(task.id)
  const dir = path.join(WORKTREES, task.id)
  try {
    await run('git', ['add', '--all'], dir)
    const title = task.prompt.trim().split('\n')[0].slice(0, 72)
    if (await run('git', ['status', '--porcelain'], dir)) await run('git', ['commit', '-m', title], dir)
    await run('git', ['push', '-u', 'origin', `fleet/${task.id}`], dir)
    const base = await run('git', ['config', baseKey(task.id)], dir)
    const onto = /^[0-9a-f]{40}$/.test(base) ? [] : ['--base', base]
    const url = await run('gh', ['pr', 'create', '--fill', '--head', `fleet/${task.id}`, ...onto], dir)
    report(task.id, { type: 'pr', url })
  } catch (e) {
    report(task.id, { type: 'error', message: errorText(e) })
  } finally {
    opening.delete(task.id)
  }
}

const fail = (id: string, message: string) => {
  report(id, { type: 'error', message })
  send({ t: 'task.exit', id, ok: false })
}

function claude(id: string, args: string[]) {
  const dir = path.join(WORKTREES, id)
  // acceptEdits: file edits (and filesystem-only shell commands) in the worktree run unprompted; anything else
  // needs a permission rule, since headless runs cannot ask.
  args = [...args, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits']
  const child = spawnProcess('claude', args, { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] })
  children.set(id, child)
  createInterface({ input: child.stdout }).on('line', line => {
    let event: TaskEvent
    try {
      event = JSON.parse(line)
    } catch {
      return // not JSON: nothing to show
    }
    if (event.type === 'system' && event.subtype === 'init')
      run('git', ['config', sessionKey(id), String(event.session_id)], dir).catch(e =>
        report(id, { type: 'error', message: errorText(e) }),
      )
    send({ t: 'task.event', id, event })
  })
  child.on('error', e => report(id, { type: 'error', message: e.message })) // 'close' still follows
  // A stopped run has no exit code, so it counts as failed.
  child.on('close', code => {
    children.delete(id)
    send({ t: 'task.exit', id, ok: code === 0 })
  })
}

async function runTask(task: Task) {
  const dir = path.join(WORKTREES, task.id)
  try {
    const repo = task.repo.replace(/^~(?=$|\/)/, os.homedir())
    const base = await run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], repo).catch(() =>
      run('git', ['rev-parse', 'HEAD'], repo),
    )
    await run('git', ['worktree', 'add', '-b', `fleet/${task.id}`, dir], repo)
    await run('git', ['config', baseKey(task.id), base], repo)
  } catch (e) {
    return fail(task.id, errorText(e))
  }
  claude(task.id, ['-p', task.prompt])
}

async function continueTask(id: string, prompt: string) {
  try {
    const session = await run('git', ['config', sessionKey(id)], path.join(WORKTREES, id))
    claude(id, ['-p', prompt, '--resume', session])
  } catch (e) {
    fail(id, errorText(e))
  }
}

function connect(attempt = 0) {
  const ws = new WebSocket(HUB_URL)
  hub = ws
  let timer: NodeJS.Timeout | undefined

  ws.on('open', () => {
    attempt = 0
    console.log(`connected to ${HUB_URL} as ${info.id}`)
    send({ t: 'hello', machine: info })
    timer = setInterval(() => send({ t: 'stats', cpu: cpuPercent(), memUsed: os.totalmem() - os.freemem() }), STATS_MS)
  })
  ws.on('message', (data, binary) => {
    if (binary) {
      const { stream, data: bytes } = unframe(data as Buffer)
      return terminals.get(stream)?.write(Buffer.from(bytes))
    }
    const msg = JSON.parse(String(data)) as HubMessage
    if (msg.t === 'task.start') runTask(msg.task)
    else if (msg.t === 'task.send') continueTask(msg.id, msg.prompt)
    else if (msg.t === 'task.stop') children.get(msg.id)?.kill()
    else if (msg.t === 'task.pr') openPr(msg.task)
    else if (msg.t === 'task.diff')
      taskDiff(msg.id).then(
        diff => send({ t: 'task.diff', id: msg.id, diff }),
        e => send({ t: 'task.diff', id: msg.id, diff: '', error: errorText(e) }),
      )
    else if (msg.t === 'term.open') {
      const pty = spawn(SHELL, [], { cols: msg.cols, rows: msg.rows, cwd: os.homedir(), env: process.env })
      terminals.set(msg.stream, pty)
      pty.onData(d => ws.send(frame(msg.stream, Buffer.from(d))))
      pty.onExit(() => {
        if (terminals.delete(msg.stream)) send({ t: 'term.exit', stream: msg.stream })
      })
    } else if (msg.t === 'term.resize') terminals.get(msg.stream)?.resize(msg.cols, msg.rows)
    else {
      terminals.get(msg.stream)?.kill()
      terminals.delete(msg.stream)
    }
  })
  ws.on('error', () => {}) // reported via 'close'
  ws.on('close', () => {
    clearInterval(timer)
    // Without scrollback resume yet, a terminal can't be reattached, so don't leave shells running.
    for (const pty of terminals.values()) pty.kill()
    terminals.clear()
    // Exponential backoff with jitter so many agents don't reconnect in lockstep after a hub restart.
    const delay = Math.min(30_000, 1000 * 2 ** attempt) * (0.8 + Math.random() * 0.4)
    setTimeout(() => connect(attempt + 1), delay)
  })
}

connect()
