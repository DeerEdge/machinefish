import { type ClientMessage, type ClientRequest, frame, PHONE_SITE, unframe } from '@machinefish/protocol'
import { createContext } from 'react'

export const onPhone = !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)

type Listener = (msg: ClientMessage) => void
type ByteListener = (stream: number, data: Uint8Array) => void

const subscribe = <T>(set: Set<T>, l: T) => {
  set.add(l)
  return () => {
    set.delete(l)
  }
}

/** A self-reconnecting connection to this hub, or (`view`) to a joined hub it relays, which decides what it may do;
 * `onClose`: that one dropped, and what it showed is out of date until it's back. */
export function connect(view?: string, onClose?: () => void) {
  const listeners = new Set<Listener>()
  const byteListeners = new Set<ByteListener>()
  let ws: WebSocket | undefined
  /** Whether the hub refused this view, until it lets it in again. */
  let refused = false
  let closed = false
  // Unreachable, a view tries again less and less often.
  let wait = 2000
  let retry: ReturnType<typeof setTimeout> | undefined
  let lost = 0
  // The computer's public address changes now and then; PHONE_SITE finds the new one.
  const lose = () => {
    if (++lost >= 5 && location.hostname.endsWith('.trycloudflare.com')) location.replace(PHONE_SITE)
  }
  // Sent while connecting, e.g. by components mounting with the app; flushed once the socket opens.
  const outbox: (string | Uint8Array<ArrayBuffer>)[] = []

  function open() {
    clearTimeout(retry)
    if (closed) return
    const socket = new WebSocket(
      `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/${view ? `network/${view}/` : ''}client`,
    )
    ws = socket
    socket.binaryType = 'arraybuffer'
    socket.onopen = () => {
      lost = 0
      for (const data of outbox.splice(0)) socket.send(data)
    }
    socket.onmessage = e => {
      refused = false
      wait = 2000
      if (typeof e.data === 'string') {
        const msg = JSON.parse(e.data) as ClientMessage
        for (const l of listeners) l(msg)
      } else {
        const { stream, data } = unframe(new Uint8Array(e.data))
        for (const l of byteListeners) l(stream, data)
      }
    }
    socket.onclose = e => {
      if (closed) return
      // Unpaired on the computer, a phone shows how to pair again rather than trying on.
      if (onPhone)
        fetch('/phone/me').then(
          res => (res.status === 401 ? location.reload() : res.status >= 500 && lose()),
          () => navigator.onLine && lose(),
        )
      // This computer may not view that hub (any more): what it showed goes, with why, rather than going stale. It
      // keeps trying, less often, so the view comes back once it's allowed again.
      if (view && e.code === 4003 && !refused)
        for (const l of listeners) {
          l({ t: 'snapshot', machines: [], tasks: [], requests: [], settings: {} })
          l({ t: 'notice', text: e.reason })
        }
      refused ||= view !== undefined && e.code === 4003
      if (!refused) onClose?.()
      retry = setTimeout(open, refused ? 10_000 : wait)
      if (view) wait = Math.min(wait * 2, 60_000)
    }
  }

  function write(data: string | Uint8Array<ArrayBuffer>) {
    if (!ws) open()
    if (ws?.readyState === WebSocket.OPEN) ws.send(data)
    else if (ws?.readyState === WebSocket.CONNECTING) outbox.push(data)
    else return false
    return true
  }

  return {
    /** Returns whether the message was sent or queued (false while disconnected). */
    send: (msg: ClientRequest) => write(JSON.stringify(msg)),
    sendBytes: (stream: number, data: Uint8Array) => write(frame(stream, data)),
    on: (l: Listener) => {
      // The hub sends its snapshot as soon as we connect, so connect only once the app uses the hub: the first
      // render's subscriptions all happen before any message can arrive.
      if (!ws) open()
      return subscribe(listeners, l)
    },
    onBytes: (l: ByteListener) => subscribe(byteListeners, l),
    /** Connects now if it's waiting to try again. */
    retry: () => ws?.readyState === WebSocket.CLOSED && open(),
    close: () => {
      closed = true
      listeners.clear()
      ws?.close()
    },
  }
}

export type Connection = ReturnType<typeof connect>

/** One shared connection to the hub for the whole app. */
export const hub = connect()
/** The hub a chat talks to: this one, or the joined hub it lives on, through that hub's view. */
export const Hub = createContext(hub)
