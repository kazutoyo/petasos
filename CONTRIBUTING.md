# Work on petasos

```bash
npm install
scripts/setup.sh                  # downloads the compiled host into .rn/
scripts/test.sh                   # runs example/flow.mjs against example/App.js
scripts/test.sh --shots=/tmp/out  # also saves a PNG after every step
npm run test:regression           # runs the regression app on both petasos targets
scripts/check.sh                  # runs all checks
test/new-expo.sh                  # opens the app that create-expo-app makes today, needs npm. With `next`, that of the next SDK
```

The [regression app](adapters/e2e/regression/App.js) uses public React Native APIs.
Add a screen to `screens` and a matching [e2e case](adapters/e2e/regression/cases.e2e.ts).
Use stable test IDs and check the visible result of each action. Each test starts at the case menu.
The runner rebuilds the app on every run. With a downloaded host it uses the React and React Native
modules in the example bundle, so keep the screens in App.js and imports limited to those two packages.
With a source build it runs Metro on [index.js](adapters/e2e/regression/index.js).
Reports are in `adapters/e2e/regression/.e2e/`.

There is also a `Dockerfile`.

## Compare petasos with a phone

Use a development phone with USB debugging authorized on Android, or a paired iPhone with
Developer Mode, Xcode signing and a configured agent-device runner. Install the Android SDK
or Xcode and CocoaPods as appropriate. Run these commands from the repository root after setup:

```bash
native=adapters/e2e/regression/native
npm ci --prefix "$native"
export E2E_DEVICE="My iPhone"  # exact connected device name
npm run ios --prefix "$native" -- "$E2E_DEVICE"
npm run test:device -- ios
# For Android, set E2E_DEVICE to the Android phone name and use android in both commands.
```

The comparison runner creates a private AgentDevice state directory under the system temporary
directory for each run. Set `AGENT_DEVICE_STATE_DIR` to reuse an existing private directory.

The Expo project builds a release app with the shared App.js embedded. Rebuild and install
after editing the app. If the iOS bundle identifier needs to change for signing, update
both native/app.json and native/target.ts. The comparison runs the same cases on petasos
and the named device, restarting the app before each case. Each case takes a named PNG with `app.screenshot()`. Use the same viewport and scale on both
targets (set `PETASOS_DEVICE` if needed). When both dimensions differ by the same integer factor, the runner averages physical pixels
to the lower resolution. Other size mismatches fail. The mobile capture number prefix is ignored.
The runner pairs screenshots by case and filename, then uses pixelmatch with a 0.1 color
threshold and anti-alias detection. It compares the full screen, including system bars and
the keyboard. Up to 1% of pixels may differ per image by default. Set `PETASOS_MAX_DIFF=0`
to reject any counted differences. The ratio is a fraction from 0 to 1.

Each run writes report.json, comparison.json and diff PNGs (red marks differences) in a new
`adapters/e2e/regression/.e2e-compare-*/` directory. A missing counterpart, skipped case,
missing or unreadable PNG, excessive pixel difference, failure on either side or runner error fails the command. Regular CI needs no phone.

## Build the host yourself

The host is the command-line program that runs the app. You only need to build it when you change its C++ code, or when your app has other versions of the libraries than both hosts in [host.json](host.json).

