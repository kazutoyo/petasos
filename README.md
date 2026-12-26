<img src="docs/logo.png" alt="petasos logo: a hat with wings" width="160">

# petasos

[日本語](README.ja.md)

petasos runs end-to-end tests for React Native apps without a simulator, an emulator or a phone.

It loads your app's JavaScript bundle into a small command-line host built from React Native's own C++ code. The app runs on the real Hermes engine, the real Fabric renderer and real Yoga layout. Tests tap, type and scroll through React Native's own hit testing and events, so a button covered by another view cannot be tapped, just as on a device.

It has two goals, in this order:

1. **Same behavior as a device.** A test that passes here should pass on a phone, and a broken app should fail here too.
2. **Speed.** The clock is virtual, so a test never waits for a timer or an animation in real time. The 25-step sample below takes about 0.4 seconds.

![The sample app, step by step](docs/flow.png)

The name comes from the petasos, the winged hat of the Greek god Hermes.

## Status

This is an early experiment. It runs the sample app in this repository. It does not run most real apps yet, because native modules written in Kotlin or Swift need a stand-in. Stand-ins for Expo modules are being built now.

The plan is to use petasos as an engine for the [e2e](https://github.com/e2e-inc/e2e) test framework. The step format below is temporary.

petasos does not replace testing on devices. It does not reproduce UI drawn by the operating system, such as Liquid Glass.

## Try it

You need macOS, the Android SDK (platform 37, NDK 28.2, CMake 3.30.5), Node 22.23 or later and about 6 GB of free disk space. The first build took about 6 minutes on an M2 Max.

```bash
scripts/setup.sh                  # fetches a pinned React Native into .rn/ and builds the host
scripts/test.sh                   # runs example/flow.mjs against example/App.js
scripts/test.sh --shots=/tmp/out  # also saves a PNG after every step
```

A test is a list of steps:

```js
export default [
  ['launch', [411.43, 923.43, 2.625]], // width dp, height dp, pixel ratio
  ['tapOn', {id: 'email'}],
  ['inputText', 'me@example.com'],
  ['tapOn', {id: 'login'}],
  ['assertVisible', {text: 'Cart: 0'}],
];
```

## Learn more

- [RFC 0001: A headless host based on Fantom](docs/rfcs/0001-headless-host.md) covers the design, the alternatives considered, the measurements and the known differences from a device.
