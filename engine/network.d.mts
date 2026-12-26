export type Network = 'device' | 'none' | ((request: Request) => Response | undefined | Promise<Response | undefined>)

type Message = {
  id: number, method: string, url: string, headers: [string, string][], body: string | null, redirect?: 'manual'
}

export function answer(network: Network, message: Message, signal: AbortSignal): Promise<{ id: number, error?: string, [key: string]: unknown }>
