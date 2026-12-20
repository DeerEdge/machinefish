/// <reference path="./hyperdht.d.ts" />
import { type ChildProcess, fork } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, Server } from 'node:http'
import { type AddressInfo, createServer, type Server as TcpServer } from 'node:net'
import { hostname } from 'node:os'
import path from 'node:path'
import { duplexPair } from 'node:stream'
import { PERMISSIONS, type Peer, type Permission } from '@machinefish/protocol'
import DHT, { type Socket } from 'hyperdht'
import { WebSocket } from 'ws'

// Computers join a hub with an access code, then reach it over HyperDHT, Holepunch's public DHT: it finds the hub by
// its public key and holepunches a direct, end-to-end encrypted (Noise) connection, on one network or across NATs. The
// hub serves HTTP and WebSockets over those connections as over TCP, to the computers it paired only, each known by
// its own keypair, with a permission checked as each connection opens.
const NAME = process.env.MACHINEFISH_MACHINE ?? hostname().split('.')[0]
const CODE_MS = 10 * 60_000
const UNREACHABLE = "Couldn't reach the hub directly; both computers on Tailscale works"
// The agent a hub runs to share this computer with a network; the desktop app names its bundled copy.
const AGENT = process.env.MACHINEFISH_AGENT ?? path.resolve(import.meta.dirname, '../../agent/src/index.ts')
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

type Entry = Omit<Peer, 'key' | 'error'>
const hex = (b: Buffer) => b.toString('hex')
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const can = (p: Permission | undefined, want: 'read' | 'share') => p === want || p === 'both'
const known = (p: unknown): p is Permission => typeof p === 'string' && Object.hasOwn(PERMISSIONS, p)
// What both allow: a joined hub can take away what this computer chose to do there, never add to it.
const meet = (chose: Permission, may: Permission) =>
  may === chose || may === 'both' ? chose : chose === 'both' ? may : undefined
// A joined computer's request to hear what it may do here, now and whenever that changes.
const WATCH = '{"watch":true}'

let data = ''
let http: Server
let changed: (notice?: string) => void
let keyPair: ReturnType<typeof DHT.keyPair>
let dht: DHT | undefined
// Started only once there's someone to reach: the DHT sees this computer's address.
const node = () => (dht ??= new DHT({ keyPair }))
// Behind some routers each new connection has to punch through again, which the DHT allows only every 20 seconds, so
// a view's connections would fail; reusing the route a hub's lasting connection (its watch) opened avoids that.
const dial = (key: Buffer) => node().connect(key, { reusableSocket: true })
let listening: Promise<void> | undefined

// This hub's side: the computers it paired, its unused codes (their secret's hash → expiry), each paired
// computer's open connections, dropped when its permission changes, and the machine names paired computers' agents
// took, kept past a revoke so no other computer can take one.
const peers = new Map<string, Entry>()
const codes = new Map<string, number>()
const open = new Map<Socket, string>()
const peerOf = new WeakMap<object, string>()
const names = new Map<string, string>()
const drop = (key: string, keep?: Socket) => {
  for (const [stream, k] of open) if (k === key && stream !== keep) stream.destroy()
}
// The joining side: the hubs this computer joined (with what it chose to do there, once a hub allowed less), why one
// can't be reached, a loopback port per hub that carries each connection to it, the agent sharing this computer with
// it, and the connection that hears what it may do there.
const networks = new Map<string, Entry & { chose?: Permission; auto?: true }>()
const errors = new Map<string, string>()
const tunnels = new Map<string, { tcp: TcpServer; port: Promise<number> }>()
const sharing = new Map<string, Promise<ChildProcess>>()
const watches = new Map<string, Socket>()
// Hubs this computer is joining, which may view it as soon as they've paired, before it hears they have.
const joining = new Set<string>()

// Authorization records, so only the owner can read them; one save at a time, renamed into place.
let saving = Promise.resolve()
function save(file: string, map: Map<string, unknown>) {
  const to = path.join(data, file)
  const text = JSON.stringify(Object.fromEntries(map))
  saving = saving
    .then(async () => {
      await writeFile(`${to}.tmp`, text, { mode: 0o600 })
      await chmod(`${to}.tmp`, 0o600)
      await rename(`${to}.tmp`, to)
    })
    .catch(e => console.error(`couldn't save ${to}:`, e))
}
async function load<T>(file: string, into: Map<string, T>) {
  const saved = await readFile(path.join(data, file), 'utf8')
    .then(JSON.parse)
    .catch(() => ({}))
  for (const [key, entry] of Object.entries(saved)) into.set(key, entry as T)
}

