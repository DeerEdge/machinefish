import { createServer } from 'node:http'
import { type AgentMessage, type ClientMessage, HUB_PORT, type MachineState } from '@fleet/protocol'
import { WebSocket, WebSocketServer } from 'ws'

const HISTORY = 30
const machines = new Map<string, MachineState>()
const agents = new WebSocketServer({ noServer: true })
const clients = new WebSocketServer({ noServer: true })

const send = (ws: WebSocket, msg: ClientMessage) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg))
const broadcast = (machine: MachineState) => {
  for (const ws of clients.clients) send(ws, { t: 'machine', machine })
}

agents.on('connection', ws => {
  let machine: MachineState | undefined
  ws.on('message', data => {
    const msg = JSON.parse(String(data)) as AgentMessage
    if (msg.t === 'hello') {
      const prev = machines.get(msg.machine.id)
      machine = { ...msg.machine, online: true, cpu: prev?.cpu ?? [], memUsed: 0 }
      machines.set(machine.id, machine)
    } else if (machine) {
      machine.cpu = [...machine.cpu, msg.cpu].slice(-HISTORY)
      machine.memUsed = msg.memUsed
    }
    if (machine) broadcast(machine)
  })
  ws.on('close', () => {
    if (!machine) return
    machine.online = false
    broadcast(machine)
  })
})

clients.on('connection', ws => send(ws, { t: 'snapshot', machines: [...machines.values()] }))

const server = createServer((_, res) => res.writeHead(404).end())
server.on('upgrade', (req, socket, head) => {
  const wss = { '/agent': agents, '/client': clients }[req.url ?? '']
  if (!wss) return socket.destroy()
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req))
})

// Loopback only until machine auth lands; remote machines will connect over Tailscale with keys.
server.listen(HUB_PORT, '127.0.0.1', () => console.log(`hub listening on 127.0.0.1:${HUB_PORT}`))
