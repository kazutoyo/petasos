import { petasos } from '../index.ts'

// 60 x 40 red PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAAATUlEQVR4nO3OAQkAMBDEsPNv+iejHRQiILvtO/ygtBg/KC3GD0qL8YPSYvygtBg/KC3GD0qL8YPSYvygtBg/KC3GD0qL8YPSYvygtNgDHypXKIKLo1cAAAAASUVORK5CYII=',
  'base64',
)

export default {
  tests: 'canary.test.ts',
  targets: (['ios', 'android'] as const).map(platform => ({
    name: platform,
    engine: petasos({
      platform,
      appKey: 'canary',
      bundle: new URL(`../../../.rn/private/react-native-fantom/petasos-${platform}/app.hbc`, import.meta.url).pathname,
      network(request) {
        if (request.url !== 'https://example.test/canary.png') return
        return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
      },
    }),
  })),
}
