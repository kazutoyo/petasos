// Answers the app's requests: from the test, from the real network, or not at all. The types are in network.d.mts.
export async function answer(network, message, signal) {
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
    if (typeof network === 'function') failed.error += `: ${error.message}`
  }
  return failed
}
