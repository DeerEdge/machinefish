import { execFile } from 'node:child_process'
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { hostname } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { HUB_PORT, PHONE_SITE, type PhoneAccess } from '@machinefish/protocol'
import { openTunnel } from './tunnel.ts'

// This hub's web UI on the user's phone, one of two ways. From anywhere: a Cloudflare tunnel (tunnel.ts) gives the hub
// a public address, new each time, which PHONE_SITE, the page the phone keeps, looks up on NTFY, where the hub leaves
// it encrypted for each phone. Or over the user's own Tailscale network: `tailscale serve` there takes HTTPS on PORT and
// proxies it to the hub, which stays on loopback; never Funnel, which is public.
// Only tests set MACHINEFISH_NTFY.
const NTFY = process.env.MACHINEFISH_NTFY ?? 'https://ntfy.sh'
// It keeps messages for 12 hours.
const ANNOUNCE_MS = 6 * 3_600_000
const SITE_ORIGIN = new URL(PHONE_SITE).origin
const PORT = 7443
const TARGET = `http://127.0.0.1:${HUB_PORT}`
// An app started from the Finder has a bare PATH. Only tests set MACHINEFISH_TAILSCALE.
const CLIS = process.env.MACHINEFISH_TAILSCALE
  ? [process.env.MACHINEFISH_TAILSCALE]
  : [
      'tailscale',
      '/usr/local/bin/tailscale',
      '/opt/homebrew/bin/tailscale',
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    ]
// Where Tailscale has the user turn on what Serve needs; its CLI prints it, then waits for that.
const ENABLE_URL = /https:\/\/login\.tailscale\.com\/[\w/?=&.%-]+/
const DNS_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/
const CODE_AGE = 60_000
// A phone fetches its key with the link it's sent on to: once there, and once from its Home Screen, where iOS gives the
// page a storage of its own, allowed here again, as others may have got hold of the link.
const LINK_AGE = 3_600_000
const LINK_USES = 2
// How far off a phone's clock may be.
const PROOF_AGE = 5 * 60_000
const COOKIE = '__Host-machinefish'
const COOKIE_VALUE = new RegExp(`(?:^|; *)${COOKIE}=([\\w-]+)\\.([\\w-]{43})(?:;|$)`)
// The app shell and the build's files, by path alone, so nothing else is served and no `..` gets in.
const UI_FILE = /^\/(?:(?:assets\/)?[\w-]+(?:\.[\w-]+)+)?$/

/** `hash`: over Tailscale, sha256 of the secret in its cookie, which the hub doesn't keep. From anywhere, `find`: what
 * the phone finds this hub's address with, and no more; `keys`: what it gets in with, its cookies made from them;
 * `link`: sha256 of what gets it a key, until it `expires` or has no `uses` left. */
type Phone = PhoneAccess['phones'][number] & {
  hash?: string
  find?: string
  keys?: string[]
  link?: { hash: string; expires: number; uses: number }
}
type Failure = { code?: unknown; killed?: boolean; stdout?: string; stderr?: string }
type ServeConfig = {
  TCP?: Record<string, unknown>
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>
  Foreground?: Record<string, ServeConfig>
}

const sha256 = (text: string) => createHash('sha256').update(text).digest()
const mac = (key: string, text: string) => createHmac('sha256', key).update(text).digest()
const secret = () => randomBytes(32).toString('base64url')
/** Whether `given` is the secret with this digest, in the same time whatever it is. */
const same = (given: unknown, digest: Buffer) => timingSafeEqual(sha256(String(given)), digest)
async function bodyOf(req: IncomingMessage) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 1000) req.destroy()
  }
  return JSON.parse(body)
}

async function tailscale(...args: string[]) {
  for (const cli of CLIS)
    try {
      const env = { ...process.env, TAILSCALE_BE_CLI: '1' }
      return (await promisify(execFile)(cli, args, { env, timeout: 10_000, killSignal: 'SIGKILL' })).stdout
    } catch (e) {
      if ((e as Failure).code !== 'ENOENT') throw e
    }
  throw Object.assign(new Error('Tailscale is not installed'), { code: 'ENOENT' })
}
/** Whether Serve has this hub on PORT, or something else (`other`). */
async function served() {
  const config: ServeConfig = JSON.parse((await tailscale('serve', 'status', '--json')) || '{}') ?? {}
  const using = [config, ...Object.values(config.Foreground ?? {})].filter(c => c.TCP?.[PORT])
  if (!using.length) return
  const roots = using.flatMap(c => Object.entries(c.Web ?? {}).filter(([host]) => host.endsWith(`:${PORT}`)))
  const ours = ([, { Handlers = {} }]: (typeof roots)[number]) =>
    Object.keys(Handlers).join() === '/' && Handlers['/'].Proxy === TARGET
  return roots.length && roots.every(ours) ? 'hub' : 'other'
}

