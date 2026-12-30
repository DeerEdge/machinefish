import type { Socket } from 'node:net'
import { frame, type PipeMessage, unframe } from './index.ts'

// How much one end sends ahead of what the other has passed on, so a slow reader doesn't fill the memory between them,
// nor one download hold up the terminals that share the link.
const WINDOW = 1024 * 1024

/** Carries TCP connections over a link that takes text and binary messages, each end holding its own socket. `post`
 * sends one to the other end, whose messages go to `take` and `bytes`. */
export function pipes(post: (data: string | Uint8Array) => void) {
  type Pipe = { socket: Socket; ready: Promise<void>; told?: (error?: string) => void; flying: number; eaten: number }
  const open = new Map<number, Pipe>()
  const tell = (msg: PipeMessage) => post(JSON.stringify(msg))
  return {
    tell,
    /** `ready`: once the socket takes data; `told`: called once, when the other end has connected or why it couldn't. */
    add(stream: number, socket: Socket, ready = Promise.resolve(), told?: Pipe['told']) {
      const pipe: Pipe = { socket, ready, told, flying: 0, eaten: 0 }
      let error: string | undefined
      open.set(stream, pipe)
      socket.setNoDelay()
      socket.on('data', (data: Buffer) => {
        post(frame(stream, data))
        pipe.flying += data.length
        if (pipe.flying >= WINDOW) socket.pause()
      })
      socket.on('end', () => open.has(stream) && tell({ t: 'port.end', stream }))
      socket.on('error', e => {
        error = e.message || 'The connection failed'
      })
      socket.on('close', () => open.delete(stream) && tell({ t: 'port.close', stream, error }))
    },
    bytes(framed: Uint8Array) {
      const { stream, data } = unframe(framed)
      const pipe = open.get(stream)
      pipe?.ready.then(() =>
        pipe.socket.write(data, () => {
          pipe.eaten += data.length
          if (pipe.eaten < WINDOW / 4 || !open.has(stream)) return
          tell({ t: 'port.ack', stream, bytes: pipe.eaten })
          pipe.eaten = 0
        }),
      )
    },
    /** Anything but the first two means the other end is gone. */
    take(msg: { t: string; stream: number; bytes?: number; error?: string }) {
      const pipe = open.get(msg.stream)
      if (!pipe) return
      const { socket, ready, told } = pipe
      if (msg.t === 'port.ack') {
        pipe.told = undefined
        told?.()
        pipe.flying -= Number(msg.bytes)
        if (pipe.flying < WINDOW) socket.resume()
      } else if (msg.t === 'port.end') ready.then(() => socket.end())
      else {
        open.delete(msg.stream)
        told?.(msg.error || 'The connection was lost')
        ready.then(() => (msg.t === 'port.close' && !msg.error ? socket.destroySoon() : socket.resetAndDestroy()))
      }
    },
    /** The link is gone, and every connection with it. */
    end() {
      for (const [stream, { socket, told }] of open) {
        open.delete(stream)
        told?.('The connection was lost')
        socket.destroy()
      }
    },
  }
}
export type Pipes = ReturnType<typeof pipes>
