export type Network = 'device' | 'none' | ((request: Request) => Response | undefined | Promise<Response | undefined>)

type Message = {
  id: number, method: string, url: string, headers: [string, string][], body: string | null, redirect?: 'manual', streaming?: 'bytes' | 'text'
}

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

// Answers the app's requests: from the test, from the real network, or not at all.
export async function answer(network: Network, message: Message, signal: AbortSignal): Promise<{ id: number, error?: string, source?: ReadableStream<Uint8Array>, [key: string]: unknown }> {
  const { id, method, url, headers, body, redirect } = message
  const failed = { id, error: `Network request failed: ${method} ${url}` }
  try {
    // iOS NetInfo checks reachability in JS. Let a test override its default probe.
    const probe = method === 'HEAD' && url === 'https://clients3.google.com/generate_204'
    const fallback = probe ? {id, url, status: 204, statusText: 'No Content', headers: [], body: null, delay: 0} : failed
    if (network === 'none') return fallback
    let payload = body == null ? null : Buffer.from(body, 'base64')
    const mode = network === 'device' ? 'manual' : redirect
    let request = new Request(url, { method, headers, redirect: mode, signal, body: payload })
    for (let hops = 0; hops <= 20; hops++) {
      signal.throwIfAborted()
      if (network === 'device' && !/^https?:/i.test(request.url)) return failed
      const response = await (network === 'device' ? fetch(request) : network(request))
      if (!response) return fallback
      const location = response.headers.get('location')
      if (!redirect && location && [301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel()
        const next = new URL(location, request.url)
        const headers = new Headers(request.headers)
        if (next.origin !== new URL(request.url).origin)
          for (const key of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(key)
        const get = response.status === 303 ? request.method !== 'HEAD' : response.status <= 302 && request.method === 'POST'
        if (get) for (const key of ['content-type', 'content-length', 'content-encoding']) headers.delete(key)
        if (get) payload = null
        request = new Request(next, { method: get ? 'GET' : request.method, headers, signal, redirect: mode, body: payload })
        continue
      }
      const delay = Number(response.headers.get('x-petasos-delay'))
      // Body delivery is a client capability. Even a fixed-length response can arrive slowly.
      const stream = message.streaming ? response.body : null
      return {
        redirectUrl: redirect && location ? new URL(location, request.url).href : undefined,
        id, url: response.url || request.url, status: response.status, statusText: response.statusText,
        headers: [...response.headers].filter(([key]) => key !== 'x-petasos-delay'),
        ...(stream ? {stream: 'start', source: stream} : {
          body: response.body ? Buffer.from(await response.arrayBuffer()).toString('base64') : null,
        }),
        delay: Number.isFinite(delay) && delay > 0 ? delay : 0,
      }
    }
  } catch (error) {
    // A mistake in the test's own handler must not look like a broken connection.
    if (typeof network === 'function') failed.error += `: ${(error as Error).message}`
  }
  return failed
}

// Hand off the body only after the header command has completed. Reads are
// paced by delivery, and an abort also releases a blocked mock stream.
export function streams(deliver: (event: object) => Promise<unknown>, failed: (error: Error) => void) {
  const readers = new Map<number, {reader: ReadableStreamDefaultReader<Uint8Array>, text: boolean, started: boolean}>()
  function cancel(id: number) {
    const reader = readers.get(id)?.reader
    readers.delete(id)
    if (reader) void reader.cancel().catch(() => {})
  }
  async function pump(id: number, reader: ReadableStreamDefaultReader<Uint8Array>, text: boolean) {
    const decoder = text && new TextDecoder()
    let loaded = 0
    try {
      while (readers.get(id)?.reader === reader) {
        let chunk
        try { chunk = await reader.read() } catch {
          if (readers.has(id)) await deliver({id, stream: 'end', error: 'Stream read failed'})
          return
        }
        if (!readers.has(id)) return
        const {value, done} = chunk
        if (value) loaded += value.byteLength
        const data = decoder ? decoder.decode(value, {stream: !done}) : done ? '' : Buffer.from(value).toString('base64')
        if (data) await deliver({id, stream: 'data', data, loaded})
        if (done) {
          if (readers.has(id)) await deliver({id, stream: 'end'})
          return
        }
      }
    } finally { cancel(id) }
  }
  return {
    register(id: number, body: ReadableStream<Uint8Array>, text: boolean) {
      readers.set(id, {reader: body.getReader(), text, started: false})
    },
    // The runtime may defer headers on its virtual clock, or abort during header delivery.
    ready(id: number) {
      const entry = readers.get(id)
      if (!entry || entry.started) return
      entry.started = true
      void pump(id, entry.reader, entry.text).catch(failed)
    },
    cancel,
    busy() { return readers.size > 0 },
    stop() { for (const id of readers.keys()) cancel(id) },
  }
}
