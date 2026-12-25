// The parts of hyperdht (which ships no types) the hub uses.
declare module 'hyperdht' {
  type KeyPair = { publicKey: Buffer; secretKey: Buffer }
  /** An end-to-end encrypted stream (a streamx Duplex), framed: each write arrives as one `data` event. */
  export interface Socket extends NodeJS.ReadWriteStream {
    remotePublicKey: Buffer
    destroy(): void
  }
  export default class DHT {
    constructor(options?: { keyPair?: KeyPair })
    static keyPair(seed?: Buffer): KeyPair
    createServer(
      /** `firewall`: whether to refuse a computer, by its key. */
      options: { reusableSocket?: boolean; firewall?: (remotePublicKey: Buffer) => boolean },
      onConnection: (socket: Socket) => void,
    ): { listen(keyPair?: KeyPair): Promise<void> }
    /** `relayThrough`: relays' keys; the connection also goes through one of them, until a direct one works. */
    connect(publicKey: Buffer, options?: { reusableSocket?: boolean; relayThrough?: Buffer[] | null }): Socket
    createRawStream(options: object): unknown
    announce(topic: Buffer, keyPair: KeyPair): { finished(): Promise<void> }
    unannounce(topic: Buffer, keyPair: KeyPair): Promise<void>
    lookup(topic: Buffer): AsyncIterable<{ peers: { publicKey: Buffer }[] }>
  }
}
// The relay hyperdht connects through with `relayThrough` (its own dependency).
declare module 'blind-relay' {
  import type { Socket } from 'hyperdht'
  export class Server {
    constructor(options: { createStream: (options: object) => unknown })
    /** `_pair`: the session's own (private) message that asks for a relayed connection, and its handler. */
    accept(
      stream: Socket,
      options: { id: Buffer },
    ): NodeJS.EventEmitter & { _pair?: { onmessage: (...message: unknown[]) => unknown } }
  }
}