/** Loads this hub's keypair (made once), the computers it paired and the hubs it joined, and reconnects to those. */
export async function openP2p(dir: string, server: Server, onChange: (notice?: string) => void) {
  ;[data, http, changed] = [dir, server, onChange]
  const file = path.join(dir, 'dht.seed')
  // A new seed ends every pairing, so only a missing one is made, and it's written whole or not at all.
  let seed = await readFile(file).catch(e => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!seed) {
    seed = randomBytes(32)
    await writeFile(`${file}.tmp`, seed, { mode: 0o600 })
    await chmod(`${file}.tmp`, 0o600)
    await rename(`${file}.tmp`, file)
  }
  keyPair = DHT.keyPair(seed)
  await load('peers.json', peers)
  await load('names.json', names)
  await load('networks.json', networks)
  if (peers.size) listen().catch(e => console.error("p2p: couldn't listen:", e.message))
  for (const key of networks.keys()) sync(key)
}

const listen = () =>
  (listening ??= node()
    .createServer({ reusableSocket: true }, accept)
    .listen(keyPair)
    .catch(e => {
      listening = undefined
      throw e
    }))

function accept(stream: Socket) {
  const key = hex(stream.remotePublicKey)
  open.set(stream, key)
  stream.on('error', () => {}) // it closes either way
  stream.on('close', () => open.delete(stream))
  stream.once('data', (first: Buffer) => {
    // Kept open while it's paired, so dropping its connections tells it to ask again.
    if (String(first) === WATCH) {
      const permission = peers.get(key)?.permission ?? (joining.has(key) ? 'read' : null)
      const grant = JSON.stringify({ permission })
      return permission ? stream.write(grant) : stream.end(grant)
    }
    // A joining computer opens with its request in JSON; a paired one speaks HTTP, as over TCP.
    if (first[0] === 0x7b) return stream.end(JSON.stringify(pair(stream, key, first)))
    if (!peers.has(key)) return stream.destroy()
    const [socket, end] = duplexPair()
    peerOf.set(socket, key)
    const close = () => {
      stream.destroy()
      socket.destroy()
      end.destroy()
    }
    stream.on('close', close)
    socket.on('close', close)
    end.write(first)
    stream.pipe(end).pipe(stream)
    http.emit('connection', socket)
  })
}

function pair(stream: Socket, key: string, request: Buffer) {
  try {
    const { secret, name, permission } = JSON.parse(String(request))
    const code = digest(Buffer.from(String(secret), 'hex'))
    if (!((codes.get(code) ?? 0) > Date.now())) return { error: 'This access code has expired or was already used.' }
    if (!known(permission)) return { error: 'Pick Read, Share or both.' }
    codes.delete(code)
    peers.set(key, { name: String(name).slice(0, 64), permission })
    drop(key, stream)
    save('peers.json', peers)
    // Pairing goes both ways: joining lets this hub view the joining computer too.
    if (!networks.has(key)) {
      networks.set(key, { name: String(name).slice(0, 64), permission: 'read', auto: true })
      save('networks.json', networks)
      sync(key)
    }
    changed()
    return { name: NAME }
  } catch {
    return { error: 'That was not an access code.' }
  }
}

/** A code for one computer to join this hub within 10 minutes: this hub's public key, then a one-time secret, in
 * base32 (40 bytes, 64 characters). */
export async function createCode() {
  await listen()
  const secret = randomBytes(8)
  const expires = Date.now() + CODE_MS
  for (const [code, at] of codes) if (at < Date.now()) codes.delete(code)
  codes.set(digest(secret), expires)
  const bits = [...Buffer.concat([keyPair.publicKey, secret])].map(b => b.toString(2).padStart(8, '0')).join('')
  const text = (bits.match(/.{5}/g) ?? []).map(b => B32[Number.parseInt(b, 2)]).join('')
  return { code: `MF-${text.match(/.{4}/g)?.join('-')}`, expires }
}

/** Joins the hub a code is from, trading the code's secret for a lasting pairing of this hub's key; returns why
 * not, if it can't. */
