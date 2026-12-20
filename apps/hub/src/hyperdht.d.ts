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
      options: { reusableSocket?: boolean },
      onConnection: (socket: Socket) => void,
    ): { listen(keyPair?: KeyPair): Promise<void> }
    connect(publicKey: Buffer, options?: { reusableSocket?: boolean }): Socket
    announce(topic: Buffer, keyPair: KeyPair): { finished(): Promise<void> }
    unannounce(topic: Buffer, keyPair: KeyPair): Promise<void>
    lookup(topic: Buffer): AsyncIterable<{ peers: { publicKey: Buffer }[] }>
  }
}