This needs a checkout of this repository, JDK 17 or later, about 6 GB of free disk space and some parts of the Android SDK. It took about 6 minutes on an M2 Max. On GitHub's runners, building and checking it took 25 to 35 minutes. Install the parts with the SDK's command-line tools ("Android SDK Command-line Tools" in Android Studio's SDK Manager):

```bash
"${ANDROID_HOME:-$HOME/Library/Android/sdk}/cmdline-tools/latest/bin/sdkmanager" 'platforms;android-37.0' 'ndk;28.2.13676358' 'cmake;3.30.5'
scripts/setup.sh --build                    # fetches a pinned React Native into .rn/ and builds the host
scripts/build-native.sh <app directory>     # adds the C++ code of your app's packages
```

Then [point petasos at it](adapters/e2e/README.md#other-library-versions) with `PETASOS_RN`. On Linux, `docker build --build-arg SETUP=--build -t petasos .` does the first two steps without an Android SDK. The image takes 4.2 GB.

## Accept another patch release of a library

`doctor` accepts a version that differs from the host only when the pair or combination is in [compat.json](compat.json). To add one, install that version in an app and run both tests with the published host. They need the checkout above for bundling:

```bash
export PETASOS_TESTER=<published host>/private/react-native-fantom/build/tester-opt/fantom_tester # `petasos fetch` in the app prints <published host>
node test/worklets.mjs <app directory>
node test/gestures.mjs <app directory>
```

## Release a version

1. On main, run `npm version patch` (or `minor`). It commits the new version and adds the tag.
2. `git push --follow-tags`. [npm.yml](.github/workflows/npm.yml) tests the tag and then waits.
3. Approve the `npm` environment: open the run on GitHub in a browser, also on a phone, and choose "Review deployments". The job then publishes the version.

## Navigation, gestures and timings

The optional SDK 58 suite bundles the Expo app with Metro. It exercises React Navigation
bottom tabs, a native stack, modal dismissal and back navigation. The gesture test uses
Gesture Handler and waits for a Reanimated timing completion on the UI thread.

```sh
npm ci --prefix adapters/e2e/regression/native
npm run test:libraries
npm run benchmark -- 5
```

Use the SDK 58 host in .rn or set PETASOS_RN. The benchmark bundles once and runs each
test five times by default with one worker and no retries. The measurements include
app restart, assertions and screenshot capture, excluding bundling. The macOS host
job uploads the raw samples, median and nearest-rank p95 in the regression-timings
artifact. Compare runs from the same OS and architecture. With five runs p95 is the maximum.

For device parity, rebuild the native app after installing dependencies, then use
`REGRESSION_LIBRARIES=1 npm run test:device -- ios` or replace ios with android.
Set E2E_DEVICE to the simulator UDID or emulator serial. For an Android emulator
with a 1080 x 2400 display at 420 dpi, set
`PETASOS_DEVICE='{"width":411.43,"height":914.29,"scale":2.625}'`.
Omit REGRESSION_LIBRARIES to run the original four cases.

## Offline application smoke test

[Bluesky flow](test/bluesky-flow.mjs) expects the Bluesky E2E build with its test controls
and app-specific mocks. It opens the custom hosting provider form without submitting it.
Set PETASOS_RN to the matching host and BLUESKY_HBC to the packed iOS bundle.

```sh
node src/run.mjs "$PETASOS_RN/private/react-native-fantom/build/tester-opt/fantom_tester" "$BLUESKY_HBC" test/bluesky-flow.mjs --quiet
```

## React Native Skia

The mounted pixel checks in `node test/svg.mjs` exercise both SVG and the Skia
recorder. To check the React Native Skia 2.14 integration, bundle
[test/skia-app.js](test/skia-app.js) as an Expo entry in an app with Skia and
Reanimated installed. Pack with `--app=<app directory>` and capture a screenshot
after launch. The 200-point canvas has a half-opacity red circle at (60, 60),
a blue circle at (140, 140) and a green outline at (140, 60).

## Earthcolor offline startup

[Earthcolor flow](test/earthcolor-flow.mjs) uses a fresh Japanese iOS install
at the default 402 × 874 viewport. Pack the Expo iOS bundle with `--app` pointing
to Earthcolor and `--assets` pointing to its exported assets. The test expects the
bundled ¥500 offer and 35% default volume. HealthKit reports unavailable and the
store stays disconnected. The flow does not initiate a purchase.

```sh
node src/run.mjs "$PETASOS_RN/private/react-native-fantom/build/tester-opt/fantom_tester" "$EARTHCOLOR_HBC" test/earthcolor-flow.mjs
```
