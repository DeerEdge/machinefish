import { type ClientMessage, type ClientRequest, frame, unframe } from '@machinefish/protocol'

type Listener = (msg: ClientMessage) => void
type ByteListener = (stream: number, data: Uint8Array) => void

const listeners = new Set<Listener>()
const byteListeners = new Set<ByteListener>()
let ws: WebSocket | undefined
/** Whether the hub refused this view, until it lets it in again. */
let refused = false
/** The hub this window shows read-only, by its key: one this computer joined, which this hub relays. */
export const network = new URLSearchParams(location.search).get('network')?.match(/^[0-9a-f]{64}$/)?.[0]
// Sent while connecting, e.g. by components mounting with the app; flushed once the socket opens.
const outbox: (string | Uint8Array<ArrayBuffer>)[] = []

/** One shared, self-reconnecting connection to the hub for the whole app. */
function connect() {
  ws = new WebSocket(
    `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/${network ? `network/${network}/` : ''}client`,
  )
  ws.binaryType = 'arraybuffer'
  ws.onopen = () => {
    for (const data of outbox.splice(0)) ws?.send(data)
  }
  ws.onmessage = e => {
    refused = false
    if (typeof e.data === 'string') {
      const msg = JSON.parse(e.data) as ClientMessage
      for (const l of listeners) l(msg)
    } else {
      const { stream, data } = unframe(new Uint8Array(e.data))
      for (const l of byteListeners) l(stream, data)
    }
  }
  ws.onclose = e => {
    // This computer may not view that hub (any more): what it showed goes, with why, rather than going stale. It
    // keeps trying, less often, so the view comes back once it's allowed again.
    if (network && e.code === 4003 && !refused)
      for (const l of listeners) {
        l({ t: 'snapshot', machines: [], tasks: [], requests: [], settings: {} })
        l({ t: 'notice', text: e.reason })
      }
    refused ||= network !== undefined && e.code === 4003
    setTimeout(connect, refused ? 10_000 : 2000)
  }
}

function write(data: string | Uint8Array<ArrayBuffer>) {
  if (!ws) connect()
  if (ws?.readyState === WebSocket.OPEN) ws.send(data)
  else if (ws?.readyState === WebSocket.CONNECTING) outbox.push(data)
  else return false
  return true
}

const subscribe = <T>(set: Set<T>, l: T) => {
  set.add(l)
  return () => {
    set.delete(l)
  }
}

export const hub = {
  /** Returns whether the message was sent or queued (false while disconnected). */
  send: (msg: ClientRequest) => write(JSON.stringify(msg)),
  sendBytes: (stream: number, data: Uint8Array) => write(frame(stream, data)),
  on: (l: Listener) => {
    // The hub sends its snapshot as soon as we connect, so connect only once the app uses the hub: the first
    // render's subscriptions all happen before any message can arrive.
    if (!ws) connect()
    return subscribe(listeners, l)
  },
  onBytes: (l: ByteListener) => subscribe(byteListeners, l),
}