export async function join(code: string, permission: unknown) {
  const text = code
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/^MF(?=.{64}$)/, '')
  if (!/^[A-Z2-7]{64}$/.test(text) || !known(permission)) return "That isn't an access code."
  const bits = [...text].map(c => B32.indexOf(c).toString(2).padStart(5, '0')).join('')
  const bytes = Buffer.from((bits.match(/.{8}/g) ?? []).map(b => Number.parseInt(b, 2)))
  const [hub, secret] = [bytes.subarray(0, 32), bytes.subarray(32)]
  if (hub.equals(keyPair.publicKey)) return 'That code is from this computer; enter it on another one.'
  const key = hex(hub)
  joining.add(key)
  try {
    await listen()
    return await ask(hub, key, secret, permission)
  } finally {
    joining.delete(key)
  }
}

async function ask(hub: Buffer, key: string, secret: Buffer, permission: Permission) {
  const stream = dial(hub)
  const reply = await new Promise<{ name?: unknown; error?: unknown }>(resolve => {
    stream.on('error', (e: Error) => {
      console.error(`p2p: ${e.message}`)
      resolve({ error: UNREACHABLE })
    })
    stream.on('close', () => resolve({ error: UNREACHABLE }))
    stream.once('data', (d: Buffer) => {
      try {
        resolve(JSON.parse(String(d)))
      } catch {
        resolve({ error: "That hub's answer wasn't understood." })
      }
    })
    stream.write(JSON.stringify({ secret: hex(secret), name: NAME, permission }))
  })
  stream.destroy()
  if (reply.error) return String(reply.error)
  const name = String(reply.name).slice(0, 64)
  networks.set(key, { name, permission })
  // Pairing goes both ways: that hub may view this computer too.
  if (!peers.has(key)) peers.set(key, { name, permission: 'read' })
  save('networks.json', networks)
  save('peers.json', peers)
  sync(key)
  changed()
}

/** Starts or stops sharing this computer with a joined hub, as its permission says. */
function sync(key: string) {
  const network = networks.get(key)
  const agent = sharing.get(key)
  if (can(network?.permission, 'share') && !agent) {
    const started = tunnel(key).then(port => {
      const env = {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        MACHINEFISH_HUB: `ws://127.0.0.1:${port}/agent`,
        MACHINEFISH_DATA: path.join(data, 'shared', key.slice(0, 16)),
        // What this hub or app was started with is theirs alone.
        MACHINEFISH_TOKEN: undefined,
        MACHINEFISH_UI_DIR: undefined,
        MACHINEFISH_AGENT: undefined,
      }
      const child = fork(AGENT, { env })
      child.on('error', e => console.error("p2p: couldn't run the agent:", e.message))
      // It reconnects by itself; should it exit, it starts again.
      child.on('exit', () => {
        if (sharing.get(key) !== started) return
        sharing.delete(key)
        setTimeout(() => sync(key), 5000)
      })
      return child
    })
    sharing.set(key, started)
  } else if (!can(network?.permission, 'share') && agent) {
    sharing.delete(key)
    agent.then(child => child.kill())
  }
  if (network) return watch(key)
  watches.get(key)?.destroy()
  tunnels.get(key)?.tcp.close()
  tunnels.delete(key)
  errors.delete(key)
}

/** Keeps a connection to a joined hub open to hear what this computer may do there, while it's joined. The hub closes
 * it when that changes, so having heard, it asks again soon; unanswered, less and less often. */
function watch(key: string, wait = 1000) {
  if (watches.has(key) || !networks.has(key)) return
  const stream = dial(Buffer.from(key, 'hex'))
  let heard = false
  watches.set(key, stream)
  stream.on('error', () => {}) // it closes either way
  stream.once('data', (d: Buffer) => {
    heard = granted(key, d)
  })
  stream.on('end', () => stream.destroy())
  stream.on('close', () => {
    watches.delete(key)
    setTimeout(() => watch(key, heard ? 1000 : Math.min(wait * 2, 300_000)), heard ? 1000 : wait)
  })
  stream.write(WATCH)
}

/** Takes what a joined hub now lets this computer do there, as far as this computer chose it; nothing left, it leaves.
 * Whether the hub's answer was one. */
