# petasos for e2e

Use Node 22.23 or later. Install petasos from GitHub, because it is not on npm yet
(npm needs `git` for this), and let it download the compiled host for your computer.

```sh
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 github:kazutoyo/petasos
npx petasos doctor   # says whether petasos can test this app here
npx petasos init     # downloads the host, writes petasos/ and opens the app once
npx petasos run      # bundles the app and runs its tests
```

petasos needs the app's packages in `node_modules`, so not Yarn's Plug'n'Play, and
`npx`.

`init` keeps files that exist, so it can run again. All files in `petasos/` are
yours to edit. `bundle.sh` is where the app's test environment belongs.
`npx petasos run --target ios petasos/tests/login.e2e.ts` runs one test on one
platform, and other options go on to e2e. `--no-build` skips Metro when no
app code changed. The host is about 60 MB and stays in `~/.cache/petasos` for all
your apps. `npx petasos fetch` only downloads it.

`PETASOS_CACHE` names another directory for the host. Prepare that directory in
advance for a machine without internet access. `fetch` compares the SHA-256 of
the file with the one in `host.json` and unpacks nothing else.

## Without `petasos run`

Bundle your app for production as usual, then pack it with the petasos driver.
Packing also compiles it to bytecode. Files after the output are stand-ins for
your own native modules, see `src/modules` for examples.

```sh
npx petasos pack android main.android.js build/app.android.hbc --assets=build/assets [stand-ins.js ...]
```

`--assets` is the directory your bundler copied the images and fonts to
(`--assets-dest` of `expo export:embed` and `react-native bundle`). Without it
they are not drawn.

`--optimize` lets Hermes optimize the bytecode. Packing then takes about six
times as long and long test runs get about a fifth faster, so it only pays off
when many tests use one bundle.

### Other library versions

The host contains the C++ of Nitro Modules, MMKV, Unistyles, Worklets, Reanimated
and Gesture Handler in the versions that `host.json` lists. If `petasos doctor`
says that your app has others, build a host for the app in a checkout of petasos,
see "Build the host yourself" in the [README](../README.md). Then point petasos at it:

```sh
export PETASOS_RN=/path/to/petasos/.rn
```

## Configuration

Point the engine at the packed bundle.

```ts
// e2e.config.ts
import { petasos } from 'petasos'

export default {
  targets: [{
    name: 'android',
    engine: petasos({
      bundle: './build/app.android.hbc',
      platform: 'android',
      device: { width: 411, height: 923, scale: 2.625 },
    }),
  }],
}
```

```ts
// tests/login.e2e.ts
import { test, expect } from 'e2e'

test('sign in', async ({ screen }) => {
  await screen.getByLabel('Email').fill('alex@example.com')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
})
```

Run `npx e2e run`. Each attempt gets a fresh process and storage directory.
`app.open()` relaunches the app, as on a device. `app.open('path')` opens a link
made from the target's `app: { linkBase: 'myapp://' }`. `app.back()` is the
hardware button on Android and a swipe from the edge on iOS.
What is off screen cannot be found, as on a device. Scroll to it first, for
example with `scrollUntilVisible`.
`app.restart()` preserves storage and `app.clearState()` empties it.

A test fails with `the app crashed` on an error that ends a release build of the
app on a phone, also while the bundle loads. It fails with `Not in petasos: ...` when the app used a native function or
module without a stand-in, also when the app or the test caught the error.

e2e sends anonymous usage data at the end of a run, which can take longer than
the tests. `E2E_TELEMETRY_DISABLED=1` turns it off.

Set `PETASOS_RN` to use a different React Native checkout, or pass `tester`
for a custom executable. Use `appKey` to select a registered app and `env`
for host environment variables. Secure fields omit text and values.
Screenshots show a password as dots.

`npx e2e run --video on` records each test. It needs `ffmpeg` on the `PATH`.
The video plays in the app's time, as on a phone. Drawing every frame makes the
test much slower, so record only when you want to watch.

Run `npm test` in this directory to check the engine against a fake host.
The script verifies four intentional CLI failures and checks cleanup.

## Compare with a device

Wrap both engines with `traced()` to save what is on screen after each action,
run the same tests on both, and compare. Text that a test types is not in the
label of its action, but it is on screen, so do not trace tests with secrets.

```ts
import { mobile } from '@e2e-dev/mobile'
import { petasos } from 'petasos'
import { traced } from 'petasos/trace'

export default {
  targets: [
    { name: 'petasos', engine: traced(petasos({ platform: 'ios', bundle: './build/app.ios.hbc' })) },
    { name: 'simulator', engine: traced(mobile({ platform: 'ios', device: '<udid>' })) },
  ],
}
```

```sh
npx e2e run --target petasos --output .a
npx e2e run --target simulator --output .b
node node_modules/petasos/engine/compare.mjs .a .b --ignore='#clock'
```

It lists what only one side shows, other roles, names, values and states, and
views that start more than 12 points apart (`--move=<points>`). `--ignore` takes
a regular expression for things that change with time. The exit code is 1 when
something differs.

## Networking

By default, `network: 'device'` sends real HTTP and HTTPS requests from Node.
Set `network: 'none'` for offline tests, or supply a function to handle every
request inside the test. An unmatched request fails and logs its method and URL.
There is no fallback to the internet.

```ts
petasos({
  platform: 'android',
  bundle: './app.hbc',
  network(request) {
    if (request.url === 'https://example.test/items')
      return Response.json(['Apple', 'Pear'], { headers: { 'x-petasos-delay': '1500' } })
  },
})
```

The handler receives a standard Request and may return a Response or a promise.
Petasos removes `x-petasos-delay` and delivers the response after that many
virtual milliseconds. Before advancing time on a poll, the engine waits up to
300 real milliseconds for pending answers. Responses are buffered. There is no
device cookie jar, HTTP cache, file upload from a URI or WebSocket connection.
Nitro storage and prefetch entries live only for the host process.

From the repository root, run `node test/network.mjs` for the protocol check.
With both sample bundles built, run
`cd engine/example && ../../node_modules/.bin/e2e run --config network.config.ts`.
The development runner in `src/run.mjs` accepts a named `network` function
export from a flow file and defaults to offline.