/** `server`: the hub's; `tell`: what `state` returns changed; `cut`: close a phone's connections, or every phone's. */
export async function openPhone(data: string, server: Server, tell: () => void, cut: (id?: string) => void) {
  const file = path.join(data, 'phone.json')
  const read = await readFile(file, 'utf8')
    .then(JSON.parse)
    .catch(() => undefined)
  const saved: { on: boolean; way: PhoneAccess['way']; host: string; phones: Phone[] } = {
    on: read?.on === true && (read.way === 'anywhere' || DNS_NAME.test(read.host)),
    way: read?.way === 'anywhere' ? 'anywhere' : 'tailscale',
    host: String(read?.host),
    phones: (Array.isArray(read?.phones) ? read.phones : []).filter(
      (p: Partial<Phone>) =>
        typeof p?.id === 'string' &&
        (p.find ? Array.isArray(p.keys) && typeof p.find === 'string' : /^[0-9a-f]{64}$/.test(String(p.hash))),
    ),
  }
  let saving = Promise.resolve()
  // One save at a time, so an older one can't land last.
  const save = () => {
    saving = saving
      .catch(() => {})
      .then(async () => {
        await writeFile(`${file}.tmp`, JSON.stringify(saved), { mode: 0o600 })
        // The mode only applies to a new file, and a crash can leave the .tmp behind.
        await chmod(`${file}.tmp`, 0o600)
        await rename(`${file}.tmp`, file)
      })
    return saving
  }
  /** Saves that a phone, or every one, is no longer let in, however long that takes. */
  async function keepOut(failed = false) {
    try {
      await save()
      if (failed) status = {}
    } catch (e) {
      status = { error: `Couldn't save that, so phones may get in again after a restart. Trying again. ${e}` }
      setTimeout(keepOut, 10_000, true)
    }
    tell()
  }
  // In memory only, one at a time.
  let code: { secret: string; expires: number } | undefined
  let status: Pick<PhoneAccess, 'tailscale' | 'error' | 'enable'> = {}
  // The phone waiting for the user's answer, one at a time too.
  let asking: (NonNullable<PhoneAccess['asking']> & { answer: (allow: boolean) => void }) | undefined
  const used = new Map<string, number>()
  const anywhere = () => saved.way === 'anywhere'
  const host = () => (anywhere() ? tunnel.host() : `${saved.host}:${PORT}`)
  const origin = () => `https://${host()}`
  const phones = () => saved.phones.filter(p => !!p.find === anywhere())

  /** Leaves this hub's address where a phone looks for it, readable and writable only with what that phone has. */
  async function announce({ find = '' }: Phone) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', mac(find, 'address'), iv)
    const text = cipher.update(JSON.stringify({ host: host(), at: Date.now() }))
    const body = Buffer.concat([iv, text, cipher.final(), cipher.getAuthTag()]).toString('base64url')
    const topic = `mf${mac(find, 'topic').toString('hex').slice(0, 40)}`
    const res = await fetch(`${NTFY}/${topic}`, { method: 'POST', body, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  }
  let announcing: NodeJS.Timeout | undefined
  let failures = 0
  async function announceAll() {
    clearTimeout(announcing)
    if (!saved.on || !anywhere() || !host()) return
    const told = await Promise.allSettled(phones().map(announce))
    clearTimeout(announcing)
    failures = told.some(t => t.status === 'rejected') ? failures + 1 : 0
    // Soon at first, as a phone that's being paired waits for it.
    announcing = setTimeout(announceAll, failures ? Math.min(2500 * 2 ** failures, 600_000) : ANNOUNCE_MS)
  }
  let at: string | undefined
  const tunnel = openTunnel(data, server, () => {
    // Connections through an address that's gone are dead, and cookies were for it alone.
    if (at !== host()) code = undefined
    at = host()
    announceAll()
    tell()
  })

  /** This computer's name in its Tailscale network, or undefined with why not in `status`. */
  async function look() {
    status = {}
    try {
      const { BackendState, Self } = JSON.parse(await tailscale('status', '--json', '--peers=false'))
      const host = String(Self?.DNSName ?? '')
        .replace(/\.$/, '')
        .toLowerCase()
      if (BackendState !== 'Running') status = { tailscale: 'stopped' }
      else if (!DNS_NAME.test(host))
        status = {
          error: 'Your Tailscale network has MagicDNS off, which phone access needs.',
          enable: 'https://login.tailscale.com/admin/dns',
        }
      else if (saved.on && host !== saved.host)
        status = { error: "This computer's Tailscale name changed: turn phone access off and on, then pair again." }
      else return host
    } catch (e) {
      status = { tailscale: (e as Failure).code === 'ENOENT' ? 'missing' : 'stopped' }
    }
  }
  function failed(e: unknown) {
    const { killed, stdout = '', stderr = '' } = e as Failure
    const enable = ENABLE_URL.exec(stdout + stderr)?.[0]
    const why = stderr.trim().split('\n')[0].slice(0, 300) || (killed ? "Tailscale didn't answer." : String(e))
    return enable ? { error: 'Your Tailscale network needs Serve and HTTPS turned on first.', enable } : { error: why }
  }
  async function turnOn(way: PhoneAccess['way']) {
    if (saved.on && way !== saved.way) await turnOff()
    if (way === 'anywhere') {
      if (saved.on) return
      Object.assign(saved, { on: true, way })
      status = {}
      tunnel.start()
      return save()
    }
    const host = await look()
    if (!host || saved.on) return
    if ((await served()) === 'other') {
      status = { error: `Tailscale already serves something else on port ${PORT}, which was left as it is.` }
      return
    }
    await tailscale('serve', '--bg', `--https=${PORT}`, TARGET)
    Object.assign(saved, { on: true, way, host })
    await save()
  }
  async function turnOff() {
    // The hub refuses phones before Tailscale is asked, which may fail.
    saved.on = false
    code = undefined
    asking?.answer(false)
    status = {}
    cut()
    tunnel.stop()
    await keepOut()
    if (anywhere()) return
    if ((await served()) === 'hub') await tailscale('serve', `--https=${PORT}`, 'off')
  }
  // One at a time, so the last one asked for holds.
  let turning = Promise.resolve()

  const cookie = (res: ServerResponse, id: string, secret: string) =>
    res.setHeader(
      'set-cookie',
      `${COOKIE}=${id}.${secret}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`,
    )
  /** Whether the user allows here what shows the same number, worked out from both sides' secrets, so another phone that
   * got hold of the code or link can't show the one the user's does. */
  async function ask(name: string, secrets: string, res: ServerResponse) {
    const check = String(sha256(secrets).readUInt32BE() % 1_000_000).padStart(6, '0')
    asking?.answer(false)
    const { promise, resolve: answer } = Promise.withResolvers<boolean>()
    const mine = { name, check, answer }
    asking = mine
    setTimeout(answer, CODE_AGE, false)
    res.on('close', () => answer(false))
    tell()
    const allowed = await promise
    if (asking === mine) asking = undefined
    tell()
    return allowed && saved.on
  }
  /** Lets in the phone that has the code, once the user has allowed it here. */
  async function pair(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.origin !== origin()) return res.writeHead(403).end()
    const given = await bodyOf(req)
    // Phone access may have been turned off as the body came.
    if (!saved.on || !code || code.expires <= Date.now() || !same(given.code, sha256(code.secret)))
      return res.writeHead(403).end()
    const secrets = `${code.secret}.${given.nonce}`
    code = undefined
    const kind = /^(iPhone|iPad|Android)$/.exec(String(given.name))?.[0] ?? 'Phone'
    const taken = (name: string) => phones().some(p => p.name === name)
    let name = kind
    for (let n = 2; taken(name); n++) name = `${kind} ${n}`
    if (!(await ask(name, secrets, res))) return res.writeHead(403).end()
    const phone: Phone = { id: randomUUID(), name, added: Date.now() }
    const made = secret()
    const hash = sha256(made).toString('hex')
    if (anywhere())
      Object.assign(phone, {
        find: secret(),
        keys: [],
        link: { hash, expires: Date.now() + LINK_AGE, uses: LINK_USES },
      })
    else phone.hash = hash
    saved.phones.push(phone)
    tell()
    await save()
    if (!phone.find) {
      cookie(res, phone.id, made)
      return res.writeHead(204).end()
    }
    announceAll()
    res.end(JSON.stringify({ link: `${PHONE_SITE}#${phone.id}.${phone.find}.${made}` }))
  }
  /** Gives a phone that was let in a key of its own, asked for by PHONE_SITE. */
  async function join(req: IncomingMessage, res: ServerResponse) {
    const given = await bodyOf(req)
    const phone = phones().find(p => p.id === given.id)
    const link = phone?.link
    if (!saved.on || !phone?.keys || !link?.uses || link.expires <= Date.now()) return res.writeHead(403).end()
    if (!same(given.token, Buffer.from(link.hash, 'hex'))) return res.writeHead(403).end()
    const first = link.uses-- === LINK_USES
    const allowed = first || (await ask(`${phone.name}'s Home Screen`, `${given.token}.${given.nonce}`, res))
    // It may have been removed meanwhile.
    if (!allowed || !phones().includes(phone)) return res.writeHead(403).end()
    const key = secret()
    phone.keys.push(key)
    await save()
    res.end(JSON.stringify({ key, name: hostname().split('.')[0] }))
  }
  /** Signs a phone in at this address, with a proof made from its key for this address and time, good once. */
  async function open(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.origin !== origin()) return res.writeHead(403).end()
    const { id, time, proof: given } = await bodyOf(req)
    const proof = String(given)
    const now = Date.now()
    for (const [p, expires] of used) if (expires < now) used.delete(p)
    const key = phones()
      .find(p => p.id === id)
      ?.keys?.find(k => same(proof, sha256(mac(k, `open|${host()}|${time}`).toString('base64url'))))
    if (!saved.on || !key || !(Math.abs(now - Number(time)) < PROOF_AGE) || used.has(proof))
      return res.writeHead(403).end()
    used.set(proof, now + 2 * PROOF_AGE)
    cookie(res, id, session(key))
    res.writeHead(204).end()
  }
  const session = (key: string) => mac(key, `cookie|${host()}`).toString('base64url')
  const paired = (req: IncomingMessage) => {
    const [, id, given = ''] = COOKIE_VALUE.exec(req.headers.cookie ?? '') ?? []
    return phones().find(
      p =>
        p.id === id &&
        (p.hash ? same(given, Buffer.from(p.hash, 'hex')) : p.keys?.some(k => same(given, sha256(session(k))))),
    )
  }
  if (saved.on && anywhere()) tunnel.start()

  return {
    state: (): PhoneAccess => ({
      ...status,
      ...(saved.on && anywhere() && { error: status.error ?? tunnel.error(), starting: !host() || undefined }),
      on: saved.on,
      way: saved.way,
      asking: asking && { name: asking.name, check: asking.check },
      code: code && { link: `${origin()}/#pair=${code.secret}`, expires: code.expires },
      phones: phones().map(({ id, name, added, seen }) => ({ id, name, added, seen })),
    }),
    check: () => (saved.on && !anywhere() ? look() : Promise.resolve()).then(tell),
    answer(check: string, allow: boolean) {
      if (asking?.check === check) asking.answer(allow)
    },
    turn(on: boolean, way: PhoneAccess['way']) {
      turning = turning
        .then(() => (on ? turnOn(way) : turnOff()))
        .catch(e => {
          status = failed(e)
        })
        .then(tell)
    },
    createCode() {
      if (!saved.on || !host()) return
      const made = { secret: secret(), expires: Date.now() + CODE_AGE }
      code = made
      setTimeout(() => {
        if (code !== made) return
        code = undefined
        tell()
      }, CODE_AGE)
      tell()
    },
    remove(id: string) {
      saved.phones = saved.phones.filter(p => p.id !== id)
      cut(id)
      keepOut()
    },
    /** Whether a request came through the tunnel, or this computer's Tailscale Serve, from its network only. */
    is: (req: IncomingMessage) =>
      tunnel.has(req.socket) ||
      (saved.on &&
        !anywhere() &&
        req.socket.remoteAddress === '127.0.0.1' &&
        req.headers.host === `${saved.host}:${PORT}` &&
        'x-forwarded-for' in req.headers &&
        !('tailscale-funnel-request' in req.headers)),
    /** Whether a phone let in before still is. */
    has: (id: string) => saved.on && phones().some(p => p.id === id),
    /** The paired phone whose page asks to connect. */
    connect(req: IncomingMessage) {
      const phone = saved.on && req.headers.host === host() && req.headers.origin === origin() ? paired(req) : undefined
      if (!phone) return
      phone.seen = Date.now()
      save().catch(e => console.error("couldn't save when a phone was last seen:", e))
      tell()
      return phone.id
    },
    /** Answers a phone's request, but for one for a file of the UI: whether it did. */
    serve(req: IncomingMessage, res: ServerResponse) {
      const failed = () => res.headersSent || res.writeHead(400).end()
      // PHONE_SITE asks only whether this computer is there, and for a key.
      if (req.headers.origin === SITE_ORIGIN) res.setHeader('access-control-allow-origin', SITE_ORIGIN)
      res.setHeader('x-content-type-options', 'nosniff')
      res.setHeader('referrer-policy', 'no-referrer')
      res.setHeader('content-security-policy', "frame-ancestors 'none'")
      if (!saved.on || req.headers.host !== host()) res.writeHead(403).end()
      else if (req.method === 'POST' && req.url === '/phone/pair') pair(req, res).catch(failed)
      else if (req.method === 'POST' && req.url === '/phone/join') join(req, res).catch(failed)
      else if (req.method === 'POST' && req.url === '/phone/open') open(req, res).catch(failed)
      else if (req.method === 'GET' && req.url === '/phone/me') res.writeHead(paired(req) ? 204 : 401).end()
      else if (req.method === 'GET' && UI_FILE.test(req.url ?? '')) return false
      else res.writeHead(403).end()
      return true
    },
  }
}
