import { type ClientMessage, type ClientRequest, frame, unframe } from '@machinefish/protocol'

type Listener = (msg: ClientMessage) => void
type ByteListener = (stream: number, data: Uint8Array) => void

const listeners = new Set<Listener>()
const byteListeners = new Set<ByteListener>()
let ws: WebSocket

/** One shared, self-reconnecting connection to the hub for the whole app. */
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/client`)
  ws.binaryType = 'arraybuffer'
  ws.onmessage = e => {
    if (typeof e.data === 'string') {
      const msg = JSON.parse(e.data) as ClientMessage
      for (const l of listeners) l(msg)
    } else {
      const { stream, data } = unframe(new Uint8Array(e.data))
      for (const l of byteListeners) l(stream, data)
    }
  }
  ws.onclose = () => setTimeout(connect, 2000)
}
connect()

function write(data: string | Uint8Array<ArrayBuffer>) {
  const open = ws.readyState === WebSocket.OPEN
  if (open) ws.send(data)
  return open
}

const subscribe = <T>(set: Set<T>, l: T) => {
  set.add(l)
  return () => {
    set.delete(l)
  }
}

export const hub = {
  /** Returns whether the message was sent (false while reconnecting). */
  send: (msg: ClientRequest) => write(JSON.stringify(msg)),
  sendBytes: (stream: number, data: Uint8Array) => write(frame(stream, data)),
  on: (l: Listener) => subscribe(listeners, l),
  onBytes: (l: ByteListener) => subscribe(byteListeners, l),
}
