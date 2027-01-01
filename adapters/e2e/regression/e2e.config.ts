import { join } from 'node:path'
import { petasos } from '../index.ts'

const libraries = process.env.REGRESSION_LIBRARIES === '1'

export default {
  tests: libraries ? 'libraries.e2e.ts' : 'cases.e2e.ts',
  targets: (['ios', 'android'] as const).map(platform => ({
    name: platform,
    engine: petasos({
      platform, appKey: libraries ? 'main' : 'regression',
      // Let Pressability release its 130ms pressed state after a short tap.
      screenshotDelayMs: 100,
      // Reference phone: iPhone 16 Pro, iOS 18.6, English keyboard with password accessory.
      device: platform === 'ios' ? { keyboardHeight: 336 } : undefined,
      bundle: join(process.env.REGRESSION_DIR!, platform + '.hbc'),
      tester: process.env.PETASOS_TESTER,
    }),
  })),
}
