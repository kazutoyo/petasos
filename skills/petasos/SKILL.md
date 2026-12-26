---
name: petasos
description: Runs end-to-end tests of a React Native or Expo app in seconds with petasos, a headless host without a simulator, emulator or phone. Use to set petasos up in an app, to check a UI change or a user flow quickly, to look at a screen of the app without a device, to run e2e tests with the petasos engine, and to fix a petasos run that fails or reports a missing native module.
---

# petasos

petasos runs a React Native app's production bundle in a command-line host with the real Hermes, Fabric and Yoga. Tests use the [e2e](https://github.com/e2e-inc/e2e) framework. This skill covers what is special to petasos. For other questions about tests, locators and flags, run `npx e2e guide writing-tests` or `npx e2e guide running` in `.petasos/`, once it is set up. Steps with `agent.*` need a model and are not needed here.

**Do not use it** to judge what the operating system draws (keyboard, alerts, permission dialogs, exact look of tab bars and sheets), native code in Swift, Kotlin or Objective-C, or performance. Use a simulator or a phone for those, and say so. The known differences are in `docs/rfcs/0001-headless-host.md` of the petasos checkout.

## Rules

- **Never let a test reach a production server.** The engine's default is `network: 'device'`, which sends real requests from this computer. Always set `network` to a function that answers from the test, or to `'none'`. Use real servers only when the user asks for it, and only a development environment.
- Bundle with the app's development or test settings, never with production ones. Do not print the values.
- A passing test says that the JavaScript, layout and events work. Do not report it as tested on a device.
- Do not add petasos to the app's `package.json` or commit files unless the user asks. It is a link to a local checkout, so it breaks for everyone else. Use `.petasos/` as below.

## Find the checkout

Everything below calls it `$PETASOS`. Take the first that exists:

1. The environment variable `PETASOS`.
2. In the app: `realpath .petasos/node_modules/petasos/..` or `realpath node_modules/petasos/..`.
3. A sibling directory `../petasos`.

If there is none, ask the user where to put it. In a cloud environment without a user to ask, use `../petasos`. It needs macOS 14 on Apple silicon or Linux with glibc 2.39 (Ubuntu 24.04), and Node 22.23. Then:

```sh
git clone https://github.com/kazutoyo/petasos.git "$PETASOS"
npm install --prefix "$PETASOS/engine"
"$PETASOS/scripts/setup.sh"   # downloads the compiled host
```

If there is no host to download, or it does not fit the app (see below), `setup.sh --build` compiles one. That needs about 6 GB, 6 minutes, a JDK and parts of the Android SDK, and it says what is missing. Ask the user first.

On Linux only the `android` target is accurate. Leave the `ios` target out there, and say that iOS was not checked.

## Set up an app, once

1. If the app uses Nitro Modules, MMKV, Unistyles, Worklets, Reanimated or Gesture Handler, their C++ in the host must have the versions of the app:

   ```sh
   "$PETASOS/scripts/build-native.sh" <app directory>
   ```

   With a downloaded host this only compares the versions. If it says that they differ, run `"$PETASOS/scripts/setup.sh" --build` and then this command again. Do not change the app's versions for it.

   With a host built here it compiles them. Such a checkout is linked for **one app at a time**. This prints which one, or nothing:

   ```sh
   sed -n 's/^PETASOS_APP:.*=//p' "$PETASOS/.rn/private/react-native-fantom/build/tester-opt/CMakeCache.txt"
   ```

   If it is another app, ask before switching, or make a second checkout. Git worktrees of one app can share the link while their library versions are the same. Run `build-native.sh` again after updating one of these libraries.

2. Make `.petasos/` in the app directory and keep it out of git. It has its own e2e, also when the app already uses another version:

   ```sh
   echo '.petasos/' >> "$(git rev-parse --git-path info/exclude)"
   mkdir -p .petasos/tests
   echo '{"private":true,"type":"module"}' > .petasos/package.json
   (cd .petasos && npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 "$PETASOS/engine")
   ```

   In a new worktree of an app that has it, copy `.petasos/` from the other worktree without `node_modules`, `build` and `.e2e`, and run the last line.

