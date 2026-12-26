import { petasos } from '../index.ts'

const bundle = (platform: 'ios' | 'android') => new URL(`../../../.rn/private/react-native-fantom/petasos-${platform}/app.hbc`, import.meta.url).pathname

export default {
  tests: '*.e2e.ts',
  targets: [
    { name: 'ios', engine: petasos({ platform: 'ios', bundle: bundle('ios') }) },
    { name: 'android', engine: petasos({ platform: 'android', bundle: bundle('android') }) },
  ],
}
