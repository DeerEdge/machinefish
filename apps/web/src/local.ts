import type { Port } from '@machinefish/protocol'
import { createContext } from 'react'
import { type Copy, copiesOf } from './copies'
import { type Connection, hub } from './hub'
import type { Network } from './useMachinefish'

/** The machine whose chat this is, which its localhost links mean. */
export const OnMachine = createContext('')
const LOCAL = /^https?:\/\/([\w-]+\.)*(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(:\d+)?([/?#]|$)/i
export const isLocal = (url: unknown): url is string => typeof url === 'string' && LOCAL.test(url)

/** What the app knows of machines, for a click. */
export const places: { machines: Parameters<typeof copiesOf>[0]; networks: Network[]; self?: string } = {
  machines: [],
  networks: [],
}

/** Whether this computer may have connections to the machine's own servers carried here, as this hub's or `n`'s. */
export const carriedFrom = ({ m, n }: Copy) => !m.peer && !!m.carries && (!n || n.trusted)

function open({ m, n }: Copy, port: number, exact?: boolean) {
  return new Promise<number>((done, fail) => {
    const off = hub.on(msg => {
      if (msg.t !== 'port.opened' || msg.machineId !== m.id || msg.port !== port || msg.network !== n?.key) return
      off()
      msg.at ? done(msg.at) : fail(new Error(msg.error))
    })
    if (hub.send({ t: 'port.open', machineId: m.id, port, network: n?.key, exact })) return
    off()
    fail(new Error('No connection to the hub'))
  })
}

/** Opens the other servers of the chat or terminal that started `port` too, by their own numbers, as its pages may
 * call them. */
function openRest(on: Copy, port: number) {
  const view = on.n?.hub ?? hub
  const off = view.on(msg => {
    if (msg.t !== 'ports' || msg.machineId !== on.m.id) return
    off()
    const by = (p?: Port) => p?.task ?? p?.terminal
    const from = by(msg.ports.find(p => p.port === port))
    for (const p of msg.ports)
      if (from && by(p) === from && p.port !== port && !p.own && !p.run) open(on, p.port, true).catch(() => {})
  })
  view.send({ t: 'ports', machineId: on.m.id })
}

/** Where a page on machine `machineId`, as `view` has it, opens on this computer: its localhost becomes this one's.
 * Rejects if it can't, which the hub tells the user. */
export async function localUrl(url: string, machineId: string, view: Connection = hub) {
  if (!isLocal(url)) return url
  const { copies } = copiesOf(places.machines, places.networks, places.self)
  const group = [...copies.values()].find(g => g.some(({ m, n }) => m.id === machineId && (n?.hub ?? hub) === view))
  if (!group || group.some(({ m, n }) => !n && !m.peer && !m.remote)) return url
  const on = group.find(carriedFrom) ?? group.find(c => !c.m.peer) ?? group[0]
  const to = new URL(url)
  const port = Number(to.port) || (to.protocol === 'https:' ? 443 : 80)
  to.port = String(await open(on, port))
  openRest(on, port)
  if (/^(0\.0\.0\.0|\[::\])$/.test(to.hostname)) to.hostname = 'localhost'
  return to.href
}

/** Opens a page in the user's browser. */
export const browse = (url: string) => {
  window.machinefish ? window.machinefish.openIn(url) : window.open(url, '_blank', 'noopener')
}
