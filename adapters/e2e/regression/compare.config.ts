import regression from './e2e.config.ts'
import { deviceTarget } from './native/target.ts'

const { REGRESSION_PLATFORM: platform, E2E_DEVICE: device } = process.env
if ((platform !== 'ios' && platform !== 'android') || !device?.trim()) {
  throw Error('Choose ios or android and set E2E_DEVICE to a connected device name')
}

export default {
  tests: regression.tests,
  targets: [
    ...regression.targets.filter(target => target.name === platform),
    deviceTarget(platform, device),
  ],
}
