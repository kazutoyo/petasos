import { mobile } from '@e2e-dev/mobile/engine'

export function deviceTarget(platform: 'ios' | 'android', device: string) {
  return {
    name: 'device-' + platform,
    engine: mobile({ platform, device }),
    app: { bundleId: 'dev.petasos.regression' },
  }
}
