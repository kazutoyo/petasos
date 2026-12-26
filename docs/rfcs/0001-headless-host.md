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
- `src/run.mjs` starts the host and sends it one step at a time.
- `scripts/setup.sh` pins the React Native commit. Set `PETASOS_RN=<path>` to use a checkout that is already built.

- `src/expo/prelude.js` stands in for ExpoModulesCore. It runs before the app bundle and installs `globalThis.expo`. A module without an entry is reported as absent, and calling a function without an entry throws an error that names it. An unlisted property reads as a function, so code that checks whether a property exists can be misled.

- `scripts/build-native.sh <app directory>` adds Nitro Modules and MMKV to the host. It compiles the C++ sources installed in that app, so the native code matches the app's JavaScript, plus Tencent's MMKV core pinned by commit. `native/Host.cpp` holds the small platform part. The step is optional.
- When the app has Worklets and Reanimated installed, the same build links their shared C++ and generates the Fabric props for Reanimated. The UI Hermes runtime drains its queue on the host thread. Each virtual frame takes one batch of animation callbacks. Fabric sends events to Reanimated and mounts its updates, including exiting views after React removes their fibers.
- Run `node test/worklets.mjs <app directory> 50` after building to bundle a test app for iOS and Android with the installed Worklets plugin and compare repeated runs. Tested with Worklets 0.13.0 and Reanimated 4.7.1 using their default feature flags.
- Every host process gets its own empty MMKV folder and removes it at normal exit, so parallel runs share nothing. A process that is killed leaves its folder in the system's temporary directory. Set `PETASOS_FILES_DIR` to keep data across restarts.
- `native/fantom.patch` lets the host wake up when a background thread finishes while it waits for the next step.

Four tools check the host:

- `scripts/boot.sh <bundle.js>` starts an app bundle and prints the first fatal error, the missing native modules and what the Expo stand-in was asked for. `node test/expo.mjs` tests the stand-in.
- `node test/nitro.mjs` tests Nitro and MMKV on the real host.
- `src/probe.mjs` renders each of React Native's official example screens in its own process and lists what fails.
- `oracle/native.py` performs the same steps on Android and records results and positions. It is throwaway code with a fixed device model and device ID.

## Measurements

Taken on 2026-12-26 on an M2 Max with React Native main at `487484e`.

| Item | Result |
|---|---|
| Full 25-step run (production bytecode, 10 runs) | median 424 ms, range 376 to 472 ms, 0 failures |
| Time to first screen (same runs) | median 16 ms, range 15 to 29 ms |
| 100 runs, 8 in parallel (before the driver was optimized) | 11.3 s, 0 failures |
| Official examples rendered | 608 of 627 without an error. Their behavior was not checked |
| Sample app compared with an Android emulator (Pixel 9, React Native 0.88.2) | Every step had the same result. Horizontal positions nearly match. Vertical positions differ by 4 to 8 dp |
| Sample app with one bug added, 5 variants | All 5 failed at the expected step |

The full-run timings predate the change that put `Date.now()` on the virtual clock.

## Known differences from a device

- Text height differs from Android: 24 px text is 32.4 dp tall on Android and 28 dp here. This is the likely cause of the vertical offset.
- Fantom's scroll events carry a `zoomScale` of 0 unless one is passed, which makes `VirtualizedList` jump to the end. Devices send 1. The driver corrects this.
- The `timeStamp` of native events still uses real time.
- `fetch` and WebSocket are stubs.
- Scroll momentum, the keyboard, showing a `Modal` and the back button are not implemented.
- These native modules are missing: `Appearance`, `KeyboardObserver`, `I18nManager`, `BlobModule`, `AccessibilityInfo`, `PermissionsAndroid`, `DialogManagerAndroid` and `StatusBarManager`.
- MMKV uses its POSIX backend. Android's shared-memory storage, its optional file locking and its migration of old data are absent.
- Background threads run in real time while the clock is virtual. A step can use up its virtual timeout before slow background work finishes.
- Only native modules written in C++ can be linked in. Modules in Kotlin or Swift need a stand-in.
- The Expo stand-in covers only what one Expo SDK 58 app needs while its modules load. Its device values, such as the model name and status bar height, are fixed choices and were not read from a device. Expo's native views are not rendered.
- Only bundles built with `platform=android` have been tried.
