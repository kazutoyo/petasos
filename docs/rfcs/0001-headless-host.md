# RFC 0001: A headless host based on Fantom

- Status: accepted, experimental
- Date: 2026-12-26

## Summary

petasos builds its own host from Fantom, the test host in React Native's repository. Fantom already runs the real Hermes, Fabric and Yoga from the command line. petasos adds a driver that operates an app the way a user would.

No pull requests go to React Native for now, because this project is still an experiment.

## Goals

- Behavior matches a device. This matters more than speed.
- Tests run fast enough to run on every change.
- Headless operation is enough. Showing the app in a window is not a goal.

## Alternatives considered

| Approach | Speed | Closeness to a device | Decision |
|---|---|---|---|
| Our own host based on Fantom | Fast (measured) | JS, React, layout and events are real. OS UI has to be written | Chosen |
| Devices and emulators | Slow | Real | Used to check results |
| ReactAndroid on Robolectric | Not measured | Android's views might be real | On hold, no prior example found |
| react-native-web with a light browser | Not measured | Skips React Native's native layer | Rejected |
| Reimplementing all OS UI | Fast | Can be high, at a very large cost | Rejected |

## Design

- `src/driver.js` runs in the same Hermes runtime as the app. A tap finds the element's center, passes that point through Fabric's hit test, and sends the touch to whatever was hit. A covered element cannot be tapped.
- The clock is virtual and advances in 16 ms frames. Timers, animations, `Date.now()` and `performance.now()` share it.
- `src/pack.mjs` puts the driver and the mocks in front of an app bundle for one platform and compiles it. `adapters/` has a directory for each test framework that can drive the result, so far only e2e. `src/run.mjs` sends a list of steps, for work on petasos itself.
- `src/modules` holds the native halves of libraries, written in JavaScript: screens and headers, pager, gestures, networking, Expo modules, Firebase and others.
- `src/host.mjs` finds the host: `PETASOS_RN`, then `.rn/` in a checkout, then the cache. `petasos fetch` downloads the one that `host.json` names into the cache. `scripts/setup.sh` copies it into `.rn/`, or builds one there from a pinned React Native commit, see [Compiled hosts](#compiled-hosts).

- `src/expo/prelude.js` stands in for ExpoModulesCore. It runs before the app bundle and installs `globalThis.expo`. A module without an entry is reported as absent, and calling a function without an entry throws an error that names it. An unlisted property reads as a function, so code that checks whether a property exists can be misled.

- A test must not pass after the app used native code that petasos does not have. A phone would have gone on differently, so nothing after that counts. The driver records the use, and every later command fails with the names, also when the app caught the error. The engine reports it once more before the verdict, in case the test caught it too. `petasos.unsupported` records a function. A module counts when the app looked it up with `getEnforcing` or `requireNativeModule`, which throw. With `get` or `requireOptionalNativeModule` the app can do without it.
- A fatal error fails the test, as it ends a release build on a phone. The driver learns of it where native code does: from the exception listener while the bundle loads, and from `ExceptionsManager` later. An error that the app's own handler keeps to itself does not count.
- A view counts as soon as React has it on screen, or on a screen behind that, because it is an empty box where a phone shows something. `petasos.plain` lists the views that lack nothing. It also has views that are only drawn differently, such as SVG text and masks, because no test step can see that. A function that a mock for a React Native module does not mention fails like one of an Expo module.
- An app can accept a gap in its mocks: `petasos.empty` for a view and `name: undefined` for a function that the library does not have on that platform.
- Not covered by this: a wrong answer from a mock, and a caught lookup of a missing module in a minified bundle.

- While iOS shows a sheet, tests cannot find anything behind it, on a simulator and here. The driver starts its search for elements and touches at the sheet (`petasos.presented`), and the host paints the sheet above views next to the stack.
- Hermes is built with `Intl`, as in the builds for devices. It uses `en-US` unless the environment sets `_HERMES_TEST_LOCALE`. The time zone is that of the computer, which is UTC in most containers. Set `TZ` to change it.
- `native/Drawing.inc` paints what mocks put on a view (`petasos.draws`): paths, gradients, images, text and blurred backgrounds.
- The host is built from a commit of React Native's main branch and not from a release. Fantom's tester got its Skia screenshots, text layout and text input there (`Screenshot.cpp`, `TextLayout.cpp`, `ImageRenderer.cpp`, `FantomTextInput.h`). None of them is in 0.88.2 or 0.89.1. When a release has them, the pin should move to it, which is closer to what apps use.
- `scripts/build-native.sh <app directory>` adds Nitro Modules and MMKV to the host. It compiles the C++ sources installed in that app, so the native code matches the app's JavaScript, plus Tencent's MMKV core pinned by commit. `native/Host.cpp` holds the small platform part. The step is optional.
- When the app has Worklets and Reanimated installed, the same build links their shared C++ and generates the Fabric props for Reanimated. The UI Hermes runtime drains its queue on the host thread. Each virtual frame takes one batch of animation callbacks. Fabric sends events to Reanimated and mounts its updates, including exiting views after React removes their fibers.
- Run `node test/worklets.mjs <app directory> 50` after building to bundle a test app for iOS and Android with the installed Worklets plugin and compare repeated runs. Tested with Worklets 0.13.0 and Reanimated 4.7.1 using their default feature flags.
- Every host process gets its own empty MMKV folder and removes it at normal exit, so parallel runs share nothing. A process that is killed leaves its folder in the system's temporary directory. Set `PETASOS_FILES_DIR` to keep data across restarts.
- `native/fantom.patch` lets the host wake up when a background thread finishes while it waits for the next step.

These tools check the host:

- `scripts/check.sh` runs all checks that need no app, and those of Nitro Modules, MMKV and Unistyles when `scripts/build-native.sh` has linked them. `test/worklets.mjs`, `test/screens.mjs` and `test/gestures.mjs` take the directory of an app that has the libraries installed.
- The `report` step of `src/run.mjs` lists the native modules and functions an app asked for and did not get. `src/open.mjs`, the steps behind `petasos open`, opens an app with `explore`, which goes on where a test would fail, and prints that list.
- `src/probe.mjs` renders each of React Native's official example screens in its own process and lists what fails.
- `oracle/native.py` performs the same steps on Android and records results and positions. It is throwaway code with a fixed device model and device ID.

### Compiled hosts

`.github/workflows/host.yml` checks every change on macOS (Apple silicon) and Linux (arm64 and x86-64), and publishes compiled hosts as GitHub releases.

- `scripts/host-name.sh` hashes everything that goes into the host. The hash is the name of the release, so a checkout always finds the host that belongs to it, and there is no version to maintain. A push to main compiles and publishes only when the hash is new.
- `host.json` pins the host that users get, with its SHA-256 for each system. `scripts/pin-host.sh` writes it after a release. CI runs `test/package.mjs` with that host, so a change to the driver that needs a newer host cannot go unnoticed. Nothing builds a host unless `scripts/setup.sh --build` asks for it.
- `scripts/package.sh` keeps the layout of `.rn/`, with the tester, the Hermes compiler, the fonts and the finished bundles of the apps that the checks run. Metro and React Native's sources are left out, so nothing else can be bundled with it. An app brings its own Metro.
- Each directory in `prebuilt/` is a set of package versions, and each set has its own host. `scripts/package-all.sh` compiles the packages in, one set after the other, and `src/host.mjs` chooses the host with the fewest differences from the app. To add a set, add a directory with a `package.json` and a lockfile. The C++ and the JavaScript of a package have to come from the same version, so `petasos doctor` refuses a host that differs from the app. An app without these packages can use the host as well.
- On Linux the archive contains every library but glibc. On macOS it is built for macOS 14, but has only run on the versions listed under Measurements.
- The macOS programs are signed ad hoc and not notarized. macOS does not block them, because `curl` does not mark its downloads as quarantined.

### Linux

`Dockerfile` with `--build-arg SETUP=--build` builds the host on Ubuntu, for x86-64 and arm64. For an app with native C++ packages, start from that image, copy the app in, and run `scripts/build-native.sh <app directory>`.

- Everything is compiled with libc++, the C++ library of Android and iOS. Packages such as Reanimated do not compile with the usual one of Linux.
- iOS settings run too, with Android's fonts in place of San Francisco. Only 171 of 248 recorded texts then have the right width.
- Skia decodes images, with the system's libjpeg-turbo and libwebp. macOS decodes them itself.
- Hermes only has mocks for `Intl.NumberFormat` and `formatToParts` on Linux. `native/NumberFormatICU.inc` replaces them and follows what Hermes does on Android. It was written from that code, not compared with a device.
- `native/Linux.h` supplies the few names that native packages only find on Android or a Mac.
- The build in Docker needs no Android SDK. Google has none for Linux on arm64, so the image has placeholders where Gradle looks for it.

### Finding differences automatically

`adapters/e2e/trace.ts` wraps any e2e engine and saves the accessibility tree after each action. `adapters/e2e/compare.mjs` compares two such runs of the same tests, one here and one on a device. The first run on the podcast app found differences that its passing tests did not show, all corrected since:

- Views that are off screen or transparent were in the tree. On a device they are not, so a test could pass here and fail there.
- Text inside a button cannot be found on iOS but can on Android, and the screen behind a sheet stays in the tree on Android only.
- iOS tells test tools neither that a view is a heading nor that it is adjustable.
- A swipe went less than half as far. Now it is as fast as the mobile engine's finger, and glides as `UIScrollView` and `OverScroller` do.
- The keyboard covers and moves things on iOS, and `autoFocus` opens it.
- The iOS tab bar minimizes while scrolling. A press on the current tab goes back to its first screen, or scrolls it to the top.
- On Android, tab content ends above the bar (`SafeAreaView` of react-native-screens), and an input with its own padding was too tall.

## Measurements

Taken on 2026-12-26 on an M2 Max with React Native main at `487484e`. Other work was running on the machine.

| Item | Result |
|---|---|
| Four e2e tests of the sample app, Android settings (5 runs) | 1.06 to 1.09 s, 0 failures |
| The same test file on an Android emulator (Pixel 9, release build, e2e's mobile engine with its defaults, 3 runs) | 24.3 to 26.6 s, 0 failures |
| The three locator tests of e2e's `with-expo` example, unchanged (Expo SDK 57, React Native 0.86.3; 5 runs each) | median 0.34 s with iOS settings, 0.34 s with Android settings, 0 failures |
| The same test file on an iPhone 17 simulator (iOS 27.2, release build, 3 runs) | 14.8 to 16.5 s, 0 failures |
| Seven tests of e2e's podcast demo app (`e2e-inc/e2e-react-native`: native tabs, form sheets, remote images; 5 runs each) | median 2.13 s with iOS settings (the first run took 4.0 s), 2.12 s with Android settings, 0 failures |
| The same test file on an iPhone 17 simulator (iOS 27.2, release build, 3 runs) | 70.9 to 71.5 s, 0 failures |
| 25-step sample flow (5 runs each) | iOS settings median 1.24 s, Android settings median 1.61 s |
| Time to first screen (same runs) | about 20 ms |
| Five e2e tests of a production app, network answered by the test (1 run each) | 3.6 s with iOS settings, 4.1 s with Android settings |
| Linux: Ubuntu 24.04 on arm64, in Docker on the same machine, Android settings | All checks pass. 26 screenshots, 25 of the sample app and one of the podcast app, have the same pixels as on macOS. The trees of the podcast tests are the same after all 42 steps |
| Podcast tests on Linux and macOS without network images, Android settings (5 runs each) | 1.8 s on Linux, 2.0 s on macOS, 0 failures. With the images Linux took 3.0 to 3.1 s, because the container downloads them more slowly |
| Five e2e tests of the production app on Linux (3 runs) | 4.0 s with Android settings, 0 failures |
| Building the Docker image from nothing | 6.7 minutes, 4.2 GB |
| Compiled host, downloaded from an anonymous clone | 44 MB for macOS, 62 MB for Linux. `scripts/setup.sh` took 13 s on macOS and 14 s on Ubuntu 24.04 on x86-64 (emulated, Node 22), and all checks pass on both |
| GitHub's runners for macOS 26 on arm64 and Ubuntu 24.04 on arm64 and x86-64 | All checks pass. Building the host and checking it took 25 to 35 minutes |
| Four e2e tests of the sample app on Linux with fewer CPUs, limited by Docker on the same machine (3 runs each) | 1.05 s with 2 CPUs, 1.1 s with 1, 1.8 to 1.9 s with half of one. The command itself takes 1 to 4 s longer while e2e sends usage data, see `adapters/e2e/README.md` |
| Text sizes and line breaks compared with an iPhone and a Pixel | 248 of 248 cases match on both, after tuning against the same recordings |
| 100 runs, 8 in parallel (before the driver was optimized) | 11.3 s, 0 failures |
| Official examples rendered | 608 of 627 without an error. Their behavior was not checked |
| Sample app compared with an Android emulator (Pixel 9, React Native 0.88.2) | Every step had the same result. Horizontal positions nearly match. Vertical positions differ by 4 to 8 dp |
| The podcast tests recorded after each step and compared with `adapters/e2e/compare.mjs` (iPhone 17 simulator with iOS 27.2, Pixel 9 emulator with API 36) | 41 of 42 steps showed the same on iOS and 40 of 42 on Android: names, roles, values, states, and positions within 12 points. Playback times were left out. The rest: a toast had already gone on the simulator, and one fling on Android went a few points further on the emulator |
| Sample app with one bug added, 5 variants | All 5 failed at the expected step |

The first version ran the 25 steps in 424 ms, but moved the list 500 points at a time. Swipes now follow the finger frame by frame, and most of the time is the app rendering rows.

The production app has not been compared with a device yet.

Where the time goes from a change in the app to a result, on the same machine:

| Step | Podcast app, 11 MB of JavaScript | Production app, 37 MB |
|---|---|---|
| Metro, without its cache | 5.8 s | not measured |
| Metro, with its cache | 1.4 s | not measured |
| `hermesc -O` | 6.5 s, 1.0 GB of memory | 20.1 s, 2.1 GB |
| `hermesc -O0`, the default | 1.0 s, 0.6 GB | 3.6 s, 1.7 GB |
| Its tests with `-O` | 2.2 s (7 tests) | 3.6 s (5 tests) |
| Its tests with `-O0` | 2.6 s | 4.4 s |

`petasos init` and then the tests on both platforms, each bundled first, took 3.2 and 3.8 s on the app that `@react-native-community/cli init` makes (React Native 0.88.2), with the host downloaded before.

`test/clean.sh` follows the README on a plain Ubuntu 24.04 with 1 CPU and 2 GB of memory, limited by Docker on the same machine. For that app `npm install` took 11 s, `init` with the download of the host 11 s, of which Metro's first run was 8.2 s, and `run` without a network 1 to 2 s. At most 0.8 GB of memory was used.

The podcast app in the same container, with 4 GB: Metro's first run 33.6 s, later ones 2.2 s, and packing 1.3 s. `run` without a network took 5 to 6 s for 8 tests when the app had not changed. A changed screen failed its test 10 s after the command, 5 s of which e2e waited for the element.

## Known differences from a device

Drawing

- Images are drawn with macOS's decoder, or on Linux with one for PNG, JPEG and WebP only. Other formats, such as GIF on Linux, stay empty. Animated images show their first frame. In SVG, fills with gradients and patterns, clip paths, masks, text and filters are missing.
- Tab bars, sheets, blur and Liquid Glass are approximations. The positions of the iOS tab bar and sheet were compared with an iPhone 17 simulator. The Android ones come from the libraries' sources and Material's sizes, and were not compared with a device.
- `Alert.alert()` and the date and time pickers are drawn like those of an iPhone 17 simulator with iOS 27.2 and a Pixel 9 emulator with Android 16. Glass is a plain color.
- Action sheets, permission dialogs, menus, the status bar and the keyboard are not drawn. A permission request is refused, unless an e2e test names the permission.
- Screens and sheets appear without sliding in, although their events take as long as on a device.
- A sheet stays at its first detent and cannot be dragged. `modal` and `pageSheet` screens fill the whole screen.
- Android's `elevation` shadows and inset `boxShadow` are missing.
- Bold Japanese text on iOS is drawn in the regular weight.
- The device model, its size and its insets are fixed values.

Input and views

- Pinch, rotation and hover are not recognised. The velocity of a gesture is the average since touch down.
- Pull to refresh cannot be triggered.
- Android's keyboard sends no events, covers nothing and moves no sheet. e2e's mobile engine types on Android through an input method without a window, so a test sees the same there. A person's keyboard on a phone does cover the app.
- Autocapitalisation and autocorrection are missing.
- Header sizes, pager and gesture timings come from the libraries' sources or are estimates, see [RFC 0002](0002-stack-headers.md). None was measured on a device.
- Keyboard animation and sensors in Reanimated are missing.

System

- On macOS, `Intl` formats numbers as on iOS even with Android settings. For example `notation: 'compact'` gives `1,234` and not `1.2K`, and halves are rounded to even digits.
- WebSocket, uploads from a file URI, cookies and the HTTP cache are missing.
- Background threads run in real time while the clock is virtual. A step can use up its virtual timeout before slow background work finishes.
- MMKV uses its POSIX backend, without file locking or migration of old data.
- `crypto` uses `Math.random`. A Firebase login is lost when the app restarts.
- Only native modules written in C++ can be linked in. Others need a mock, and Expo's native views are not rendered.
- The `timeStamp` of native events uses real time.
- Fantom's scroll events carry a `zoomScale` of 0 unless one is passed, which makes `VirtualizedList` jump to the end. The driver sends 1, as devices do.
