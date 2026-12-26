import { petasos } from '../index.ts'

export default {
  tests: 'network.test.ts',
  targets: (['ios', 'android'] as const).map(platform => {
    let calls = 0
    return { name: platform, engine: petasos({
      platform, appKey: 'network',
      bundle: new URL(`../../../.rn/private/react-native-fantom/petasos-${platform}/app.hbc`, import.meta.url).pathname,
      network(request) {
        if (request.url !== 'https://example.test/items') return
        const headers = { 'x-petasos-delay': '1500' }
        return ++calls === 1 ? new Response(null, { status: 503, headers }) : Response.json(['Apple', 'Pear'], { headers })
      },
    }) }
  }),
}
