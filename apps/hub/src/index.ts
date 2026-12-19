import { createServer } from 'node:http'
import {
  type AgentMessage,
  type ClientMessage,
  type ClientRequest,
  HUB_PORT,
  type HubMessage,
  type MachineState,
  unframe,
} from '@fleet/protocol'
import { type RawData, WebSocket, WebSocketServer } from 'ws'

const HISTORY = 30
const machines = new Map<string, MachineState>()
const agentSockets = new Map<string, WebSocket>()
const streams = new Map<number, { client: WebSocket; agent: WebSocket }>()
let nextStream = 1

const agents = new WebSocketServer({ noServer: true })
const clients = new WebSocketServer({ noServer: true })

const json = (ws: WebSocket, msg: ClientMessage | HubMessage) =>
  ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg))
const broadcast = (machine: MachineState) => {
  for (const ws of clients.clients) json(ws, { t: 'machine', machine })
}
const streamOf = (data: RawData) => streams.get(unframe(data as Buffer).stream)

function endStreams(match: (s: { client: WebSocket; agent: WebSocket }) => boolean, notify: 'client' | 'agent') {
  for (const [stream, s] of streams) {
    if (!match(s)) continue
    streams.delete(stream)
    json(s[notify], notify === 'client' ? { t: 'term.exit', stream } : { t: 'term.close', stream })
  }
}

agents.on('connection', ws => {
  let machine: MachineState | undefined
  ws.on('message', (data, binary) => {
    if (binary) {
      const s = streamOf(data)
      if (s?.agent === ws) s.client.send(data)
      return
    }
    const msg = JSON.parse(String(data)) as AgentMessage
    if (msg.t === 'hello') {
      const prev = machines.get(msg.machine.id)
      machine = { ...msg.machine, online: true, cpu: prev?.cpu ?? [], memUsed: 0 }
      machines.set(machine.id, machine)
      agentSockets.set(machine.id, ws)
    } else if (msg.t === 'term.exit') {
      const s = streams.get(msg.stream)
      streams.delete(msg.stream)
      if (s) json(s.client, msg)
      return
    } else if (machine) {
      machine.cpu = [...machine.cpu, msg.cpu].slice(-HISTORY)
      machine.memUsed = msg.memUsed
    }
    if (machine) broadcast(machine)
  })
  ws.on('close', () => {
    endStreams(s => s.agent === ws, 'client')
    if (!machine) return
    if (agentSockets.get(machine.id) === ws) agentSockets.delete(machine.id)
    machine.online = false
    broadcast(machine)
  })
})

clients.on('connection', ws => {
  json(ws, { t: 'snapshot', machines: [...machines.values()] })
  ws.on('message', (data, binary) => {
    if (binary) {
      const s = streamOf(data)
      if (s?.client === ws) s.agent.send(data)
      return
    }
    const msg = JSON.parse(String(data)) as ClientRequest
    if (msg.t === 'term.open') {
      const agent = agentSockets.get(msg.machineId)
      if (!agent) return
      const stream = nextStream++
      streams.set(stream, { client: ws, agent })
      json(agent, { t: 'term.open', stream, cols: msg.cols, rows: msg.rows })
      json(ws, { t: 'term.opened', ref: msg.ref, stream })
    } else {
      const s = streams.get(msg.stream)
      if (s?.client !== ws) return
      if (msg.t === 'term.close') streams.delete(msg.stream)
      json(s.agent, msg)
    }
  })
  ws.on('close', () => endStreams(s => s.client === ws, 'agent'))
})

const server = createServer((_, res) => res.writeHead(404).end())
server.on('upgrade', (req, socket, head) => {
  const wss = { '/agent': agents, '/client': clients }[req.url ?? '']
  if (!wss) return socket.destroy()
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req))
})

// Loopback only until machine auth lands; remote machines will connect over Tailscale with keys.
server.listen(HUB_PORT, '127.0.0.1', () => console.log(`hub listening on 127.0.0.1:${HUB_PORT}`))
