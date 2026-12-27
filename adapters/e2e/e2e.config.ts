import { petasos } from './index.ts'

export default {
  tests: 'test/**/*.e2e.ts',
  targets: [{
    name: 'fake',
    engine: petasos({
      platform: 'ios', bundle: 'fake.bundle', tester: './test/host.mjs',
      env: { RECORD: process.env.RECORD! },
    }),
    app: { bundleId: 'com.example.fake', permissions: { camera: 'deny' } },
  }],
}
