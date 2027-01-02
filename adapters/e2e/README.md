# petasos for e2e

petasos can be the engine of [e2e](https://github.com/e2e-inc/e2e), a test framework that also runs tests on simulators, emulators and phones. You keep your tests and your `e2e` command, and add a target.

## Set up

[Set petasos up](../../README.md#get-started) first, so that `npx petasos open` shows the app. Then install e2e, unless the app has it already. petasos works with e2e 0.25, 0.26, and 0.27 beta (automatically detected at runtime).

```sh
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1
```

Add a target to `e2e.config.ts` (for e2e 0.25 / 0.26):

```ts
import { petasos } from 'petasos/e2e'

export default {
  tests: 'e2e/*.e2e.ts',
  targets: [
    { name: 'petasos', engine: petasos(), app: { linkBase: 'myapp://' } },
  ],
}
```

On e2e 0.27+, pass `app` options to `petasos()` instead of the target:

```ts
import { petasos } from 'petasos/e2e'

export default {
  tests: 'e2e/*.e2e.ts',
  targets: [
    { name: 'petasos', engine: petasos({ app: { linkBase: 'myapp://', permissions: { camera: 'grant' } } }) },
  ],
}
```

```sh
npx e2e run --target petasos
```

Each run bundles the app first, so it never tests old code. e2e runs all targets when you do not choose one.

A test looks like this. `npx e2e guide writing-tests` has more.

```ts
// e2e/login.e2e.ts
import { test, expect } from 'e2e'

test('sign in', async ({ app, screen }) => {
  await app.open()
  await screen.getByLabel('Email').fill('alex@example.com')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
  await app.screenshot('01-signed-in') // saved as 01-signed-in.png in the attempt's artifacts directory
})
```

e2e sends anonymous usage data at the end of a run, which can take longer than the tests. `E2E_TELEMETRY_DISABLED=1` turns it off.

## Options

`petasos()` takes these, all optional:

| Option | |
|---|---|
| `platform` | `'ios'` or `'android'`. By default `'ios'` on macOS and `'android'` elsewhere, because the fonts of iOS only come with macOS. For both, add two targets |
| `device` | The screen, such as `{ width: 411, height: 923, scale: 2.625 }` |
| `network` | A function that answers the app's requests, `'none'` or `'device'`. By default the function in `petasos/network.mts`. See [Networking](#networking) |
| `optimize` | `true` lets Hermes optimize the bundle. Packing then takes about six times as long and long test runs get about a fifth faster |
| `modules` | Runtime modules to pack (e.g. `'core'`, `'all'`, `'expo,screens'`, `'-expo-ui'`). By default auto-detected from `package.json` |
| `bundle` | A bundle that is packed already. Then the run does not bundle the app, and `network` is `'none'` unless you set it. See [Your own bundle](#your-own-bundle) |
| `env` | Environment variables for the host |
| `coordinateSwipeMomentum` | Defaults to `true`. Set to `false` to stop a coordinate swipe (`screen.swipe({from, to})`) at finger release. Directional swipes and `scrollUntilVisible` are unaffected |
| `videoFrameIntervalMs` | Virtual milliseconds between video frames. Use a positive multiple of 16. The default is 32 (31.25 fps). At 96 (about 10.4 fps) the recorder captures one third as many frames with the same playback speed. The simulation still advances in 16 ms steps. Older bundles fall back to 32 ms for both capture and playback. Repack to change the interval |
| `maxPollAdvanceMs` | Optional cap on the virtual milliseconds one polling observation advances after an idle gap. Must be finite and at least 500. By default polling keeps up with the whole gap |
| `appKey` | The name that the app registered, if it registers more than one |
| `app` | `{ linkBase?, permissions? }`. Sets the deep-link base for relative `navigate('/path')` calls and default permissions (required on e2e 0.27+, where target-level `app` is removed) |
| `tester` | Another host program |

## What tests can do

- Each attempt gets a fresh process and storage directory.
- A plain MCP `open_session` uses the app launched at attempt startup. Once the first screen is available, `app.open()` relaunches the app, as on a device. `app.open('path')` opens a link made from the target's `linkBase`. `app.restart()` keeps the storage and `app.clearState()` empties it.
- `app.back()` is the hardware button on Android and a swipe from the edge on iOS.
- What is off screen cannot be found, as on a device. Scroll to it first, for example with `scrollUntilVisible`.
- A test fails with `the app crashed` on an error that ends a release build of the app on a phone, also while the bundle loads.
- A test fails with `Not in petasos: ...` when the app used a native function or module without a mock, also when the app or the test caught the error.
- Secure fields omit text and values. Screenshots show a password as dots.
- `app.screenshot(label)` saves a safe, readable Unicode filename inside the attempt's artifacts directory (e.g. `app.screenshot('01-empty')` -> `01-empty.png`, `app.screenshot('01-初期画面')` -> `01-初期画面.png`). Path separators and traversal sequences are neutralized, collisions (including concurrent attempts and existing files or symlinks) get numeric suffixes such as `-2.png`, and empty or omitted labels fall back to `<uuid>.png`.
- `npx e2e run --video on` records each test. It needs `ffmpeg` on the `PATH`. The video plays in the app's time, as on a phone. Drawing every frame makes the test much slower, so record only when you want to watch.
- Passing tests and screenshots verify JavaScript, layout, and mocked native behavior in petasos, not mock fidelity against real native SDKs or OS chrome. Keep running critical flows on a simulator, emulator, or physical device.

## The end of a scrollable list

A swipe in the same direction from the same point that no longer moves anything ends early instead of repeating until the timeout. After 3 seconds of virtual time in such observed swipes, the action fails with `NOT_ACTIONABLE` (`retryable: false`): `Swiping <direction> moves nothing any more ...`. Movement, a restart, a pending network transfer, and a response waiting for `x-petasos-delay` all reset this detection, so pagination can still arrive. The host reports whether the swiped scroller itself moved; for older hosts the fallback comparison is scoped to the swipe target and the strip the finger crosses. Either way, a counter elsewhere on the screen does not count as movement. Several manual swipes without an observation in between still run as on a device and do not accumulate end-detection time. Near the end the adapter caps each retry delay at 10 ms when individually observed swipes report no movement, the virtual clock advances by at least the gesture duration, and the network is idle. Otherwise the delay can grow to 200 ms.

## Virtual time in polling reads

A polling observation normally advances virtual time by the real time since the previous read, with a floor of 500 ms. The first observation and non-polling reads advance by zero. Interactive sessions can set `maxPollAdvanceMs` to discard the excess after a long idle gap; this trades wall-clock fidelity for a responsive read, for example when video recording would otherwise render minutes of idle frames.

## Permissions

petasos refuses a permission as soon as the app asks for it. To test something else, configure default permissions:

- **e2e 0.25 / 0.26** (on the target):

```ts
app: { linkBase: 'myapp://', permissions: { camera: 'grant', location: 'reset' } },
```

- **e2e 0.27+** (on `petasos()`):

```ts
petasos({ app: { linkBase: 'myapp://', permissions: { camera: 'grant', location: 'reset' } } })
```

| State | What the app sees |
|---|---|
| `grant` | The permission is granted. `permissions: 'all'` grants every one |
| `deny` | On iOS the user has refused, and no dialog opens. On Android the app has lost the permission and asks again, as on an emulator |
| `reset` | The app has not asked yet. When it does, the dialog stays open until the test answers it |

One test can start the app with other permissions, and answer the dialog:

```ts
import { test as base, expect } from 'e2e'
import type { Device } from 'petasos/e2e'

const test = base.extend<{ device: Device }>()

test('shows what to do without the camera', async ({ screen, device }) => {
  await device.openApp('com.example.myapp', { relaunch: true, permissions: { camera: 'reset' } })
  await screen.getByText('Scan a code').tap()
  await device.alert('dismiss') // or 'accept'
  await expect(screen.getByText('Allow the camera in Settings')).toBeVisible()
})
```

`openApp` and `alert` have the same names as in `@e2e-dev/mobile`, so the test also runs on a simulator. The other functions of its `device` are not there.

- The names are those of `@e2e-dev/mobile` and `tracking`: `camera`, `microphone`, `photos`, `contacts`, `notifications`, `calendar`, `location`, `reminders`, `motion`, `siri` and `media-library`. Another name is an error.
- petasos does not draw the dialog and does not list its buttons. While it is open, a tap fails and says so.
- The app gets the permission, not what it protects. There is no camera picture and no position, so using them fails with `Not in petasos: ...`.
- Permissions last over `app.restart()`, as storage does. Those of the target are set again at each start.
- `device.alert` only answers permission dialogs. The buttons of `Alert.alert()` are on the screen, so tap them like any other button.

## Networking

By default the function in `petasos/network.mts` answers the app's requests. It gets a standard Request and returns a Response or a promise. A request without an answer fails, and its method and URL are in the log. There is no fallback to the internet. A target can have its own function:

```ts
petasos({
  network(request) {
    if (request.url === 'https://example.test/items')
      return Response.json(['Apple', 'Pear'], { headers: { 'x-petasos-delay': '1500' } })
  },
})
```

Petasos removes `x-petasos-delay` and delays response delivery by that many virtual milliseconds. For streams this delays the headers and the first read. Before advancing time on a poll, the engine waits up to 300 real milliseconds for pending answers.

`network: 'none'` lets all requests fail. `network: 'device'` sends real HTTP and HTTPS requests from this computer, so only use it with a test server.

### WebSocket and HTTP streaming

WebSockets default to offline. Set `websocket: 'device'` to connect to a test server over `ws:` or `wss:` from this computer. This is independent of `network: 'device'`. For offline tests supply a handler that accepts or rejects each socket. You can also export `websocket` from `petasos/network.mts` for the CLI and project builds.

```ts
petasos({
  websocket(socket) {
    if (socket.url !== 'wss://example.test/chat') return socket.fail('Unknown endpoint')
    socket.accept()
    socket.onMessage(data => socket.send(data))
    socket.send('Welcome', { delay: 500 })
  },
  network(request) {
    if (request.url === 'https://example.test/events') {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: hello\n\n'))
          controller.close()
        },
      }), { headers: { 'content-type': 'text/event-stream' } })
    }
  },
})
```

A mock can send strings or Uint8Arrays, close the socket, and register cleanup with `socket.onClose(fn)`. Message delays use virtual milliseconds. Real servers run on wall time. Use e2e assertions to wait for pushes as `petasos open` only processes events during its steps.

HTTP streaming works with real servers and mock `Response` bodies regardless of `Content-Type` or `Content-Length`. This includes SSE, NDJSON, plain text and binary downloads. The client handles message framing and reconnection. A chunk can contain part of one message or several messages.

- With Expo Fetch, use `response.body.getReader()` to receive byte chunks. Calling `text()` or `arrayBuffer()` waits for the entire body.
- With React Native XHR, register `onprogress` before sending. Text accumulates in `responseText`, including UTF-8 characters split across chunks. Binary requests report progress and return the assembled result on completion.
- Cancel a reader or call `xhr.abort()` to stop delivery. After headers arrive, open streams do not hold up network idle checks. Wait for the expected UI update explicitly. The host releases remaining connections when it stops.

Requests without incremental updates, including image loads, still use buffered delivery. Repack older bundles to enable these bridges.

There is no device cookie jar, HTTP cache or file upload from a URI. Nitro storage and prefetch entries live only for the host process.

## Your own bundle

`npx petasos build` bundles the app into `petasos/build/<platform>.hbc` without running anything, for example to use one bundle in several jobs. To pack a bundle from your own build:

```sh
npx petasos pack android main.android.js build/app.android.hbc --assets=build/assets [mocks.js ...]
```

Bundle for production. Packing puts petasos in front of the bundle and compiles it. Files after the output are mocks for your own native modules. `--assets` is the directory your bundler copied the images and fonts to (`--assets-dest` of `expo export:embed` and `react-native bundle`). Without it they are not drawn. Then name the file in the target:

```ts
petasos({ platform: 'android', bundle: './build/app.android.hbc' })
```

## Other library versions

The host contains the C++ of Nitro Modules, MMKV, Unistyles, Worklets, Reanimated and Gesture Handler in the versions that `host.json` lists, and petasos chooses the host that fits the app. Some neighboring patch releases are tested and also work. If `petasos doctor` says that the versions differ, [build a host](../../CONTRIBUTING.md#build-the-host-yourself) for the app in a checkout of petasos. Then point petasos at it:

```sh
export PETASOS_RN=/path/to/petasos/.rn
```

`PETASOS_CACHE` names another directory for the downloaded host. Prepare it with `npx petasos fetch` for a machine without internet access. `fetch` compares the SHA-256 of the file with the one in `host.json` and unpacks nothing else.

For suite profiling, `PETASOS_PROFILE=/path/to/log.jsonl` appends JSONL timing entries. New files use mode `0600`. Entries omit command arguments, URLs, response bodies and error messages.

- Match `command-start`, `command` and `caller-timeout` by `requestId`. The `command` entry reports the host result, so a late reply can still have `ok: true`. A timeout records the caller budget (`timeoutMs`), elapsed time since enqueue (`elapsedMs`) and phase (`queued` or `sent`). An expired queued command is skipped and has no start or completion entry.
- A `network` entry measures a transfer. A `wait` entry with reason `pre-observe-network` measures how long a poll waited for outstanding transfers.
- A `wait` entry with reason `stalled-swipe` records backoff after a swipe, including the consecutive stall count (`stallCount`) and accumulated virtual time (`virtualMs`). Both wait reasons include the requested limit (`limitMs`) and actual wall time (`elapsedMs`).

For benchmarking, `PETASOS_NO_NETWORK_WAIT=1` skips the pre-observe network idle wait.

## Compare with a device

Wrap both engines with `traced()` to save what is on screen after each action, run the same tests on both, and compare. Text that a test types is not in the label of its action, but it is on screen, so do not trace tests with secrets.

```ts
import { mobile } from '@e2e-dev/mobile'
import { petasos } from 'petasos/e2e'
import { traced } from 'petasos/e2e/trace'

export default {
  targets: [
    { name: 'petasos', engine: traced(petasos({ platform: 'ios' })) },
    { name: 'simulator', engine: traced(mobile({ platform: 'ios', device: '<udid>' })) },
  ],
}
```

```sh
npx e2e run --target petasos --output .a
npx e2e run --target simulator --output .b
node node_modules/petasos/adapters/e2e/compare.mjs .a .b --ignore='#clock'
```

It lists what only one side shows, other roles, names, values and states, and views that start more than 12 points apart (`--move=<points>`). `--ignore` takes a regular expression for things that change with time. The exit code is 1 when something differs.

## Work on this adapter

From the root of the repository, `npm test` checks the engine against a fake host, with four intentional failures, and `node test/network.mjs` checks the network protocol. With both sample bundles built, run `cd adapters/e2e/example && ../../../node_modules/.bin/e2e run --config network.config.ts`.

### Screenshot timing and keyboard

The adapter covers secure input fields in captured artifacts. iOS screenshots draw an
English software keyboard while a field requests it. This is a visual approximation.
Use `device.keyboardHeight` in points to match the reference phone. The regression
suite uses 336 points for iPhone 16 Pro on iOS 18.6 with the password accessory.
The default iOS profile still uses 328 points.

Set `screenshotDelayMs` to advance the app's virtual clock before an explicit
screenshot. The default is zero. The regression suite uses 100 ms to let React
Native finish its press feedback. Timers and animations also advance during this interval.