3. Write `.petasos/build.sh`, which bundles the app and puts petasos in front of it:

   ```sh
   #!/bin/bash
   # usage: bash .petasos/build.sh <ios|android>
   set -euo pipefail
   cd "$(dirname "$0")/.."; p=$1; out=$PWD/.petasos/build; mkdir -p "$out"
   entry=$(node -p "require.resolve(require('./package.json').main ?? './index.js', {paths: [process.cwd()]})")
   npx expo export:embed --platform "$p" --dev false --minify false --entry-file "$entry" \
     --bundle-output "$out/$p.js" --assets-dest "$out/assets-$p"
   stand_ins=(); [ -f .petasos/stand-ins.js ] && stand_ins=(.petasos/stand-ins.js)
   node "$(realpath .petasos/node_modules/petasos)/../src/pack.mjs" "$p" "$out/$p.js" "$out/$p.hbc" \
     --assets="$out/assets-$p" ${stand_ins[@]+"${stand_ins[@]}"}
   ```

   Without Expo, use `npx react-native bundle` with the same options and without `--minify false`.

4. Write `.petasos/e2e.config.ts`. Take `linkBase` from the app's URL scheme:

   ```ts
   import { petasos } from 'petasos'
   import { network } from './network.ts'

   const target = (platform: 'ios' | 'android', device: { width: number, height: number, scale: number }) => ({
     name: platform,
     app: { linkBase: 'myapp://' },
     engine: petasos({ platform, device, network, bundle: `./build/${platform}.hbc` }),
   })

   export default {
     tests: 'tests/*.e2e.ts',
     targets: [
       target('ios', { width: 402, height: 874, scale: 3 }),
       target('android', { width: 411, height: 923, scale: 2.625 }),
     ],
   }
   ```

5. Write `.petasos/network.ts`. A request without an answer fails, and the log names it. That goes for remote images too, which then stay blank:

   ```ts
   export function network(request: Request) {
     const { pathname } = new URL(request.url)
     if (pathname === '/v1/me') return Response.json({ id: 1, name: 'Alex' })
   }
   ```

6. See whether the app starts, before writing a test:

   ```sh
   bash .petasos/build.sh ios
   node "$PETASOS/src/run.mjs" "$PETASOS/.rn/private/react-native-fantom/build/tester-opt/fantom_tester" \
     .petasos/build/ios.hbc "$PETASOS/src/report.mjs" --quiet --shots=.petasos/build/shots
   ```

   It opens the app offline, prints the views on screen and saves pictures. Look at the last picture. The last line names what is missing: tests fail because of what is under `unsupported`, so add stand-ins for that. Later screens may need more. If the app crashes it prints the error instead.

## Write a test

```ts
import { expect, test } from 'e2e'

test('a followed show appears in the library', async ({ app, screen }) => {
  await app.open()
  const show = screen.getByRole('button', 'Laugh Track')
  await screen.getByTestId('home-screen').scrollUntilVisible(show) // what is off screen cannot be found
  await show.tap()
  await screen.getByRole('button', 'Follow').tap()
  await expect(screen.getByRole('button', 'Following')).toBeVisible()
  await app.screenshot('followed')
})
```

Check the test once by breaking what it checks, such as an answer in `network.ts`. It has to fail.

## Everyday use

After a change to the app's code, build again, then run. An old bundle is the usual reason for a change that seems to have no effect.

```sh
bash .petasos/build.sh ios && (cd .petasos && npx e2e run --target ios)
```

- Run one test while working on it: `npx e2e run --target ios tests/login.e2e.ts`.
- Run both platforms before saying that a change works.
- To see a screen, call `app.screenshot(name)` in the test and open the file that the run prints. `--video on` records a video and is much slower.
- When only a test, `network.ts` or `e2e.config.ts` changed, do not build again.
- The clock is virtual. Never add real waits. Assert on what appears.

## When it fails

