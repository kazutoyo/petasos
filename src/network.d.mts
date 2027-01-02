export type Network = 'device' | 'none' | ((request: Request) => Response | undefined | Promise<Response | undefined>)

type Message = {
  id: number, method: string, url: string, headers: [string, string][], body: string | null, redirect?: 'manual', streaming?: 'bytes' | 'text'
}

export function answer(network: Network, message: Message, signal: AbortSignal): Promise<{ id: number, error?: string, source?: ReadableStream<Uint8Array>, [key: string]: unknown }>

export type SocketMode = 'none' | 'device' | ((connection: {
  url: string
  protocols: string[]
  headers: Record<string, string>
  accept(protocol?: string): void
  send(data: string | Uint8Array, options?: { delay?: number }): void
  close(code?: number, reason?: string): void
  fail(message?: string): void
  onMessage(handler: (data: string | Uint8Array) => void): void
  onClose(handler: () => void): void
}) => void | Promise<void>)
export function streams(deliver: (event: object) => Promise<unknown>, failed: (error: Error) => void): {
  ready(id: number): void
  register(id: number, body: ReadableStream<Uint8Array>, text: boolean): void
  cancel(id: number): void
  busy(): boolean
  stop(): void
}
