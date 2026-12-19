import os from 'node:os'
import { type AgentMessage, HUB_PORT, type MachineInfo, type OS } from '@fleet/protocol'
import { WebSocket } from 'ws'

const HUB_URL = process.env.FLEET_HUB ?? `ws://127.0.0.1:${HUB_PORT}/agent`
const STATS_MS = 2000
const platforms: Record<string, OS> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }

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

function connect(attempt = 0) {
  const ws = new WebSocket(HUB_URL)
  const send = (msg: AgentMessage) => ws.send(JSON.stringify(msg))
  let timer: NodeJS.Timeout | undefined

  ws.on('open', () => {
    attempt = 0
    console.log(`connected to ${HUB_URL} as ${info.id}`)
    send({ t: 'hello', machine: info })
    timer = setInterval(() => send({ t: 'stats', cpu: cpuPercent(), memUsed: os.totalmem() - os.freemem() }), STATS_MS)
  })
  ws.on('error', () => {}) // reported via 'close'
  ws.on('close', () => {
    clearInterval(timer)
    // Exponential backoff with jitter so many agents don't reconnect in lockstep after a hub restart.
    const delay = Math.min(30_000, 1000 * 2 ** attempt) * (0.8 + Math.random() * 0.4)
    setTimeout(() => connect(attempt + 1), delay)
  })
}

connect()
