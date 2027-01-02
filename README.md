<img src="https://raw.githubusercontent.com/kazutoyo/petasos/main/docs/logo.png" alt="petasos logo: a hat with wings" width="160">

# petasos

[![npm version](https://img.shields.io/npm/v/petasos)](https://www.npmjs.com/package/petasos)
[![CI](https://github.com/kazutoyo/petasos/actions/workflows/host.yml/badge.svg)](https://github.com/kazutoyo/petasos/actions/workflows/host.yml)
[![Node.js](https://img.shields.io/node/v/petasos)](https://www.npmjs.com/package/petasos)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Documentation](https://kazutoyo.github.io/petasos/) · [日本語](README.ja.md) · [日本語ドキュメント](https://kazutoyo.github.io/petasos/ja/) · [Changelog](CHANGELOG.md) · [Releases](https://github.com/kazutoyo/petasos/releases)

**Check how your React Native app behaves in seconds, without a simulator, an emulator or a phone.** petasos runs your app's real JavaScript in a small command-line program. It opens the app and shows what is on screen, as text and as a screenshot. It can also run your end-to-end tests. It works on a laptop and on a plain Linux machine, so you, a CI job or a coding agent can check a change right after it is made.

![The same seven tests side by side: petasos finishes in 2.14 seconds, an iOS simulator in 71 seconds](https://raw.githubusercontent.com/kazutoyo/petasos/main/docs/comparison.gif)

*Seven tests of the same app on an M2 Max, already built on both sides, petasos with `--optimize`. From a change in the code to the result it takes about 5 seconds. [More about the speed](#speed)*

> [!WARNING]
> **petasos is experimental (alpha).** Commands and settings can still change, and your app may need some work first. Use it next to your tests on devices, not instead of them.

## Why petasos

- **Fast.** Nothing has to boot, and the clock is virtual, so a test does not wait for timers and animations in real time.
- **Runs where simulators do not.** A plain Ubuntu machine with 1 CPU and 2 GB of memory is enough for a small app. It needs no Xcode, Android SDK or GPU.
- **Close to a device.** Rendering, layout and the JavaScript engine (Fabric, Yoga and Hermes) are React Native's own C++ code, not a browser or a mock. A button covered by another view cannot be tapped, just as on a phone.
- **Does not hide what it lacks.** When the app needs a native module or function that petasos does not have, petasos fails and names it.
- **Fits into other tools.** Use it from the command line, from a coding agent, or as the engine of an end-to-end test framework. The first one is [e2e](#end-to-end-tests-with-e2e), whose tests also run on simulators and phones.

| What you want to check | petasos | Simulator, emulator or phone |
|---|---|---|
| Screens, navigation, forms, lists, taps and swipes | Yes, in seconds | Yes, slower |
| What the operating system draws: keyboard, permission dialogs, the exact look of alerts, tab bars and sheets | No | Yes |
| Swift, Kotlin, Objective-C and Java code, purchases, camera, performance | No | Yes |

## Get started

You need:

- **An app** made with Expo or React Native, with its packages installed in `node_modules`. Tested with React Native 0.88 and 0.89, and with Expo SDK 58 and 59
- **Node** 22.23 or later, or 24.8 or later
- **A Mac** with Apple silicon and macOS 14 or later, **or Linux** such as Ubuntu 24.04 (glibc 2.39 or later)

In the directory of the app, first check whether petasos fits. This downloads nothing but the package:

```bash
npm install -D petasos
npx petasos doctor
```

Then set it up and open the app:

```bash
npx petasos init     # downloads the program that runs the app (about 60 MB), writes petasos/ and opens the app once
npx petasos open     # bundles the app, opens it, and shows what is on screen
```

This is what it prints for a new React Native app:

```
What is on the ios screen:

  generic 0,0,402,874
    text 65,230,271,29 "Welcome to React Native"
    text 152,283,97,17 "Version: 0.88.2"
    ...

Screenshot: petasos/build/ios.png
```

`open` bundles the app every time, so it never shows old code. Give it a link to see another screen, or repeat `--fill <target> <value>` and `--tap <target>` in order to inspect an interactive state. It opens iOS on a Mac and Android on Linux, because Apple's fonts only come with macOS. To choose:

```bash
npx petasos open myapp://settings --platform android
npx petasos open --fill 'Email' 'alex@example.com' --tap 'Log in'
npx petasos open --fill 'タスク' '牛乳' --tap '追加'
```

Targets match exact visible accessible text, label, `testID`, or (for `--fill` only) editable input placeholder, and fail if missing or ambiguous. Runner step arguments and caught step errors redact fill values, while app-generated console logs/warnings, screenshots, and shell history can still contain input — use test data. Because `open` runs in the headless host with mocked native modules and `petasos/network.mts`, verify real native behavior, mock fidelity, and visual appearance on a simulator or physical device before shipping.

If the app uses native modules that petasos lacks, `open` names them and ends with an error, until they have [a mock](#native-modules).

<details>
<summary><b>If <code>doctor</code> says that library versions differ</b></summary>

The program that runs the app (the *host*) contains the C++ code of Reanimated, Worklets, Gesture Handler, Nitro Modules, MMKV and Unistyles, in the versions listed in [host.json](host.json). There is one host for Expo SDK 58 and one for SDK 59, and petasos downloads the one that fits your app. For the first three libraries they have the versions that Expo recommended in December 2026.

Some neighboring patch releases of Reanimated, Worklets and Gesture Handler are tested with these hosts, such as an app with Reanimated 4.8.0 on the host with 4.8.1. `doctor` accepts them and prints a note. Any other difference can make the app crash, so `doctor` reports it as a problem.

Do not change versions only for petasos. You can [build a host for your app](CONTRIBUTING.md#build-the-host-yourself) instead, which needs 6 GB of disk space and parts of the Android SDK. A host for another set of versions is added when a real app needs it, so [open an issue](https://github.com/kazutoyo/petasos/issues) if yours does.

</details>

### Answer the app's requests

By default, the app runs offline. You answer them in `petasos/network.mts`. A request without an answer fails, and `open` lists it:

```ts
export function network(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/v1/profile') return Response.json({ name: 'Alex' })
}
```

See [WebSocket and HTTP streaming](adapters/e2e/README.md#websocket-and-http-streaming) to mock server pushes, stream SSE responses or connect to a test server.

## Use it with a coding agent

An agent that works on a Linux machine usually cannot see the app it changes. With petasos it can open the app, read what is on screen, and look at a screenshot. There are two skills: one sets petasos up in an app, the other is for everyday use.

In Claude Code, install them as a plugin:

```
/plugin marketplace add kazutoyo/petasos
/plugin install petasos@petasos
```

Then run `/petasos:setup` in your app. For Codex and other agents, install the skills like this and ask the agent to set petasos up:

```bash
npx skills add kazutoyo/petasos -y
```

The setup also offers to add a few lines to your `AGENTS.md` or `CLAUDE.md`. We recommend them. An agent only reads a skill when it seems to fit the task, but it always reads these files:

```md
## Check the app with petasos

After a change to a screen or a flow, run `npx petasos open`, or `npx petasos open myapp://path` for another screen. Read what it prints and look at the screenshot in `petasos/build/` before you say that it is done. It is not a device: say so when you report the result.
```

The skills also cover filling in native modules from their source, and tell the agent not to invent what native code answers. Review those answers yourself, because a wrong one can hide a problem.

### Verify controls at different text sizes

With petasos 0.6.0 or later, check a control by testID on a small screen at normal and double text size.

```bash
npx petasos verify --device iphone-se --font-scale 1,2 --reachable id:submit
```

Use `pixel-9` on Linux for Android font metrics.

### Explore a running app

Try [Pressing, the record shop demo](https://github.com/kazutoyo/petasos/tree/main/example/pressing) to scroll to a record, tap it and inspect the bag diff.

Run `npx petasos serve` in the app directory. It prints the first semantic tree and keeps the app running in that terminal. In another terminal in the same directory, use the refs shown for your app.

```bash
npx petasos snapshot -i
npx petasos fill @e1 me@example.com
npx petasos fill @e2 demo-password
npx petasos key Enter
npx petasos keyboard dismiss
npx petasos press @e3
npx petasos advance 900
npx petasos swipe 200 650 200 250 --duration 250
npx petasos back
npx petasos screenshot login.png
npx petasos diff snapshot
npx petasos snapshot --json
npx petasos close
```

Use `npx petasos diff snapshot` to see removed (`-`) and added (`+`) lines since the last `serve`, explicit `snapshot` or `diff snapshot`. Automatic snapshots after actions leave the baseline intact. Add `-i` to compare controls on both screens or `--json` for a `changes` array with `type` and `line`.

Each action prints the updated tree. Add `-i` for controls only (including disabled controls) or `--json` for structured output. `tap` is an alias for `press`. Virtual time pauses between commands. Actions advance it by 32 ms after input. Use `advance` for timers and transitions (0–60000 ms per call).

`swipe` uses logical coordinates inside the viewport, with a duration of 1–5000 ms (300 ms by default). `back` performs the platform back action and fails when there is nowhere to go. `keyboard dismiss` closes the software keyboard, and `key Enter` or `key Backspace` sends that key to the focused input.

`npx petasos screenshot [path.png]` saves a PNG without advancing virtual time or changing the diff baseline. The default session writes `petasos/build/session.png`. Named sessions use separate filenames. A relative path starts from the directory where the command runs. In sessions, secure text entries are masked in screenshots, while ordinary visible text still appears.

Refs belong to one session. Read the latest tree after navigation or label changes. Use `serve --session alpha` and append `--session alpha` to commands to run independent sessions. After editing code, run `reload --session alpha` and wait for the new snapshot. See the [session guide](docs/session-lifecycle.md). Sessions run locally over a Unix socket and take no automatic screenshots.

For a single run with a screenshot, use `npx petasos open --semantic` or `npx petasos open -i`. Add `--json` to get the tree in `semanticTree.nodes`. Single runs have no refs.

```bash
npx petasos find --role textbox --name Email
npx petasos fill --id email me@example.com
npx petasos fill Password demo-password
npx petasos wait --id login --enabled
npx petasos press "Log in" --diff
npx petasos wait "Cart: 0" --timeout 3000
npx petasos scroll --id list until "Item 300" --diff
```

Selectors match a ref, exact label, `--id` (testID), or `--role` with an optional `--name`. Ambiguous matches fail.

`wait` advances virtual time until a match appears (default timeout 5000 ms). Use `--hidden` for disappearance or `--enabled` for enablement. `wait --idle` checks for 256 ms of unchanged semantic snapshots with no tracked animations, delayed jobs, or network activity. For pending timers or network requests, wait for the expected UI element.

Scroll up, down, left or right in a container or the viewport. `until` searches down for up to 100 gestures. Add `--diff` to compare just the screen before and after one action. Make this the default with `serve --output diff`. Explicit `snapshot` still returns the full screen.

[Flows](https://github.com/kazutoyo/petasos/blob/main/docs/session-flows.md) · [Diagnostics](https://github.com/kazutoyo/petasos/blob/main/docs/session-diagnostics.md) · [Clock](https://github.com/kazutoyo/petasos/blob/main/docs/session-clock.md) · [MCP](https://github.com/kazutoyo/petasos/blob/main/docs/session-mcp.md)

## End-to-end tests with e2e

This is optional. [e2e](https://github.com/e2e-inc/e2e) is a test framework that runs the same tests on simulators and phones. petasos can be its engine: install e2e, and add a target to `e2e.config.ts`.

```bash
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1
```

```ts
import { petasos } from 'petasos/e2e'

export default {
  tests: 'e2e/*.e2e.ts',
  targets: [
    { name: 'petasos', engine: petasos(), app: { linkBase: 'myapp://' } },
    // your targets for simulators and phones stay as they are
  ],
}
```

```bash
npx e2e run --target petasos
```

e2e then bundles the app and runs the tests with petasos. `app.screenshot('01-empty')` saves readable Unicode filenames such as `01-empty.png` (avoiding path traversal and collisions, with UUID fallback when unlabeled). The answers in `petasos/network.mts` only work in petasos. To run the same tests on a device, the app needs a test server that answers alike. [petasos for e2e](adapters/e2e/README.md) explains the options, screenshots, videos, and comparing a run with a device.

e2e sends anonymous usage data after a run. `E2E_TELEMETRY_DISABLED=1` turns that off.

## Run it in CI or in the cloud

Use it to run the app on every pull request and find a broken change before it is merged. It needs no simulator, so an ordinary Linux job is enough. What it finds depends on the command:

| Command | What it finds |
|---|---|
| `npx petasos open` | A change or a library update that keeps the app from starting, or makes it use native code without a mock |
| `npx e2e run --target petasos` | The same, and steps or screens in your tests that no longer work as expected |

`open` does not know what should be on screen, so it only checks that the app starts. To check flows such as signing in, use [e2e tests](#end-to-end-tests-with-e2e).

Commit `petasos/`, `package.json` and the lockfile. The rest is an ordinary Linux job, for example on GitHub Actions:

```yaml
jobs:
  petasos:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npx petasos open   # with tests: npx e2e run --target petasos
```

For a cloud environment of a coding agent, use Ubuntu 24.04 and put this in its setup script, while it can still reach npm and GitHub:

```bash
npm ci && npx petasos fetch   # keeps the host in ~/.cache/petasos
```

After that, `open` and the tests need no network. Our CI installs petasos in a new React Native app, opens it and tests it offline in a plain Ubuntu container with 1 CPU and 2 GB of memory. A large app needs more: compiling a bundle of 37 MB took 1.7 GB. In a Claude Code cloud session (4 CPUs, 15 GB), the same kind of app worked with these steps and no other setup: `init` took 11 seconds with the download of the host, and `open` took 2.

## Native modules

petasos runs JavaScript and C++. It cannot run Swift, Objective-C, Kotlin or Java, so a native module written in those needs a *mock*: a small piece of JavaScript that answers in its place.

| Your app uses | What you do |
|---|---|
| Reanimated, Worklets, Gesture Handler, Nitro Modules, MMKV, Unistyles | Nothing, if `doctor` accepts the versions. Their own C++ code runs |
| A module in the list below | Usually nothing. petasos automatically loads only the runtime modules matching your app's `package.json` (override with `--modules <spec>` or `PETASOS_MODULES`, e.g. `core`, `all`, `expo,screens`, `-expo-ui`) |
| Another module, or your own | Add a mock for the functions that the app uses |

<details>
<summary><b>Modules with a mock</b></summary>

- **Expo:** Apple Authentication, Application, Asset, Audio, Background Fetch, Background Task, Battery, Blur, Brightness, Calendar, Cellular, Clipboard, Constants, Contacts, Crypto, Device, Document Picker, Fetch, File System, Font, Haptics, Image, Image Picker, Intent Launcher, Keep Awake, Linear Gradient, Linking, Localization, Location, Media Library, Navigation Bar, Network, Notifications, Print, Router with native stacks and tabs, Screen Capture, Screen Orientation, Secure Store, Sensors, Sharing, Speech, Splash Screen, SQLite (async subset), Status Bar, Store Review, Symbols, System UI, Task Manager, Tracking Transparency, UI, Updates, Video, Web Browser
- **Community:** AsyncStorage, DateTimePicker, Device Info, Edge to Edge, Keyboard Controller, Lottie, NetInfo, Pager View, Safe Area Context, Screens, SVG
- **React Native Firebase:** App, Analytics, Auth, Crashlytics, Messaging, Remote Config

React Native Skia 2.14 supports on-screen circles with solid fills, strokes, group opacity and Reanimated shared values. Hosts with native circle drawing also support normal blur masks. Older hosts draw the same geometry as paths and report omitted masks. Runtime effect compilation returns `null` so apps can use their fallback. This subset does not implement custom shaders, image factories, fonts or snapshots.

Not there yet, among others: Camera, Maps, Stripe and WebView.

Expo SQLite uses sql.js inside Hermes for async SQL execution, prepared statements, queries and transactions on a shared connection. Named databases are saved to virtual device storage when the last connection closes. Call `closeAsync()` before restarting to preserve writes. In-memory databases are private to each connection. Sync methods, exclusive connections, change listeners, extensions and encryption are unsupported.

There is no hardware and no user data behind these mocks. A camera, a position, contacts or photos are reported as missing when the app uses them, also with the permission. The network is always a Wi-Fi connection.

Lottie follows the virtual clock and sends `onAnimationLoaded`, `onAnimationFailure` and `onAnimationFinish` with `isCancelled`; the `play`, `pause`, `resume` and `reset` commands work, including `play(-1, -1)` and reversed frame ranges. It draws object JSON sources with shape layers, groups, paths, ellipses, rectangles, transforms, keyframes, solid layers and embedded images. Gradients, trim paths, merge paths, repeaters, masks, track mattes, text, precompositions, external images and `.lottie` archives are not reproduced. When an animation uses one, the report names it without failing the test.

Of Expo UI, the universal components work: `Text`, `Button`, `Switch`, `Checkbox`, `Slider`, `Picker`, `TextInput`, `List`, `ScrollView`, `BottomSheet` and others. They behave like the native ones, but only look similar. The sizes of the common ones were compared with a Pixel 9 emulator and an iPhone 17 simulator.

`Alert.alert()` and the date picker open as on a phone, and a test taps their buttons like any other. Alerts with a text field, the Material design of the date picker and the text input of the Android clock are missing.

Audio and video play without sound or picture. A permission request is refused, unless an e2e test [grants it or answers the dialog](adapters/e2e/README.md#permissions).

</details>

`init` drafts those that the first screen lacks in `petasos/mocks.js`, from the native source. `npx petasos draft . MyScanner` prints a draft of any other. Each function is a comment, and you or a coding agent fill in the answers of those that the app uses:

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

When the app calls a function without an answer, petasos fails and names it. The [skill](skills/petasos/SKILL.md#write-a-mock) describes mocks in detail, also if you work without an agent.

## How far you can trust it

**When a screen opens or a test passes,** the JavaScript and layout work, and in a test also the touch handling. It does not say that:

- the answers in the mocks and in `network.mts` match the real ones. petasos cannot notice a wrong answer
- the app behaves the same with an optional module. When it can go on without a module that petasos lacks, petasos does not fail
- everything looks right. Some drawing, such as text in SVG, is missing without a failure. Look at the screenshots
- your native code works, or that the release build starts on a phone

petasos uses one fixed version of React Native's C++ code, and not the version of your app. It comes from the main branch in December 2026, because the code for screenshots, text layout and text fields that petasos builds on was not in a release yet (0.89.1 was the latest).

We ran seven tests of e2e's podcast app here and on devices, and compared the names, texts, states and positions of what was on screen after each of the 42 steps. 41 steps matched on an iPhone 17 simulator and 40 on a Pixel 9 emulator, with up to 12 points of difference in position allowed. We had corrected petasos with this same app before, so expect more differences in another one. Five tests of one large production app also run, but were not compared with a device yet. [RFC 0001](docs/rfcs/0001-headless-host.md#known-differences-from-a-device) lists the known differences. For example, pinch gestures and pull to refresh do not work.

### Speed

The recording shows those seven tests with petasos' `--optimize`. Without that option, which is the default, they take 2.6 seconds. From a change in the code to the result of the tests it is about 5 seconds for one platform: 1.4 for bundling, 1.0 for compiling and 2.6 for the tests. The first time, bundling takes 5.8. [All measurements](docs/rfcs/0001-headless-host.md#measurements)

## How it compares

- **Detox and Maestro** drive the whole app with its native code on a simulator or a phone. Their tests do not run on petasos today. You can keep them, and use petasos next to them for quick answers while you change the app.
- **Jest with React Native Testing Library** renders components with native parts mocked and without layout. petasos runs the whole app with real layout, scrolling and touches.

## Learn more

- [Documentation](https://kazutoyo.github.io/petasos/) ([日本語](https://kazutoyo.github.io/petasos/ja/), [`llms.txt`](https://kazutoyo.github.io/petasos/llms.txt)): guides, CLI reference, e2e adapter options, and mock contracts
- [RFC 0001](docs/rfcs/0001-headless-host.md): the design, the alternatives considered, measurements and known differences from a device
- [Roadmap](docs/roadmap.md): what comes next
- [CONTRIBUTING.md](CONTRIBUTING.md): work on petasos, or build the host yourself
- [Issues](https://github.com/kazutoyo/petasos/issues): if your app does not work, please tell us, without private details of the app
- [Security](SECURITY.md): how to report a vulnerability, and how the package is built and published

The name comes from the petasos, the winged hat of the Greek god Hermes.

## License

[MIT](LICENSE). Parts follow code from other projects, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The recording shows the [podcast demo app](https://github.com/e2e-inc/e2e-react-native) of e2e (MIT).
