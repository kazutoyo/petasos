export type Network = 'device' | 'none' | ((request: Request) => Response | undefined | Promise<Response | undefined>)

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
