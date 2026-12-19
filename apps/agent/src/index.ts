import { execFile, spawn as spawnProcess } from 'node:child_process'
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

async function runTask(task: Task) {
  const dir = path.join(WORKTREES, task.id)
  const fail = (message: string) => {
    send({ t: 'task.event', id: task.id, event: { type: 'error', message, uuid: crypto.randomUUID() } })
    send({ t: 'task.exit', id: task.id, ok: false })
  }
  try {
    const repo = task.repo.replace(/^~(?=$|\/)/, os.homedir())
    await promisify(execFile)('git', ['-C', repo, 'worktree', 'add', '-b', `fleet/${task.id}`, dir])
  } catch (e) {
    return fail(String((e as { stderr?: string }).stderr || e).trim())
  }
  // acceptEdits: the agent may edit files in its worktree; shell commands still need permission rules.
  const args = ['-p', task.prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits']
  const child = spawnProcess('claude', args, { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] })
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      send({ t: 'task.event', id: task.id, event: JSON.parse(line) })
    } catch {} // not JSON: nothing to show
  })
  child.on('error', e => fail(e.message))
  child.on('close', code => code !== null && send({ t: 'task.exit', id: task.id, ok: code === 0 }))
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
