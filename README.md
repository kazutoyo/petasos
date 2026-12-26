<img src="docs/logo.png" alt="petasos logo: a hat with wings" width="160">

# petasos

[日本語](README.ja.md)

petasos runs end-to-end tests for React Native apps without a simulator, an emulator or a phone.

It loads your app's JavaScript bundle into a small command-line host built from React Native's own C++ code. The app runs on the real Hermes engine, the real Fabric renderer and real Yoga layout. Tests tap, type and scroll through React Native's own hit testing and events, so a button covered by another view cannot be tapped, just as on a device.

It has two goals, in this order:

1. **Same behavior as a device.** A test that passes here should pass on a phone, and a broken app should fail here too.
2. **Speed.** The clock is virtual, so a test never waits for a timer or an animation in real time. The four end-to-end tests of the sample app take about 1 second here and about 25 seconds on an Android emulator.

![The sample app, step by step](docs/flow.png)

The name comes from the petasos, the winged hat of the Greek god Hermes.

## Status

This is an early experiment, for iOS and Android apps on macOS, and for Android apps on Linux.

- It runs the sample app in this repository, and five end-to-end tests of one large production app built with Expo Router, Reanimated, Gesture Handler and Nitro Modules.
- Your app may still need work. Native modules written in Kotlin, Swift or Objective-C need a stand-in in JavaScript. petasos has them for common Expo and community modules, and you can add your own.
- petasos does not replace testing on devices. UI drawn by the operating system is either an approximation, such as tab bars and sheets, or missing, such as the keyboard, alerts and permission dialogs.

## Try it

You need Node 22.23 or later, and macOS 14 or later on Apple silicon or Linux with glibc 2.39 or later, such as Ubuntu 24.04.

```bash
scripts/setup.sh                  # downloads the compiled host into .rn/, about 60 MB at most
scripts/test.sh                   # runs example/flow.mjs against example/App.js
scripts/test.sh --shots=/tmp/out  # also saves a PNG after every step
```

On Linux, use Android settings: iOS settings need fonts that only come with macOS. There is also a `Dockerfile`.

The downloaded host contains the C++ code of fixed versions of Reanimated, Worklets, Gesture Handler, Nitro Modules, MMKV and Unistyles, listed in [prebuilt/package.json](prebuilt/package.json). `scripts/build-native.sh <app directory>` says whether they fit your app. If they do not, build your own host.

### Build the host yourself

This needs JDK 17 or later, about 6 GB of free disk space and some parts of the Android SDK. It took about 6 minutes on an M2 Max. Install the parts with the SDK's command-line tools ("Android SDK Command-line Tools" in Android Studio's SDK Manager):

```bash
"${ANDROID_HOME:-$HOME/Library/Android/sdk}/cmdline-tools/latest/bin/sdkmanager" 'platforms;android-37.0' 'ndk;28.2.13676358' 'cmake;3.30.5'
scripts/setup.sh --build                    # fetches a pinned React Native into .rn/ and builds the host
scripts/build-native.sh <app directory>     # adds the C++ code of your app's packages
```

On Linux, `docker build --build-arg SETUP=--build -t petasos .` does the first two steps without an Android SDK. The image takes 4.2 GB.

## Write tests

Tests are written with the [e2e](https://github.com/e2e-inc/e2e) framework. The same file can also run on a simulator or a phone.

```ts
import { test, expect } from 'e2e'

test('sign in', async ({ screen }) => {
  await screen.getByTestId('email').fill('me@example.com')
  await screen.getByTestId('password').fill('hunter2')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
})
```

[engine/README.md](engine/README.md) explains how to set it up for your app, answer network requests and record videos.

There is also a skill for coding agents such as Claude Code and Codex. It sets petasos up in an app, runs tests and fixes failures:

```bash
npx skills add kazutoyo/petasos
```

## Learn more

- [RFC 0001: A headless host based on Fantom](docs/rfcs/0001-headless-host.md) covers the design, the alternatives considered, the measurements and the known differences from a device.
- The [roadmap](docs/roadmap.md) says what comes next.

## License

[MIT](LICENSE). Parts follow code from other projects, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
