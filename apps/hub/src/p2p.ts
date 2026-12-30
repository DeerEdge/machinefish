/// <reference path="./hyperdht.d.ts" />
import { type ChildProcess, fork } from 'node:child_process'
import { createHash, randomBytes, randomUUID, scrypt } from 'node:crypto'
import { createSocket, type Socket as Udp } from 'node:dgram'
import { on, once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { chmod, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, Server } from 'node:http'
import { createRequire as requireFrom } from 'node:module'
import { type AddressInfo, createServer, type Server as TcpServer } from 'node:net'
import { hostname } from 'node:os'
import path from 'node:path'
import { duplexPair } from 'node:stream'
import { promisify } from 'node:util'
import {
  type CarryOn,
  type ClientMessage,
  type ClientRequest,
  images,
  type MachineInfo,
  type Pairing,
  PERMISSIONS,
  type Peer,
  type Permission,
  type SharedMessage,
  summary,
  type Task,
  type TaskEvent,
} from '@machinefish/protocol'
import DHT, { type Socket } from 'hyperdht'
import { type RawData, WebSocket } from 'ws'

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
// How long the other computer's user has to allow a pairing.
const ASK_MS = 2 * 60_000
// Computers with Add machine open find each other on the local network by multicast (TTL 1, so it stays there).
const NEARBY_PORT = 47474
const GROUP = '239.255.74.74'

type Entry = Omit<Peer, 'key' | 'error'>
const hex = (b: Buffer) => b.toString('hex')
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const base32 = (b: Buffer) =>
  (
    [...b]
      .map(n => n.toString(2).padStart(8, '0'))
      .join('')
      .match(/.{5}/g) ?? []
  )
    .map(c => B32[Number.parseInt(c, 2)])
    .join('')
const unbase32 = (text: string) =>
  Buffer.from(
    (
      [...text]
        .map(c => B32.indexOf(c).toString(2).padStart(5, '0'))
        .join('')
        .match(/.{8}/g) ?? []
    ).map(b => Number.parseInt(b, 2)),
  )
// A short code's DHT topic, where its hub announces itself. The topic is public, so a slow hash keeps the code from
// being worked out of it within its 10 minutes.
const topicOf = (code: string) => promisify(scrypt)(code, 'machinefish access code', 32) as Promise<Buffer>
// The four digits both computers show while pairing, for the user to compare. Each side's random nonce goes in, the
// joining computer's committed to before it sees the hub's, so a computer in the middle, which sees other keys on each
// side, can't steer both screens to the same number.
const checkOf = (keys: Buffer[], joiner: Buffer, hub: Buffer) =>
  String(
    createHash('sha256')
      .update(Buffer.concat([...keys.toSorted(Buffer.compare), joiner, hub]))
      .digest()
      .readUInt32BE() % 10_000,
  ).padStart(4, '0')
/** A message as JSON: an object, or {} for anything else. */
function parse(d: Buffer): Record<string, unknown> {
  try {
    const value = JSON.parse(String(d))
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}
/** The next message on a stream; undefined once it closes, or after `ms`. */
const next = (stream: Socket, ms = 30_000) =>
  new Promise<Record<string, unknown> | undefined>(resolve => {
    const timer = setTimeout(done, ms)
    function done(d?: Buffer) {
      clearTimeout(timer)
      stream.off('close', done)
      stream.off('data', done)
      resolve(d && parse(d))
    }
    stream.once('close', done)
    stream.once('data', done)
  })
// Sharing includes reading: a computer that runs a hub's chats sees them. `share` alone is from before, the same as both;
// `trust` includes both.
const can = (p: Permission | undefined, want: 'read' | 'share') => !!p && (want === 'read' || p !== 'read')
const known = (p: unknown): p is Permission => typeof p === 'string' && Object.hasOwn(PERMISSIONS, p)
// What both allow: a joined hub can take away what this computer chose to do there, never add to it. Trust only once
// both chose it.
const meet = (chose: Permission, may: Permission): Permission =>
  chose === 'read' || may === 'read' ? 'read' : chose === 'trust' && may !== 'trust' ? 'both' : chose
// A joined computer's request to hear what it may do here, now and whenever that changes.
const WATCH = '{"watch":true}'

let data = ''
let http: Server
let changed: (notice?: string) => void
let keyPair: ReturnType<typeof DHT.keyPair>
// A key of its own for the connections this computer relays, so they never meet the ones it answers, and whether it
// relays: a relayed connection takes one connection here from each end, of at most so many from a computer and in
// all, which the other end has this long to join (hyperdht gives up after 15 seconds).
let relayPair: typeof keyPair
let relaying = false
const RELAY_EACH = 16
const RELAY_ALL = 64
const RELAY_MS = 30_000
let dht: DHT | undefined
// Started only once there's someone to reach: the DHT sees this computer's address.
const node = () => (dht ??= new DHT({ keyPair }))
// Behind some routers each new connection has to punch through again, which the DHT allows only every 20 seconds, so
// a view's connections would fail; reusing the route a hub's lasting connection (its watch) opened avoids that.
// Between some networks no direct connection can be made (two routers that both pick ports at random, or a Wi-Fi that
// keeps its computers apart). Once that happened with a computer, a connection to it also goes through one of the
// joined hubs that relay, until a direct one works: that hub passes on, if it relays for both, the encrypted packets,
// which it has no keys to read.
function dial(key: Buffer) {
  const id = hex(key)
  const through = blocked.has(id) ? [...relays].flatMap(([k, relay]) => (k === id ? [] : [relay])) : []
  const stream = node().connect(key, { reusableSocket: true, relayThrough: through.length ? through : null })
  stream.once('error', (e: Error & { code?: string }) => {
    if (blocked.has(id) || !/HOLEPUNCH|^REMOTE/.test(e.code ?? '')) return
    blocked.add(id)
    // Only for a while: either computer may be on another network by then.
    setTimeout(() => blocked.delete(id), BLOCKED_MS)
  })
  return stream
}
let listening: Promise<void> | undefined

// This hub's side: the computers it paired, its unused codes (their secret's hash → their DHT topic), each paired
// computer's open connections, dropped when its permission changes, and the machine names paired computers' agents
// took, kept past a revoke so no other computer can take one.
const peers = new Map<string, Entry>()
const codes = new Map<string, Buffer>()
// Computers in the middle of asking to pair, at most one at a time each, and a few in all, so none can flood the user.
const requesting = new Set<string>()
// Pairings waiting for the user here to allow them, and pairings this computer asked for, waiting for the user here to
// confirm both show the same number, by id.
const asking = new Map<string, { name: string; check: string; decide: (allow?: boolean) => void }>()
const confirms = new Map<string, (match: boolean) => void>()
// The other computers showing themselves on the local network, while this one shows itself.
const nearby = new Map<string, { name: string; seen: number }>()
let udp: { socket: Udp; timer: NodeJS.Timeout } | undefined
const open = new Map<Socket, string>()
// The connections of the computers this one relays for.
const relayed = new Map<Socket, string>()
const peerOf = new WeakMap<object, string>()
const names = new Map<string, string>()
const drop = (key: string, keep?: Socket) => {
  for (const [stream, k] of [...open, ...relayed]) if (k === key && stream !== keep) stream.destroy()
}
// Relaying costs this computer its bandwidth, so it's for the computers it shares with, not those that only read.
const relayable = (key: string) => can(peers.get(key)?.permission, 'share')
// The joining side: the hubs this computer joined (with what it chose to do there, once a hub allowed less), why one
// can't be reached, a loopback port per hub that carries each connection to it, the agent sharing this computer with
// it, and the connection that hears what it may do there.
const networks = new Map<string, Entry & { chose?: Permission; auto?: true }>()
const errors = new Map<string, string>()
const tunnels = new Map<string, { tcp: TcpServer; port: Promise<number> }>()
const sharing = new Map<string, Promise<ChildProcess>>()
const watches = new Map<string, Socket>()
// The joined hubs that relay for this computer (each one's relay key), and the computers no direct connection could
// be made to in the last while.
const relays = new Map<string, Buffer>()
const blocked = new Set<string>()
const BLOCKED_MS = 10 * 60_000
// Hubs this computer is joining, which may view it as soon as they've paired, before it hears they have.
const joining = new Set<string>()
// The chats each joined hub runs here, as the agent sharing this computer with it tells them, and whether it has lost
// that hub: this computer's views of it are then answered here (`views`), with each chat's events since (the latest so
// many and so large, after its first `from`), which go when that hub is back, as it has them then.
type Chat = { task: Task; events: TaskEvent[]; from: number; bytes: number }
type Kept = { machine?: MachineInfo; away?: boolean; chats: Map<string, Chat>; views: Set<WebSocket> }
const kept = new Map<string, Kept>()
const MAX_EVENTS = 2000
const MAX_BYTES = 2e6
const size = (event: TaskEvent) => JSON.stringify(event).length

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
  relayPair = DHT.keyPair(createHash('sha256').update(seed).update('relay').digest())
  await load('peers.json', peers)
  await load('names.json', names)
  await load('networks.json', networks)
  if (peers.size) listen().catch(e => console.error("p2p: couldn't listen:", e.message))
  for (const key of networks.keys()) sync(key)
}

// The relay first, so a computer that asks what it may do here hears at once whether this one relays; without it,
// this hub works as before.
const listen = () =>
  (listening ??= startRelay()
    .catch(e => console.error("p2p: can't relay:", e.message))
    .then(() => node().createServer({ reusableSocket: true }, accept).listen(keyPair))
    .catch(e => {
      listening = undefined
      throw e
    }))

/** Relays connections between the computers this one shares with, for those that can't reach each other directly. It
 * gives them nothing but each other's packets, which it can't read. */
async function startRelay() {
  if (relaying) return
  // The relay hyperdht itself connects through, so both ends of one speak the same version. (Under another name, as
  // the desktop app's bundle declares `createRequire` itself.)
  const { Server } = requireFrom(import.meta.resolve('hyperdht'))('blind-relay') as typeof import('blind-relay')
  const server = new Server({ createStream: opts => node().createRawStream({ ...opts, framed: true }) })
  let last: { token: Buffer; key: string; stream: Socket } | undefined
  await node()
    .createServer({ firewall: key => !relayable(hex(key)) }, stream => {
      const key = hex(stream.remotePublicKey)
      stream.on('error', () => {}) // it closes either way
      // The firewall asked during the handshake; the computer may have been revoked since.
      if (!relayable(key) || relayed.size >= RELAY_ALL) return stream.destroy()
      if ([...relayed.values()].filter(k => k === key).length >= RELAY_EACH) return stream.destroy()
      relayed.set(stream, key)
      const timer = setTimeout(() => stream.destroy(), RELAY_MS)
      stream.on('close', () => {
        clearTimeout(timer)
        relayed.delete(stream)
      })
      const session = server.accept(stream, { id: stream.remotePublicKey })
      session.on('error', () => {})
      // One relayed connection each. The relay notes down every one a connection asks for, as many as fit in a
      // message, so it only hears the first: a second ends the connection instead. Its handler is the only place to
      // do that; were it ever gone, no relaying rather than no limit.
      const pair = session._pair
      const ask = pair?.onmessage
      if (!ask) return stream.destroy()
      pair.onmessage = (...message) => {
        pair.onmessage = () => stream.destroy()
        return ask(...message)
      }
      session.on('pair', (_initiator: boolean, token: Buffer) => {
        clearTimeout(timer)
        // Both ends hear they're joined, one right after the other: to another computer, never back to the same one.
        if (last?.token.equals(token) && last.key === key) {
          last.stream.destroy()
          stream.destroy()
        }
        last = { token, key, stream }
      })
    })
    .listen(relayPair)
  relaying = true
}

function accept(stream: Socket) {
  const key = hex(stream.remotePublicKey)
  open.set(stream, key)
  stream.on('error', () => {}) // it closes either way
  stream.on('close', () => open.delete(stream))
  stream.once('data', (first: Buffer) => {
    // Kept open while it's paired, so dropping its connections tells it to ask again.
    if (String(first) === WATCH) {
      const permission = peers.get(key)?.permission ?? (joining.has(key) ? 'read' : null)
      const relay = relaying && relayable(key) ? hex(relayPair.publicKey) : undefined
      const grant = JSON.stringify({ permission, relay })
      return permission ? stream.write(grant) : stream.end(grant)
    }
    // A joining computer opens with its request in JSON; a paired one speaks HTTP, as over TCP.
    if (first[0] === 0x7b) {
      if (requesting.has(key) || requesting.size >= 4)
        return stream.end(JSON.stringify({ error: 'Too many computers are asking to pair; try again shortly.' }))
      requesting.add(key)
      return request(stream, key, first)
        .then(
          reply => (reply ? stream.end(JSON.stringify(reply)) : stream.end()),
          e => {
            console.error(`p2p: ${e.message}`)
            stream.destroy()
          },
        )
        .finally(() => requesting.delete(key))
    }
    if (!peers.has(key)) {
      console.error("p2p: refused a connection from a computer that isn't paired here (any more)")
      return stream.destroy()
    }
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

/** A computer asking to pair, with a short access code or (with none) having found this one nearby: once both show
 * the same check number, the user here allows it or not. */
async function request(stream: Socket, key: string, first: Buffer) {
  const msg = parse(first)
  const { secret, commit, permission } = msg
  const name = String(msg.name).slice(0, 64)
  const code = typeof secret === 'string' ? digest(Buffer.from(secret, 'hex')) : undefined
  const valid = () => codes.has(code ?? '')
  if (typeof commit !== 'string') return { error: 'Update machinefish on this computer to pair.' }
  if (code && !valid()) return { error: 'This access code has expired or was already used.' }
  // Without a code, only while this computer shows itself nearby.
  if (!code && !udp) return { error: 'That computer is no longer nearby.' }
  if (!known(permission) || (!code && permission !== 'read')) return { error: 'Pick Read, Share or both.' }
  const nonce = randomBytes(16)
  stream.write(JSON.stringify({ nonce: hex(nonce), name: NAME }))
  const revealed = Buffer.from(String((await next(stream))?.nonce), 'hex')
  if (digest(revealed) !== commit) return { error: "That computer's answer wasn't understood." }
  const id = randomUUID()
  // Paired once the user here allows it and the user there confirms the numbers match (its next message), in either
  // order; it cancels by closing the connection.
  const allowed = await new Promise<boolean | undefined>(resolve => {
    let [here, there] = [false, false]
    const timer = setTimeout(decide, ASK_MS)
    function decide(allow?: boolean) {
      clearTimeout(timer)
      stream.off('close', decide)
      stream.off('data', confirmed)
      if (asking.delete(id)) changed()
      resolve(allow)
    }
    function confirmed() {
      there = true
      if (here) decide(true)
    }
    stream.once('close', decide)
    stream.on('data', confirmed)
    const check = checkOf([keyPair.publicKey, stream.remotePublicKey], revealed, nonce)
    asking.set(id, {
      name,
      check,
      decide: allow => {
        if (!allow || there) return decide(allow)
        here = true
        if (asking.delete(id)) changed()
      },
    })
    changed()
  })
  if (allowed === undefined) return { error: `${NAME} didn't answer.` }
  if (!allowed) return { error: `${NAME} declined.` }
  if (code && !valid()) return { error: 'This access code has expired or was already used.' }
  if (code) withdraw(code)
  const [before, added] = [peers.get(key), !networks.has(key)]
  // A joining computer may ask for trust, but only the user here gives it, by changing its permission later.
  peers.set(key, { name, permission: meet(permission, 'both') })
  drop(key, stream)
  save('peers.json', peers)
  // Pairing goes both ways: joining lets this hub view the joining computer too.
  if (added) {
    networks.set(key, { name, permission: 'read', auto: true })
    save('networks.json', networks)
    sync(key)
  }
  changed()
  stream.write(JSON.stringify({ name: NAME }))
  if ((await next(stream))?.paired) return
  // The joining computer never heard it paired (it's gone), so nothing of this is left behind.
  if (before) peers.set(key, before)
  else peers.delete(key)
  drop(key)
  save('peers.json', peers)
  if (added) {
    networks.delete(key)
    save('networks.json', networks)
    sync(key)
  }
  changed()
}

/** Ends an access code, and its announce on the DHT. */
function withdraw(code: string) {
  const topic = codes.get(code)
  codes.delete(code)
  if (topic)
    node()
      .unannounce(topic, keyPair)
      .catch(() => {})
}

/** Allows a computer's pairing here, or not; or confirms (or cancels) a pairing this computer asked for. */
export const answer = (id: string, allow: boolean) => (asking.get(id)?.decide ?? confirms.get(id))?.(allow)

/** A short code for one computer to pair with this hub within 10 minutes, once the user here allows it: a one-time
 * secret (40 bits, 8 characters of base32) that also finds this hub, which announces itself on the DHT under it. */
export async function createCode() {
  await listen()
  const secret = randomBytes(5)
  const text = base32(secret)
  const expires = Date.now() + CODE_MS
  const topic = await topicOf(text)
  codes.set(digest(secret), topic)
  setTimeout(() => withdraw(digest(secret)), CODE_MS)
  node()
    .announce(topic, keyPair)
    .finished()
    .catch(e => changed(`Couldn't publish the access code: ${e.message}`))
  return { code: `MF-${text.slice(0, 4)}-${text.slice(4)}`, expires }
}

type Waiting = (hub: Pairing) => void

/** Joins the hub a short code is from (or a long one, from an older version, which names it), trading the code for a
 * lasting pairing of this hub's key; `waiting`: the hub is asking its user. Returns why not, if it can't. */
export async function join(code: string, permission: unknown, waiting: Waiting) {
  const text = code
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/^MF(?=.{8}$|.{64}$)/, '')
  if (!/^([A-Z2-7]{8}|[A-Z2-7]{64})$/.test(text) || !known(permission)) return "That isn't an access code."
  const bytes = unbase32(text)
  const short = text.length === 8
  const hub = short ? await find(await topicOf(text)) : bytes.subarray(0, 32)
  if (!hub) return 'No computer has that code; check it, or make a new one.'
  if (hub.equals(keyPair.publicKey)) return 'That code is from this computer; enter it on another one.'
  return pairWith(hub, permission, waiting, short ? bytes : bytes.subarray(32), !short)
}

/** The hub announced under a short code's topic. */
async function find(topic: Buffer) {
  // A code just made takes a few seconds to announce.
  for (const end = Date.now() + 10_000; Date.now() < end; )
    for await (const reply of node().lookup(topic)) if (reply.peers[0]) return reply.peers[0].publicKey
}

/** Pairs with a computer that's nearby, both ways read-only, once its user allows it; returns why not, if it can't. */
export async function pairNearby(key: string, waiting: Waiting) {
  if (!nearby.has(key)) return 'That computer is no longer nearby.'
  return pairWith(Buffer.from(key, 'hex'), 'read', waiting)
}

async function pairWith(hub: Buffer, permission: Permission, waiting: Waiting, secret?: Buffer, long?: boolean) {
  const key = hex(hub)
  joining.add(key)
  try {
    await listen()
    return await ask(hub, key, permission, waiting, secret, long)
  } finally {
    joining.delete(key)
  }
}

/** `long`: from a long code, which names the hub, so an older one may answer at once, without the check. */
async function ask(
  hub: Buffer,
  key: string,
  permission: Permission,
  waiting: Waiting,
  secret?: Buffer,
  long?: boolean,
) {
  const stream = dial(hub)
  stream.on('error', (e: Error) => console.error(`p2p: ${e.message}`))
  const nonce = randomBytes(16)
  stream.write(JSON.stringify({ secret: secret && hex(secret), commit: digest(nonce), name: NAME, permission }))
  let reply = await next(stream)
  if (reply && !reply.nonce && !reply.error && !long) reply = { error: "That computer didn't show a check number." }
  // A hub sends its nonce, then asks its user.
  else if (reply?.nonce) {
    const id = randomUUID()
    const [name, check] = [
      String(reply.name).slice(0, 64),
      checkOf([keyPair.publicKey, hub], nonce, Buffer.from(String(reply.nonce), 'hex')),
    ]
    stream.write(JSON.stringify({ nonce: hex(nonce) }))
    // Paired only once the user here confirms the numbers match too: whoever answered may not be the computer the
    // user meant (anyone can pose as one nearby, or announce under a code's public topic), and would show another.
    // The hub decides within ASK_MS, so its answer comes first.
    reply = await new Promise(resolve => {
      let matched = false
      function done(reply?: Record<string, unknown>) {
        confirms.delete(id)
        resolve(reply)
      }
      next(stream, ASK_MS + 15_000).then(reply =>
        done(matched || !reply?.name ? reply : { error: 'That computer answered before you confirmed.' }),
      )
      confirms.set(id, match => {
        if (!match) return done({ error: 'Pairing cancelled.' })
        matched = true
        stream.write('{"match":true}')
      })
      waiting({ id, name, check })
    })
  }
  if (!reply?.name || reply.error) {
    stream.destroy()
    return reply ? String(reply.error ?? "That hub's answer wasn't understood.") : UNREACHABLE
  }
  // Unheard, the hub undoes its side.
  stream.end('{"paired":true}')
  const name = String(reply.name).slice(0, 64)
  // Trust waits until that hub says its user gave it too.
  networks.set(key, { name, permission: meet(permission, 'both'), chose: permission })
  // Pairing goes both ways: that hub may view this computer too.
  if (!peers.has(key)) peers.set(key, { name, permission: 'read' })
  save('networks.json', networks)
  save('peers.json', peers)
  sync(key)
  changed()
}

/** The id of this computer's machine, as its agent keeps it (made here if that hasn't run yet). */
function machineUid() {
  const file = path.join(data, 'machine-id')
  try {
    writeFileSync(file, randomUUID(), { flag: 'wx' })
  } catch {} // kept from before
  return readFileSync(file, 'utf8')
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
        // Its chats are that hub's, so they stay sandboxed whatever it asks for.
        MACHINEFISH_SHARED: '1',
        // The same machine as this hub's own agent, which keeps its id in this hub's data.
        MACHINEFISH_UID: machineUid(),
        // What this hub or app was started with is theirs alone.
        MACHINEFISH_TOKEN: undefined,
        MACHINEFISH_UI_DIR: undefined,
        MACHINEFISH_AGENT: undefined,
      }
      const child = fork(AGENT, { env })
      const hub: Kept = { chats: new Map(), views: new Set() }
      kept.set(key, hub)
      child.on('message', (msg: SharedMessage) => follow(hub, msg))
      child.on('error', e => console.error("p2p: couldn't run the agent:", e.message))
      // It reconnects by itself; should it exit, it starts again.
      child.on('exit', () => {
        // Its chats went with it.
        hub.chats.clear()
        for (const ws of hub.views) ws.close()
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
  relays.delete(key)
  blocked.delete(key)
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
  const { permission, relay } = parse(data)
  const network = networks.get(key)
  if (!network || !(permission === null || known(permission))) return false
  if (typeof relay === 'string' && /^[0-9a-f]{64}$/.test(relay)) relays.set(key, Buffer.from(relay, 'hex'))
  else relays.delete(key)
  if (permission && network.auto) {
    delete network.auto
    save('networks.json', networks)
  }
  const chose = network.chose ?? network.permission
  // Trust is that hub's to give, so it lifts a pairing this computer chose to share in, without pairing again.
  const now = permission === 'trust' && chose !== 'read' ? 'trust' : permission && meet(chose, permission)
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
    let opened = false
    stream.on('open', () => {
      opened = true
      report(key)
    })
    // Only a connection that never opened says the hub can't be reached; one that drops later just reconnects.
    stream.on('error', (e: Error) => {
      console.error(`p2p: ${e.message}`)
      if (!opened) report(key, UNREACHABLE)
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
/** Takes what a shared agent tells of the chats it runs, for this computer's views of their hub while that's away. */
function follow(hub: Kept, msg: SharedMessage) {
  const tell = (m: ClientMessage) => {
    for (const ws of hub.views) ws.send(JSON.stringify(m))
  }
  if (msg.t === 'hub') {
    hub.machine = msg.machine ?? hub.machine
    hub.away = !msg.machine
    if (hub.away) return
    // Back, that hub answers for itself: the views connect again, to it.
    for (const ws of hub.views) ws.close()
    for (const chat of hub.chats.values()) Object.assign(chat, { events: [], from: 0, bytes: 0 })
  } else if (msg.t === 'task') {
    const chat = hub.chats.get(msg.task.id)
    if (chat) chat.task = msg.task
    else hub.chats.set(msg.task.id, { task: msg.task, events: [], from: 0, bytes: 0 })
    tell(msg)
  } else if (msg.t === 'task.closed') {
    hub.chats.delete(msg.id)
    tell({ t: 'tasks.removed', ids: [msg.id] })
  } else {
    const chat = hub.chats.get(msg.id)
    if (!chat) return
    // The reply so far isn't kept: the complete message follows.
    if (msg.event.type === 'partial') return tell(msg)
    const event = { at: Date.now(), ...msg.event }
    chat.events.push(event)
    chat.bytes += size(event)
    tell({ t: 'task.event', id: msg.id, event, n: chat.from + chat.events.length - 1 })
    while (chat.events.length > MAX_EVENTS || chat.bytes > MAX_BYTES) {
      chat.bytes -= size(chat.events[0])
      chat.events.shift()
      chat.from++
    }
  }
}

/** Answers this computer's view of a joined hub that's away with the chats that hub runs here, which its user sees go
 * on, and may carry on where that hub would let their view: each computer sharing with the other, and the chat one
 * this computer started, or that hub trusting this computer. Their agent runs what they send and tells that hub once
 * it's back. Whether it does. */
function standIn(ws: WebSocket, key: string, may: MaySend) {
  const hub = kept.get(key)
  if (!hub?.away || !hub.machine || !hub.chats.size || ws.readyState !== WebSocket.OPEN) return false
  const send = (msg: ClientMessage) => ws.send(JSON.stringify(msg))
  hub.views.add(ws)
  ws.on('close', () => hub.views.delete(ws))
  // This computer's machine as that hub shows it to its view.
  const machine = { ...hub.machine, online: true, peer: 'shared', cpu: [], mem: [], netRx: [], netTx: [] }
  const tasks = [...hub.chats.values()].map(c =>
    summary({ ...c.task, events: c.events, count: c.from + c.events.length }),
  )
  send({ t: 'snapshot', machines: [machine], tasks, requests: [], settings: {} })
  ws.on('message', (data, binary) => {
    if (!may(data, binary)) return
    const msg = parse(data as Buffer)
    const chat = hub.chats.get(String(msg.id))
    if (!chat) return
    const { id, peer } = chat.task
    if (msg.t === 'task.events')
      return send({ t: 'task.events', id, from: chat.from, events: chat.events, more: false })
    if (!mutual(key) || !(peer || networks.get(key)?.permission === 'trust')) return
    const carry = (m: CarryOn) => sharing.get(key)?.then(child => child.send(m))
    const { t, prompt } = msg
    if (t === 'task.stop') carry({ t, id })
    else if (t === 'task.unqueue') carry({ t, id, item: String(msg.item) })
    // A message to queue goes the same way: its agent sends it now or behind what runs and waits.
    else if (
      typeof prompt === 'string' &&
      prompt.trim() &&
      ['task.send', 'task.queue', 'task.steer'].includes(String(t))
    )
      carry({ t: 'task.send', id, prompt, images: images(msg.images) })
  })
  return true
}

type MaySend = (data: RawData, binary: boolean) => boolean
/** Relays this computer's view of a joined hub; that hub decides what the view may do, of what `may` lets it send. */
export async function view(ws: WebSocket, key: string, may: MaySend) {
  if (!can(networks.get(key)?.permission, 'read'))
    return ws.close(4003, "This computer isn't allowed to view that network.")
  if (standIn(ws, key, may)) return
  const port = await tunnel(key)
  if (ws.readyState !== WebSocket.OPEN) return
  const hub = new WebSocket(`ws://127.0.0.1:${port}/client`)
  hub.on('message', (data, binary) => ws.send(data, { binary }))
  ws.on(
    'message',
    (data, binary) => hub.readyState === WebSocket.OPEN && may(data, binary) && hub.send(data, { binary }),
  )
  const name = networks.get(key)?.name
  hub.on('error', e => console.error(`p2p: view of ${name}: ${e.message}`)) // it closes either way
  hub.on('close', (code, reason) => {
    if (ws.readyState === WebSocket.OPEN) console.error(`p2p: view of ${name} closed: ${code} ${reason}`.trim())
    if (!standIn(ws, key, may)) ws.close()
  })
  ws.on('close', () => hub.close())
}
/** Joined hub `key`'s orchestrators, once it has sent `message` to one, if any, and what became of that; rejects if it
 * can't. */
export async function visit(key: string, message?: Extract<ClientRequest, { t: 'orchestrators' }>['message']) {
  const hub = new WebSocket(`ws://127.0.0.1:${await tunnel(key)}/client`, { handshakeTimeout: 10_000 })
  hub.on('error', () => {}) // one after the last wait below mustn't stop this hub
  try {
    const signal = AbortSignal.timeout(15_000)
    await once(hub, 'open', { signal })
    hub.send(JSON.stringify({ t: 'orchestrators', message } satisfies ClientRequest))
    for await (const [data] of on(hub, 'message', { signal })) {
      const answer = parse(data) as Partial<ClientMessage>
      if (answer.t !== 'orchestrators') continue
      if (answer.error) throw new Error(answer.error)
      return { list: answer.list ?? [], outcome: answer.outcome }
    }
    return { list: [] }
  } finally {
    hub.close()
  }
}
/** A connection that joined hub `key` carries others over, to its machines' servers: only for a computer it fully
 * trusts. */
export async function dialPorts(key: string) {
  const { name, permission } = networks.get(key) ?? { name: 'That computer' }
  if (permission !== 'trust')
    throw new Error(`${name} has to give this computer full trust before its servers can be opened here.`)
  const ws = new WebSocket(`ws://127.0.0.1:${await tunnel(key)}/ports`, { handshakeTimeout: 10_000 })
  ws.on('error', () => {}) // one after it opened closes it, which is enough
  await once(ws, 'open').catch(() => {
    throw new Error(`Couldn't open it: ${name} can't be reached, or its machinefish needs an update.`)
  })
  return ws
}
/** The joined hubs whose computer and this one fully trust each other. */
export const allies = () =>
  [...networks].flatMap(([key, n]) => (n.permission === 'trust' && trusted(key) ? [{ key, name: n.name }] : []))
function report(key: string, error?: string) {
  if (errors.get(key) === error) return
  if (error) errors.set(key, error)
  else errors.delete(key)
  changed()
}

export const lists = () => ({
  peers: [...peers].map(([key, p]) => ({ key, ...p })),
  networks: [...networks].map(([key, { name, permission }]) => ({ key, name, permission, error: errors.get(key) })),
  nearby: [...nearby].map(([key, { name }]) => ({ key, name })),
  pairing: [...asking].map(([id, { name, check }]) => ({ id, name, check })),
  self: keyPair?.publicKey.toString('hex'),
})

/** Shows this computer to the others on the local network that show themselves, and lists them, while `on`: while
 * someone has Add machine open, so the rest of the time no one sees it or can ask it to pair without a code. */
export function showNearby(on: boolean) {
  if (on === !!udp) return
  if (udp) {
    clearInterval(udp.timer)
    udp.socket.close()
    udp = undefined
    nearby.clear()
    return changed()
  }
  // Shown only once it can be reached, so a computer that sees it can ask it to pair at once.
  let reachable = false
  listen().then(
    () => (reachable = true),
    e => console.error("p2p: couldn't listen:", e.message),
  )
  // Shared, so more than one copy of the app on a computer can listen.
  const socket = createSocket({ type: 'udp4', reuseAddr: true })
  const me = hex(keyPair.publicKey)
  socket.on('error', e => console.error(`p2p: nearby: ${e.message}`))
  // Anyone on the network can send anything here, so only a small hello of the right shape counts, from a few.
  socket.on('message', data => {
    if (data.length > 512) return
    const { machinefish: name, key } = parse(data)
    if (typeof name !== 'string' || name.length > 64 || typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return
    if (key === me || (!nearby.has(key) && nearby.size >= 32)) return
    const seen = nearby.get(key)?.name === name
    nearby.set(key, { name, seen: Date.now() })
    if (!seen) changed()
  })
  socket.bind(NEARBY_PORT, () => {
    try {
      socket.addMembership(GROUP)
    } catch (e) {
      // Offline, say; it only means no one is seen.
      console.error(`p2p: nearby: ${(e as Error).message}`)
    }
  })
  const hello = JSON.stringify({ machinefish: NAME, key: me })
  const timer = setInterval(() => {
    if (reachable) socket.send(hello, NEARBY_PORT, GROUP)
    let gone = false
    for (const [key, { seen }] of nearby) if (seen < Date.now() - 3000) gone = nearby.delete(key)
    if (gone) changed()
  }, 300)
  udp = { socket, timer }
}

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
/** The paired computer whose agent took this machine name, if one did. */
export const named = (id: string) => names.get(id)

/** The paired computer a request came from over the DHT; undefined for any other request. */
export const peerKey = (req: IncomingMessage) => peerOf.get(req.socket)
/** The paired computer `key` if each may run chats on the other: what it chose as it paired, and what this one chose
 * there. The chats this hub runs there may then use its tools, which can do nothing there that computer can't already,
 * and its view may use this hub's chats. */
export const mutual = (key?: string) =>
  key && can(peers.get(key)?.permission, 'share') && can(networks.get(key)?.permission, 'share') ? key : undefined
/** The paired computer `key` if the user here gave it full trust, which a joining computer can't ask its way into.
 * Its view may then use every chat on this hub's machines and its own, as the user here would. */
export const trusted = (key?: string) => (key && peers.get(key)?.permission === 'trust' ? key : undefined)
/** Whether a request came over the DHT from a paired computer that may do this. */
export const may = (req: IncomingMessage, want: 'read' | 'share') =>
  can(peers.get(peerKey(req) ?? '')?.permission, want)
