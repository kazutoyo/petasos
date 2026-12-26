export type Network = 'device' | 'none' | ((request: Request) => Response | undefined | Promise<Response | undefined>)

type Message = {
  id: number, method: string, url: string, headers: [string, string][], body: string | null, redirect?: 'manual'
}

export async function answer(network: Network, message: Message, signal: AbortSignal) {
  const { id, method, url, headers, body, redirect } = message
  const failed = { id, error: `Network request failed: ${method} ${url}` }
  try {
    if (network === 'none') return failed
    let payload = body == null ? null : Buffer.from(body, 'base64')
    const mode = network === 'device' ? 'manual' : redirect
    let request = new Request(url, { method, headers, redirect: mode, signal, body: payload })
    for (let hops = 0; hops <= 20; hops++) {
      signal.throwIfAborted()
      if (network === 'device' && !/^https?:/i.test(request.url)) return failed
      const response = await (network === 'device' ? fetch(request) : network(request))
      if (!response) return failed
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
      return {
        redirectUrl: redirect && location ? new URL(location, request.url).href : undefined,
        id, url: response.url || request.url, status: response.status, statusText: response.statusText,
        headers: [...response.headers].filter(([key]) => key !== 'x-petasos-delay'),
        body: response.body ? Buffer.from(await response.arrayBuffer()).toString('base64') : null,
        delay: Number.isFinite(delay) && delay > 0 ? delay : 0,
      }
    }
  } catch (error) {
    // A mistake in the test's own handler must not look like a broken connection.
    if (typeof network === 'function') failed.error += `: ${(error as Error).message}`
  }
  return failed
}
