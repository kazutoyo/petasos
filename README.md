<img src="docs/logo.png" alt="petasos logo: a hat with wings" width="160">

# petasos

[日本語](README.ja.md)

**Check how your React Native app behaves in seconds, without a simulator, an emulator or a phone.** petasos runs your app's real JavaScript in a small command-line program. It can run end-to-end tests, or just open the app and take a screenshot. It works on a laptop and on a plain Linux machine, so you, a CI job or a coding agent can check a change right after it is made.

![The same seven tests side by side: petasos finishes in 2.14 seconds, an iOS simulator in 71 seconds](docs/comparison.gif)

*Seven tests of the same app on an M2 Max, already built on both sides, petasos with `--optimize`. From a change in the code to the result it takes about 5 seconds. [More about the speed](#speed)*

> [!WARNING]
> **petasos is experimental (alpha).** Commands and settings can still change, and your app may need some work first. Use it next to your tests on devices, not instead of them.

## Why petasos

- **Fast.** Nothing has to boot, and the clock is virtual, so a test does not wait for timers and animations in real time.
- **Runs where simulators do not.** A plain Ubuntu machine with 1 CPU and 2 GB of memory is enough for a small app. It needs no Xcode, Android SDK or GPU.
- **Close to a device.** Rendering, layout and the JavaScript engine (Fabric, Yoga and Hermes) are React Native's own C++ code, not a browser or a mock. A button covered by another view cannot be tapped, just as on a phone.
- **Does not hide what it lacks.** When the app needs a native module or function that petasos does not have, the test fails and names it.
- **The tests also run on devices.** They are written with [e2e](https://github.com/e2e-inc/e2e), a test framework that can run the same file on a simulator or a phone.

| What you want to check | petasos | Simulator, emulator or phone |
|---|---|---|
| Screens, navigation, forms, lists, taps and swipes | Yes, in seconds | Yes, slower |
| What the operating system draws: keyboard, alerts, permission dialogs, the exact look of tab bars and sheets | No | Yes |
| Swift, Kotlin, Objective-C and Java code, purchases, camera, performance | No | Yes |

## Get started

You need:

- **An app** made with Expo or React Native, with its packages installed in `node_modules`. Tested with React Native 0.86 and 0.88, and with Expo SDK 57 and 58. An Expo app needs no `ios` and `android` directories and no development build
- **Node** 22.23 or later, or 24.8 or later
- **A Mac** with Apple silicon and macOS 14 or later, **or Linux** such as Ubuntu 24.04 (glibc 2.39 or later)

In the directory of the app, first check whether petasos fits. This downloads nothing but the packages:

```bash
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 petasos@alpha
npx petasos doctor
```

Then set it up and run the first test:

```bash
npx petasos init     # downloads the program that runs the app (about 60 MB), writes petasos/ and opens the app once
npx petasos run      # bundles the app and runs the tests in petasos/tests
```

`init` prints what is on the first screen, saves a picture of it, and writes a first test. If the first screen needs native modules that petasos lacks, it names them, and the test fails until they are [filled in](#native-modules). Later screens may need more, and a test that opens them says so.

`run` bundles the app every time, so it never tests old code. It tests both platforms on a Mac, and only Android on Linux, because Apple's fonts only come with macOS. To choose:

```bash
npx petasos run --target ios petasos/tests/opens.e2e.ts
```

e2e sends anonymous usage data after a run. `E2E_TELEMETRY_DISABLED=1` turns that off.

<details>
<summary><b>If <code>doctor</code> says that library versions differ</b></summary>

The program that runs the app (the *host*) contains the C++ code of Reanimated, Worklets, Gesture Handler, Nitro Modules, MMKV and Unistyles, in the versions listed in [host.json](host.json). For the first three these are the versions that Expo SDK 58 recommended in December 2026.

Do not change versions only for petasos. You can [build a host for your app](CONTRIBUTING.md#build-the-host-yourself) instead, which needs 6 GB of disk space and parts of the Android SDK. More sets of versions to download are [planned](docs/roadmap.md).

</details>

## Write tests

```ts
import { test, expect } from 'e2e'

test('sign in', async ({ app, screen }) => {
  await app.open()
  await screen.getByTestId('email').fill('me@example.com')
  await screen.getByTestId('password').fill('hunter2')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
  await app.screenshot('signed in') // `run` prints where the PNG is
})
```

In the setup that `init` writes, the app's requests never reach a server. You answer them in `petasos/network.ts`. A request without an answer fails, and the log names it:

```ts
export function network(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/v1/login') return Response.json({ name: 'Alex' })
}
```

These answers only work in petasos. To run the same test on a device, the app needs a test server that answers alike.

[engine/README.md](engine/README.md) explains the settings, links into the app, videos, and comparing a run with a device.

## Use it with a coding agent

An agent that works on a Linux machine usually cannot see the app it changes. With petasos it can run the app, read what failed, and look at a screenshot. There is a skill for Claude Code, Codex and other agents:

```bash
npx skills add kazutoyo/petasos -y
```

Then ask, for example, "add petasos to the package.json of this app and set it up". To have every change checked, add a line to `AGENTS.md` or `CLAUDE.md`:

```md
After a change to a screen or a flow, run `npx petasos run` and look at a screenshot before you say that it is done.
```

When a change breaks a test, this is what the agent gets:

```
 FAIL  |ios| tests/opens.e2e.ts > the app opens
ASSERTION_FAILED: expect.toBeVisible failed
locator: getByText("Welcome to React Native").first()
expected: visible
observed: no node (match count 0)
 ❯ tests/opens.e2e.ts:5:3
 ❯ trace .e2e/results/opens-the-app-opens-f17c82dd6a5c5183/trace.md
```

The skill also covers writing tests and filling in native modules from their source. It tells the agent not to invent what native code answers. Review those answers yourself, because an agent that writes both the answer and the test can make a wrong one pass.

## Run it in CI or in the cloud

Commit `petasos/`, `package.json` and the lockfile. The rest is an ordinary Linux job, for example on GitHub Actions:

```yaml
jobs:
  petasos:
    runs-on: ubuntu-24.04
    env:
      E2E_TELEMETRY_DISABLED: 1
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npx petasos run
```

For a cloud environment of a coding agent, use Ubuntu 24.04 and put this in its setup script, while it can still reach npm and GitHub:

```bash
npm ci && npx petasos fetch   # keeps the host in ~/.cache/petasos
```

After that, bundling and testing need no network. Our CI installs petasos in a new React Native app and tests it offline in a plain Ubuntu container with 1 CPU and 2 GB of memory. A large app needs more: compiling a bundle of 37 MB took 1.7 GB. We have not tried a hosted agent environment yet.

## Native modules

petasos runs JavaScript and C++. It cannot run Swift, Objective-C, Kotlin or Java, so a native module written in those needs a *stand-in*: a small piece of JavaScript that answers in its place.

| Your app uses | What you do |
|---|---|
| Reanimated, Worklets, Gesture Handler, Nitro Modules, MMKV, Unistyles | Nothing, if `doctor` accepts the versions. Their own C++ code runs |
| A module in the list below | Usually nothing. petasos has a stand-in for common use, not for every function |
| Another module, or your own | Add a stand-in for the functions that the app uses |

<details>
<summary><b>Modules with a stand-in</b></summary>

- **Expo:** Application, Asset, Audio, Blur, Clipboard, Constants, Crypto, Device, Fetch, Font, Haptics, Image, Image Picker (permissions only), Linear Gradient, Linking, Notifications, Router with native stacks and tabs, Splash Screen, Status Bar, Store Review, Tracking Transparency, Video, Web Browser. File System only knows its directories
- **Community:** Device Info, Edge to Edge, Keyboard Controller, Pager View, Safe Area Context, Screens, SVG
- **React Native Firebase:** App, Analytics, Auth, Crashlytics, Messaging, Remote Config

Not there yet, among others: AsyncStorage, Secure Store and SQLite.

Audio and video play without sound or picture. Permission requests are refused, because nobody is there to accept them.

</details>

`init` drafts those that the first screen lacks in `petasos/stand-ins.js`, from the native source. `npx petasos draft . MyScanner` prints a draft of any other. Each function is a comment, and you or a coding agent fill in the answers of those that the app uses:

```js
// A module from requireNativeModule('MyScanner')
__petasos.expoModule('MyScanner', {
  isAvailable: () => false, // from source: ios/MyScanner.swift:42
})

// A module from NativeModules or TurboModuleRegistry
__petasos.modules.MySettings = {
  getConstants: () => ({ theme: 'light' }), // from source: MySettings.kt:18
}
```

A function without an answer fails the test and names itself. The [skill](skills/petasos/SKILL.md#write-a-stand-in) describes stand-ins in detail, also if you work without an agent.

## How far you can trust it

**A passing test** says that the JavaScript, layout and touch handling work. It does not say that:

- the answers in the stand-ins and in `network.ts` match the real ones. petasos cannot notice a wrong answer
- the app behaves the same with an optional module. When it can go on without a module that petasos lacks, the test does not fail
- everything looks right. Some drawing, such as text in SVG, is missing without a failure. Look at the screenshots
- your native code works, or that the release build starts on a phone

petasos uses one fixed version of React Native's C++ code, from the main branch in December 2026, and not the version of your app.

We ran seven tests of e2e's podcast app here and on devices, and compared the names, texts, states and positions of what was on screen after each of the 42 steps. 41 steps matched on an iPhone 17 simulator and 40 on a Pixel 9 emulator, with up to 12 points of difference in position allowed. We had corrected petasos with this same app before, so expect more differences in another one. Five tests of one large production app also run, but were not compared with a device yet. [RFC 0001](docs/rfcs/0001-headless-host.md#known-differences-from-a-device) lists the known differences. For example, pinch gestures and pull to refresh do not work.

### Speed

The recording shows those seven tests with petasos' `--optimize`. Without that option, which is the default, they take 2.6 seconds. From a change in the code to the result it is about 5 seconds for one platform: 1.4 for bundling, 1.0 for compiling and 2.6 for the tests. The first time, bundling takes 5.8. [All measurements](docs/rfcs/0001-headless-host.md#measurements)

## How it compares

- **Detox and Maestro** drive the whole app with its native code on a simulator or a phone. Their tests do not run here, so you would write the flows that you want quick answers for with e2e, and keep the others.
- **Jest with React Native Testing Library** renders components with native parts mocked and without layout. petasos runs the whole app with real layout, scrolling and touches.

## Learn more

- [RFC 0001](docs/rfcs/0001-headless-host.md): the design, the alternatives considered, measurements and known differences from a device
- [Roadmap](docs/roadmap.md): what comes next
- [CONTRIBUTING.md](CONTRIBUTING.md): work on petasos, or build the host yourself
- [Issues](https://github.com/kazutoyo/petasos/issues): if your app does not work, please tell us, without private details of the app

The name comes from the petasos, the winged hat of the Greek god Hermes.

## License

[MIT](LICENSE). Parts follow code from other projects, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The recording shows the [podcast demo app](https://github.com/e2e-inc/e2e-react-native) of e2e (MIT).