| What you see | What to do |
|---|---|
| `FAIL launch`, or `APP_CRASHED` | Read the first JavaScript error in the output. Most often a native module is missing, see below. Run without `--quiet` for the app's log |
| `Not in petasos: X.y` | The app used native code without a stand-in. The test fails even when the app caught the error, because a phone would have gone on differently. Add a stand-in for each name. If the app does not have the module on a phone of this platform either, write `__petasos.absent.add('X')` instead |
| `Not in petasos: native view X` | The app shows a native view that is an empty box here. If the tests do not need what it shows, such as an ad or an animation, add `__petasos.empty.add('X')` to the stand-ins, and tell the user which views you accepted. If a user reads or presses something in it, test that screen on a device. Do not accept it only to get a pass |
| The report lists a module under `turboModules` or `missingModules` | Usually fine: the app asked whether it is there and can do without. Check it when a feature is missing that the phone has |
| `Host failed: spawn ... ENOENT` | The host is not built, or the engine was copied and not linked. With bun use `link:` in front of the path |
| Error about Nitro, Worklets or Unistyles at start | Run `scripts/build-native.sh` for this app |
| An empty or loading screen | A request had no answer. Look for it in the log and add it to `network.ts` |
| An element is not found | It may be off screen or behind a sheet, as on a device. Use `scrollUntilVisible` on the list or scroll view, and look at the tree in the trace |
| A tab is not found on iOS after scrolling | The tab bar gets smaller while scrolling down when the app asks for it. Swipe up first: `swipe({ direction: 'up', momentum: 'fast' })` on the scroll view |
| `UNSUPPORTED_CAPABILITY` | The engine lacks that call, for example `scrollTo`. Use `swipe` or `scrollUntilVisible` |
| `toContainText` sees an empty text | The text belongs to a child: `getByTestId('banner').getByText('...')` |
| The message is hidden in a long log | Run step 6 of the setup without `--quiet` |
| It passes here and fails on a device, or the other way round | Compare both with `engine/compare.mjs`, see `engine/README.md`. It may be a bug in petasos |

Do not change the app only to make petasos pass, and do not weaken a test. If petasos behaves differently from a device, tell the user and suggest an issue at https://github.com/kazutoyo/petasos/issues. Leave out the app's name, code and addresses.

## Write a stand-in

A stand-in is the JavaScript half of a native module that petasos does not have. Put those of the app in `.petasos/stand-ins.js`, which runs before the app. Answer as a freshly installed app on a phone would, and read the library's native source or types for names and values. A type does not say what a function answers. If there is only a type, ask the user, or leave the function out so that the test fails and names it. Do not invent a success that hides a problem: purchases, ads and logins should answer "nothing there".

Start from a draft. It names the native source of each module on both platforms and lists its functions with their lines:

```sh
node "$PETASOS/src/draft.mjs" . MyExpoModule MyAnalytics >> .petasos/stand-ins.js   # without a module it lists all of them
```

Every function is a comment, so using it still fails the test. Open the source at the line, and add an entry only for the functions that the app uses and whose answer you found there. The draft comes from a text search, so it can miss a function or list a helper. For a module that autolinking puts on one platform only, it marks the module as absent on the other.

```js
(() => {
  const { expoModule, ignore, modules } = __petasos, ios = __petasosConfig.platform === 'ios'

  // An SDK that only sends, such as analytics. The listed functions do nothing. List only those whose result the app does
  // not use, and give the others an answer. Any other function makes the test fail.
  ignore('MyAnalytics', ['init', 'track', 'setUser'], { isEnabled: () => false })

  // A module from requireNativeModule('MyExpoModule'). A function without an entry throws and names itself.
  expoModule('MyExpoModule', { version: '1.0', load: async () => [] })

  // A module from NativeModules or TurboModuleRegistry. Here too a function without an entry fails. Write `name: undefined`
  // for a function that the app checks for and the native module does not have.
  modules.MyModule = { getConstants: () => ({}), addListener() {}, removeListeners() {}, open: async () => null }
})()
```

`expoModule` with a known name changes single entries of petasos' own stand-in, for example the `manifest` of `ExponentConstants` when the app reads its settings from there. See `$PETASOS/src/modules` for larger examples, also of native views. Build again after a change.
