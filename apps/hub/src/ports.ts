import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { type AddressInfo, connect, createServer, Socket } from 'node:net'
import { type Pipes, pipes } from '@machinefish/protocol/pipe'
import { WebSocket } from 'ws'
import { dialPorts } from './p2p.ts'

const WAIT = 10_000
// Unused for so long, a port is this computer's own again.
const IDLE = 10 * 60_000
type Way = { pipes: Pipes; post: (data: string | Uint8Array) => void; close?: () => void }

// The ways to joined hubs, each shared by every connection to its machines.
const links = new Map<string, Promise<Way>>()
function linkTo(key: string) {
  const made = links.get(key)
  if (made) return made
  const link = dialPorts(key).then((ws): Way => {
    const post = (data: string | Uint8Array) => ws.readyState === WebSocket.OPEN && ws.send(data)
    const carried = pipes(post)
    ws.on('message', (data, binary) => {
      try {
        binary ? carried.bytes(data as Buffer) : carried.take(JSON.parse(String(data)))
      } catch {
        ws.terminate() // a bad message ends the link rather than the hub
      }
    })
    ws.on('close', () => {
      if (links.get(key) === link) links.delete(key)
      carried.end()
    })
    return { pipes: carried, post, close: () => ws.close() }
  })
  links.set(key, link)
  link.catch(() => links.delete(key))
  return link
}
/** Closes the way to a joined hub if no port open here, nor one being opened, uses it. */
const leave = (key: string) =>
  links.get(key)?.then(
    link => {
      if (opening.has(key) || [...opened.keys()].some(k => k.startsWith(`${key}/`))) return
      links.delete(key)
      link.close?.()
    },
    () => {},
  )

const answers = (host: string, port: number) =>
  new Promise<boolean>(done => {
    const socket = connect({ host, port })
    socket.on('connect', () => done(true)).on('error', () => done(false))
    socket.on('connect', () => socket.destroy())
  })

/** Listens on `port` of both of this computer's loopback addresses, as `localhost` may mean either; undefined if
 * something here has it. */
async function listen(port: number, take: (socket: Socket) => void) {
  // One that listens on every address wouldn't stop this from taking its place on loopback.
  if (port && ((await answers('127.0.0.1', port)) || (await answers('::1', port)))) return
  const [v4, v6] = [createServer({ allowHalfOpen: true }, take), createServer({ allowHalfOpen: true }, take)]
  const close = () => {
    v4.close()
    v6.close()
  }
  try {
    await once(v4.listen(port, '127.0.0.1'), 'listening')
    const at = (v4.address() as AddressInfo).port
    await once(v6.listen(at, '::1'), 'listening').catch(e => {
      // A computer without IPv6 does without.
      if (e.code === 'EADDRINUSE') throw e
    })
    return { at, close }
  } catch {
    close()
  }
}

// The ports open here, by whose machine's server each reaches.
const opened = new Map<string, Promise<number>>()
// How many are being tried, by joined hub.
const opening = new Map<string, number>()

/** Makes `port` on another machine's localhost one on this computer's, by the same number if it's free here (or with
 * `exact`, not at all): which one. `own`: the way to this hub's machines, when it's not joined hub `network`'s. */
export async function openPort(own: Way, machineId: string, port: number, network?: string, exact?: boolean) {
  const way = async () => (network ? linkTo(network) : own)
  const carry = async (socket: Socket, told?: (error?: string) => void) => {
    const { pipes, post } = await way()
    if (socket.destroyed) return // it left meanwhile, so nothing would tell the other end
    // Not one that this hub or another counts up to, as both route by it.
    const stream = randomInt(2 ** 31, 2 ** 32)
    pipes.add(stream, socket, undefined, told)
    post(JSON.stringify({ t: 'port.connect', stream, machineId, port }))
  }
  // Tried once first, so what's wrong is told here rather than by a browser's error page.
  const trial = new Socket()
  if (network) opening.set(network, (opening.get(network) ?? 0) + 1)
  try {
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`${machineId} didn't answer`)), WAIT)
      const told = (error?: string) => {
        clearTimeout(timer)
        error ? fail(new Error(error)) : done()
      }
      carry(trial, told).catch(e => told(e.message))
    })
  } finally {
    trial.destroy()
    if (network) {
      const left = (opening.get(network) ?? 1) - 1
      left ? opening.set(network, left) : opening.delete(network)
      leave(network)
    }
  }

  const key = `${network ?? ''}/${machineId}/${port}`
  const made = opened.get(key)
  if (made) return made
  let open = 0
  let idle: NodeJS.Timeout | undefined
  let close = () => {}
  const rest = () => {
    clearTimeout(idle)
    if (!open) idle = setTimeout(close, IDLE)
  }
  const take = (socket: Socket) => {
    open++
    clearTimeout(idle)
    socket.on('error', () => {})
    socket.on('close', () => {
      open--
      rest()
    })
    carry(socket).catch(() => socket.destroy())
  }
  const listening = (async () => {
    // Well away from it, as its neighbor's number is often another of the same project's servers.
    for (const at of exact ? [port] : [port, port + 8000, port + 18_000, 0]) {
      const server = at < 65_536 && (await listen(at, take))
      if (!server) continue
      close = () => {
        server.close()
        opened.delete(key)
        if (network) leave(network)
      }
      rest()
      return server.at
    }
    throw new Error(`Port ${port} is taken on this computer`)
  })()
  opened.set(key, listening)
  listening.catch(() => {
    opened.delete(key)
    if (network) leave(network)
  })
  return listening
}
