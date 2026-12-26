---
name: petasos
description: Runs end-to-end tests of a React Native or Expo app in seconds with petasos, a headless host without a simulator, emulator or phone. Use to set petasos up in an app, to check a UI change or a user flow quickly, to look at a screen of the app without a device, to run e2e tests with the petasos engine, and to fix a petasos run that fails or reports a missing native module.
---

# petasos

petasos runs a React Native app's production bundle in a command-line host with the real Hermes, Fabric and Yoga. Tests use the [e2e](https://github.com/e2e-inc/e2e) framework. This skill covers what is special to petasos. For other questions about tests, locators and flags, run `npx e2e guide writing-tests` or `npx e2e guide running` where e2e is installed. Steps with `agent.*` need a model and are not needed here.

**Do not use it** to judge what the operating system draws (keyboard, alerts, permission dialogs, exact look of tab bars and sheets), native code in Swift, Kotlin or Objective-C, or performance. Use a simulator or a phone for those, and say so. The known differences are in [RFC 0001](https://github.com/kazutoyo/petasos/blob/main/docs/rfcs/0001-headless-host.md).

## Rules

- **Never let a test reach a production server.** The engine's default is `network: 'device'`, which sends real requests from this computer. Always set `network` to a function that answers from the test, or to `'none'`. Use real servers only when the user asks for it, and only a development environment.
- Bundle with the app's development or test settings, never with production ones. Do not print the values.
- A passing test says that the JavaScript, layout and events work. Do not report it as tested on a device.
- Install it in `.petasos/` as below unless the user wants it in the app's `package.json`. Do not commit files unless the user asks.
- Never invent what native code answers. A wrong stand-in makes tests pass that should fail.

## Set up an app, once

It needs macOS 14 on Apple silicon or Linux with glibc 2.39 (Ubuntu 24.04), Node 22.23 or later, and an app whose packages are installed. Run everything in the directory of the app. In a monorepo that is not the root.

If the user wants petasos in the project, run `npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 github:kazutoyo/petasos` with the app's package manager, and use `npx petasos`. Otherwise keep it out of git, with an e2e of its own:

```sh
echo '.petasos/' >> "$(git rev-parse --git-path info/exclude)"
mkdir -p .petasos && echo '{"private":true,"type":"module"}' > .petasos/package.json
(cd .petasos && npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 github:kazutoyo/petasos)
.petasos/node_modules/.bin/petasos init
```

Below, `petasos` stands for `npx petasos` or `.petasos/node_modules/.bin/petasos`, and `petasos/` for the directory that `init` wrote.

`init` checks the app, downloads the compiled host, writes the files, opens the app offline, and prints the views on its first screen. Then:

1. **If it says that library versions differ**, the host does not fit the app. Do not change the app's versions for it. A host for this app can be built from a checkout, which needs about 6 GB, 6 minutes, a JDK and parts of the Android SDK. Ask the user first, then follow "Other library versions" in `engine/README.md` of the package.
2. **Look at the picture** that it names. A blank or loading screen usually lacks an answer in `petasos/network.ts`. A request without one fails and the log names it, also for remote images, which then stay blank.
3. **Fill in the stand-ins** that it drafted, see [Write a stand-in](#write-a-stand-in). Then run `petasos report` to look again. Later screens may need more.
4. **Check `petasos/bundle.sh`.** Set the app's test environment there if it has one, for example `export APP_ENV=test`.
5. Run `petasos run`. The generated test only checks that the first screen opens.

On Linux `init` leaves the `ios` target out, because its fonts are missing there. Say that iOS was not checked.

In a new worktree of the app, copy the directory without `node_modules`, `build` and `.e2e`, and install again.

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

```sh
petasos run --target ios petasos/tests/login.e2e.ts   # one test on one platform while working on it
petasos run                                           # everything, before saying that a change works
```

- `run` bundles the app first, so a change always shows. `--no-build` skips Metro when only a test, `network.ts` or `e2e.config.ts` changed.
- To see a screen, call `app.screenshot(name)` in the test and open the file that the run prints. `--video on` records a video and is much slower.
- The clock is virtual. Never add real waits. Assert on what appears.

## When it fails

| What you see | What to do |
|---|---|
| `FAIL launch`, or `APP_CRASHED` | Read the first JavaScript error in the output. On a phone the app would have closed too. Most often a native module is missing, see below. The trace that the run names has the app's log |
| `Not in petasos: X.y` | The app used native code without a stand-in. The test fails even when the app caught the error, because a phone would have gone on differently. Add a stand-in for each name. If the app does not have the module on a phone of this platform either, write `__petasos.absent.add('X')` instead |
| `Not in petasos: native view X` | The app shows a native view that is an empty box here. If the tests do not need what it shows, such as an ad or an animation, add `__petasos.empty.add('X')` to the stand-ins, and tell the user which views you accepted. If a user reads or presses something in it, test that screen on a device. Do not accept it only to get a pass |
| The report lists a module under `turboModules` or `missingModules` | Usually fine: the app asked whether it is there and can do without. Check it when a feature is missing that the phone has |
| The host is missing, or an error about Nitro, Worklets or Unistyles at start | Run `petasos doctor`, which says what to do |
| The app could not be bundled | The error is Metro's. Run `bash petasos/bundle.sh ios /tmp/app.js /tmp/assets` to see all of it |
| An empty or loading screen | A request had no answer. Look for it in the log and add it to `network.ts` |
| An element is not found | It may be off screen or behind a sheet, as on a device. Use `scrollUntilVisible` on the list or scroll view, and look at the tree in the trace |
| A tab is not found on iOS after scrolling | The tab bar gets smaller while scrolling down when the app asks for it. Swipe up first: `swipe({ direction: 'up', momentum: 'fast' })` on the scroll view |
| `UNSUPPORTED_CAPABILITY` | The engine lacks that call, for example `scrollTo`. Use `swipe` or `scrollUntilVisible` |
| `toContainText` sees an empty text | The text belongs to a child: `getByTestId('banner').getByText('...')` |
| It passes here and fails on a device, or the other way round | Compare both with `engine/compare.mjs`, see [engine/README.md](https://github.com/kazutoyo/petasos/blob/main/engine/README.md#compare-with-a-device). It may be a bug in petasos |

Do not change the app only to make petasos pass, and do not weaken a test. If petasos behaves differently from a device, tell the user and suggest an issue at https://github.com/kazutoyo/petasos/issues. Leave out the app's name, code and addresses.

## Write a stand-in

A stand-in is the JavaScript half of a native module that petasos does not have. Put those of the app in `petasos/stand-ins.js`, which runs before the app. Answer as a freshly installed app on a phone would, and read the library's native source or types for names and values. A type does not say what a function answers. If there is only a type, ask the user, or leave the function out so that the test fails and names it. Do not invent a success that hides a problem: purchases, ads and logins should answer "nothing there".

Start from a draft. `init` adds one for each module that the first screen needs. For others, run the command yourself. It names the native source of each module on both platforms and lists its functions with their lines:

```sh
petasos draft . MyExpoModule MyAnalytics >> petasos/stand-ins.js   # without a module it lists all of them
```

Every function is a comment, so using it still fails the test. Open the source at the line, and add an entry only for the functions that the app uses and whose answer you found there. The draft comes from a text search, so it can miss a function or list a helper. For a module that autolinking puts on one platform only, it marks the module as absent on the other.

Write after each answer where it comes from: `// from source: ios/MyModule.swift:42`, `// recorded: iPhone 17, iOS 27.2`, or `// simplified: always empty`. Let the user confirm the answers for purchases, logins and permissions.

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

`expoModule` with a known name changes single entries of petasos' own stand-in, for example the `manifest` of `ExponentConstants` when the app reads its settings from there. See `src/modules` in the package for larger examples, also of native views.
