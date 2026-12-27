import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { promisify } from 'node:util'
import { HUB_PORT, type PhoneAccess } from '@machinefish/protocol'

// This hub's web UI on the user's phone, over their own Tailscale network: `tailscale serve` there takes HTTPS on PORT
// and proxies it to the hub, which stays on loopback. Never Funnel, which is public.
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
const CODE_AGE = 10 * 60_000
const COOKIE = '__Host-machinefish'
const COOKIE_VALUE = new RegExp(`(?:^|; *)${COOKIE}=([\\w-]+)\\.([\\w-]{43})(?:;|$)`)
// The app shell and the build's files, by path alone, so nothing else is served and no `..` gets in.
const UI_FILE = /^\/(?:(?:assets\/)?[\w-]+(?:\.[\w-]+)+)?$/

/** `hash`: sha256 of the secret in its cookie, which the hub doesn't keep. */
type Phone = PhoneAccess['phones'][number] & { hash: string }
type Failure = { code?: unknown; killed?: boolean; stdout?: string; stderr?: string }
type ServeConfig = {
  TCP?: Record<string, unknown>
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>
  Foreground?: Record<string, ServeConfig>
}

const sha256 = (text: string) => createHash('sha256').update(text).digest()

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

/** `tell`: what `state` returns changed; `cut`: close a phone's connections, or every phone's. */
export async function openPhone(data: string, tell: () => void, cut: (id?: string) => void) {
  const file = path.join(data, 'phone.json')
  const read = await readFile(file, 'utf8')
    .then(JSON.parse)
    .catch(() => undefined)
  const saved: { on: boolean; host: string; phones: Phone[] } = {
    on: read?.on === true && DNS_NAME.test(read.host),
    host: String(read?.host),
    phones: (Array.isArray(read?.phones) ? read.phones : []).filter(
      (p: Partial<Phone>) => typeof p?.id === 'string' && /^[0-9a-f]{64}$/.test(String(p.hash)),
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
  // In memory only, one at a time.
  let code: { secret: string; expires: number } | undefined
  let status: Pick<PhoneAccess, 'tailscale' | 'error' | 'enable'> = {}
  const origin = () => `https://${saved.host}:${PORT}`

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
  async function turnOn() {
    const host = await look()
    if (!host || saved.on) return
    if ((await served()) === 'other') {
      status = { error: `Tailscale already serves something else on port ${PORT}, which was left as it is.` }
      return
    }
    await tailscale('serve', '--bg', `--https=${PORT}`, TARGET)
    Object.assign(saved, { on: true, host })
    await save()
  }
  async function turnOff() {
    // The hub refuses phones before Tailscale is asked, which may fail.
    saved.on = false
    code = undefined
    status = {}
    cut()
    await save()
    if ((await served()) === 'hub') await tailscale('serve', `--https=${PORT}`, 'off')
  }
  // One at a time, so the last one asked for holds.
  let turning = Promise.resolve()

  async function pair(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.origin !== origin()) return res.writeHead(403).end()
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 1000) return req.destroy()
    }
    const given = JSON.parse(body)
    // Phone access may have been turned off as the body came.
    if (
      !saved.on ||
      !code ||
      code.expires <= Date.now() ||
      !timingSafeEqual(sha256(String(given.code)), sha256(code.secret))
    )
      return res.writeHead(403).end()
    code = undefined
    const secret = randomBytes(32).toString('base64url')
    const name =
      String(given.name ?? '')
        .trim()
        .slice(0, 50) || 'Phone'
    const phone = { id: randomUUID(), name, added: Date.now(), hash: sha256(secret).toString('hex') }
    saved.phones.push(phone)
    tell()
    await save()
    const cookie = `${COOKIE}=${phone.id}.${secret}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`
    res.writeHead(204, { 'set-cookie': cookie }).end()
  }
  const paired = (req: IncomingMessage) => {
    const [, id, secret = ''] = COOKIE_VALUE.exec(req.headers.cookie ?? '') ?? []
    return saved.phones.find(p => p.id === id && timingSafeEqual(sha256(secret), Buffer.from(p.hash, 'hex')))
  }

  return {
    state: (): PhoneAccess => ({
      ...status,
      on: saved.on,
      code: code && { link: `${origin()}/#pair=${code.secret}`, expires: code.expires },
      phones: saved.phones.map(({ hash, ...p }) => p),
    }),
    check: () => look().then(tell),
    turn(on: boolean) {
      turning = turning
        .then(on ? turnOn : turnOff)
        .catch(e => {
          status = failed(e)
        })
        .then(tell)
    },
    createCode() {
      if (!saved.on) return
      const made = { secret: randomBytes(32).toString('base64url'), expires: Date.now() + CODE_AGE }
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
      save()
        .catch(e => {
          status = { error: `Couldn't save that, so it may be paired again after a restart: ${e.message}` }
        })
        .then(tell)
    },
    /** Whether a request came through this computer's Tailscale Serve, from its network only. */
    is: (req: IncomingMessage) =>
      saved.on &&
      req.socket.remoteAddress === '127.0.0.1' &&
      req.headers.host === `${saved.host}:${PORT}` &&
      'x-forwarded-for' in req.headers &&
      !('tailscale-funnel-request' in req.headers),
    /** Whether a phone let in before still is. */
    has: (id: string) => saved.on && saved.phones.some(p => p.id === id),
    /** The paired phone whose page asks to connect. */
    connect(req: IncomingMessage) {
      const phone = req.headers.origin === origin() ? paired(req) : undefined
      if (!phone) return
      phone.seen = Date.now()
      save().catch(e => console.error("couldn't save when a phone was last seen:", e))
      tell()
      return phone.id
    },
    /** Answers a phone's request, but for one for a file of the UI: whether it did. */
    answer(req: IncomingMessage, res: ServerResponse) {
      res.setHeader('x-content-type-options', 'nosniff')
      res.setHeader('referrer-policy', 'no-referrer')
      res.setHeader('content-security-policy', "frame-ancestors 'none'")
      if (req.method === 'POST' && req.url === '/phone/pair') pair(req, res).catch(() => res.writeHead(400).end())
      else if (req.method === 'GET' && req.url === '/phone/me') res.writeHead(paired(req) ? 204 : 401).end()
      else if (req.method === 'GET' && UI_FILE.test(req.url ?? '')) return false
      else res.writeHead(403).end()
      return true
    },
  }
}