function granted(key: string, data: Buffer) {
  let permission: unknown
  try {
    permission = JSON.parse(String(data)).permission
  } catch {
    return false
  }
  const network = networks.get(key)
  if (!network || !(permission === null || known(permission))) return false
  if (permission && network.auto) {
    delete network.auto
    save('networks.json', networks)
  }
  const chose = network.chose ?? network.permission
  const now = permission && meet(chose, permission)
  if (now === network.permission) return true
  if (now) Object.assign(network, { permission: now, chose })
  else networks.delete(key)
  save('networks.json', networks)
  sync(key)
  // Revoked, the pairing ends both ways; `auto`: that hub joined here but never answered as paired (an older version
  // that pairs one way), so its access here stays.
  if (permission === null && !network.auto) unpair(key)
  changed(
    now
      ? `Your access to ${network.name} is now ${PERMISSIONS[now]}.`
      : network.auto
        ? undefined
        : `${network.name} revoked your access.`,
  )
  return true
}

/** A loopback port that carries each connection to a joined hub over the DHT, so the agent and views connect to it
 * as to a hub on this computer. */
function tunnel(key: string) {
  const made = tunnels.get(key)
  if (made) return made.port
  const tcp = createServer(socket => {
    const stream = dial(Buffer.from(key, 'hex'))
    stream.on('open', () => report(key))
    stream.on('error', (e: Error) => {
      console.error(`p2p: ${e.message}`)
      report(key, UNREACHABLE)
    })
    const close = () => {
      socket.destroy()
      stream.destroy()
    }
    socket.on('error', close).on('close', close)
    stream.on('close', close)
    socket.pipe(stream).pipe(socket)
  })
  const port = new Promise<number>(resolve =>
    tcp.listen(0, '127.0.0.1', () => resolve((tcp.address() as AddressInfo).port)),
  )
  tunnels.set(key, { tcp, port })
  return port
}
/** Relays this computer's read-only view of a joined hub; the hub decides what the view may do. */
export async function view(ws: WebSocket, key: string) {
  if (!can(networks.get(key)?.permission, 'read'))
    return ws.close(4003, "This computer isn't allowed to view that network.")
  const port = await tunnel(key)
  if (ws.readyState !== WebSocket.OPEN) return
  const hub = new WebSocket(`ws://127.0.0.1:${port}/client`)
  hub.on('message', (data, binary) => ws.send(data, { binary }))
  ws.on('message', (data, binary) => hub.readyState === WebSocket.OPEN && hub.send(data, { binary }))
  hub.on('error', () => {}) // it closes either way
  hub.on('close', () => ws.close())
  ws.on('close', () => hub.close())
}
function report(key: string, error?: string) {
  if (errors.get(key) === error) return
  if (error) errors.set(key, error)
  else errors.delete(key)
  changed()
}

export const lists = () => ({
  peers: [...peers].map(([key, p]) => ({ key, ...p })),
  networks: [...networks].map(([key, { name, permission }]) => ({ key, name, permission, error: errors.get(key) })),
})

/** Changes what a paired computer may do, or (no permission) revokes it. */
export function setPeer(key: string, permission?: Permission) {
  const peer = peers.get(key)
  if (!peer || (permission && !known(permission))) return
  if (permission) {
    peer.permission = permission
    // Permissions are checked as a connection opens, so its connections start over.
    drop(key)
    save('peers.json', peers)
  } else unpair(key)
  changed()
}

export function leave(key: string) {
  if (!networks.has(key)) return
  unpair(key)
  changed()
}

/** Ends a pairing both ways: neither computer can view or use the other any more. */
function unpair(key: string) {
  if (peers.delete(key)) {
    drop(key)
    save('peers.json', peers)
  }
  if (networks.delete(key)) {
    save('networks.json', networks)
    sync(key)
  }
}

/** Whether a paired computer's agent may use a machine name: the one it took first, which no one else has; `known`:
 * the name is already in use here. */
export function claim(key: string, id: string, known: boolean) {
  const owner = names.get(id)
  if (owner || known) return owner === key
  names.set(id, key)
  save('names.json', names)
  return true
}
/** Whether a paired computer's agent took this machine name. */
export const named = (id: string) => names.has(id)

/** The paired computer a request came from over the DHT; undefined for any other request. */
export const peerKey = (req: IncomingMessage) => peerOf.get(req.socket)
/** Whether a request came over the DHT from a paired computer that may do this. */
export const may = (req: IncomingMessage, want: 'read' | 'share') =>
  can(peers.get(peerKey(req) ?? '')?.permission, want)
