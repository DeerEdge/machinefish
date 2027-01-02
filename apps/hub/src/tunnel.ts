import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { type AddressInfo, createServer as listener } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'

// Cloudflare's own build, checked against the sha256 its release lists.
const VERSION = '2026.12.2'
const BUILDS: Record<string, [file: string, sha256: string]> = {
  'darwin-x64': ['darwin-amd64.tgz', 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97'],
  'darwin-arm64': ['darwin-arm64.tgz', '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3'],
  'linux-x64': ['linux-amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
  'linux-arm64': ['linux-arm64', '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
}
const HOST = /^[a-z0-9-]+\.trycloudflare\.com$/
const CHECK_MS = 15_000

/** cloudflared, downloaded into `data` the first time. Only tests set MACHINEFISH_CLOUDFLARED. */
async function install(data: string) {
  if (process.env.MACHINEFISH_CLOUDFLARED) return process.env.MACHINEFISH_CLOUDFLARED
  const bin = path.join(data, `cloudflared-${VERSION}`)
  if (await stat(bin).catch(() => undefined)) return bin
  const [name, sha256] = BUILDS[`${process.platform}-${process.arch}`] ?? []
  if (!name) throw new Error("Cloudflare's tunnel isn't available for this computer.")
  const res = await fetch(
    `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/cloudflared-${name}`,
  ).catch(() => undefined)
  if (!res?.ok) throw new Error("Couldn't download Cloudflare's tunnel. Check your connection and try again.")
  const file = Buffer.from(await res.arrayBuffer())
  if (createHash('sha256').update(file).digest('hex') !== sha256)
    throw new Error("Cloudflare's tunnel didn't match its checksum, so it wasn't used.")
  const dir = await mkdtemp(path.join(data, '.cloudflared-'))
  try {
    const out = path.join(dir, name.endsWith('.tgz') ? 'download.tgz' : 'cloudflared')
    await writeFile(out, file)
    if (name.endsWith('.tgz')) await promisify(execFile)('tar', ['-xzf', out, '-C', dir, 'cloudflared'])
    await chmod(path.join(dir, 'cloudflared'), 0o755)
    await rename(path.join(dir, 'cloudflared'), bin)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  return bin
}
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = listener().on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => resolve(port))
    })
  })

/** A public https address for this hub through Cloudflare's free quick tunnel, kept up while it's on. The address is
 * new each time the tunnel starts; `changed`: that it did, or `error`. What comes through arrives on a socket file of
 * its own, never the hub's port, so it can't pass for this computer, nor a port left behind reach another program. */
export function openTunnel(data: string, hub: Server, changed: () => void) {
  const socket = path.join(data, 'phone.sock')
  const config = path.join(data, 'tunnel.json')
  const door = createServer()
  for (const event of ['request', 'upgrade'] as const) door.on(event, (...args) => hub.emit(event, ...args))
  const through = new WeakSet<object>()
  door.on('connection', s => through.add(s))
  let child: ChildProcess | undefined
  // Counts starts and stops, so what an earlier one still waits for does nothing.
  let turn = 0
  let host: string | undefined
  let error: string | undefined
  const set = (to: { host?: string; error?: string }) => {
    if (host === to.host && error === to.error) return
    host = to.host
    error = to.error
    changed()
  }
  // Ends in a row without an address. The first is often a passing one, so it's tried again at once, unsaid.
  let failures = 0
  const kill = () => child?.kill()
  process.on('exit', kill)

  async function start() {
    const mine = ++turn
    const again = () => setTimeout(() => mine === turn && start(), failures > 1 ? CHECK_MS : 2000)
    try {
      const bin = await install(data)
      if (mine !== turn) return
      if (!door.listening) {
        await rm(socket, { force: true })
        await new Promise<void>((resolve, reject) => door.once('error', reject).listen(socket, resolve))
        await chmod(socket, 0o600)
      }
      // A hub that was killed leaves its tunnel running. pkill fails when there's none.
      await promisify(execFile)('pkill', ['-f', config]).catch(() => {})
      await writeFile(config, JSON.stringify({ ingress: [{ service: `unix:${socket}` }] }))
      const metrics = `127.0.0.1:${await freePort()}`
      if (mine !== turn) return
      // The url only asks for a quick tunnel: the config says where it leads.
      const args = ['tunnel', '--no-autoupdate', '--config', config, '--metrics', metrics, '--url', 'http://localhost']
      const run = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
      child = run
      let said = ''
      run.stderr?.on('data', d => {
        said = (said + d).slice(-2000)
      })
      const ask = (what: string) => fetch(`http://${metrics}/${what}`, { signal: AbortSignal.timeout(5000) })
      let missed = 0
      const check = async () => {
        const up = await ask('ready').then(
          r => r.ok,
          () => false,
        )
        const { hostname } = up
          ? await ask('quicktunnel')
              .then(r => r.json())
              .catch(() => ({}))
          : {}
        if (child !== run) return
        // Back online, it keeps its address, unless Cloudflare dropped it: then only a new start helps.
        if (HOST.test(hostname)) {
          missed = failures = 0
          set({ host: hostname })
        } else if (++missed * (host ? CHECK_MS : 1000) > 90_000) run.kill()
        setTimeout(() => child === run && check(), host ? CHECK_MS : 1000)
      }
      check()
      run.on('error', () => {})
      run.on('close', () => {
        if (child !== run) return
        child = undefined
        console.error("Cloudflare's tunnel ended:", said.trim().split('\n').slice(-5).join('\n'))
        set(++failures > 1 ? { error: "Can't reach Cloudflare's tunnel; trying again." } : {})
        again()
      })
    } catch (e) {
      if (mine !== turn) return
      failures++
      set({ error: e instanceof Error ? e.message : String(e) })
      again()
    }
  }
  return {
    start,
    stop() {
      turn++
      const was = child
      child = undefined
      was?.kill()
      door.close()
      door.closeAllConnections()
      host = error = undefined
    },
    host: () => host,
    error: () => error,
    /** Whether this connection came through the tunnel. */
    has: (socket: object) => through.has(socket),
  }
}
