---
name: petasos
description: Opens a React Native or Expo app in seconds with petasos, without a simulator, emulator or phone, and shows what is on screen as text and as a screenshot. Use to check a change to a screen or a flow, to look at a screen of the app, to run the app's e2e tests with the petasos engine, and to fix a petasos run that fails or reports a missing native module.
---

# petasos

petasos runs a React Native app's production bundle in a command-line program with the real Hermes, Fabric and Yoga. If the app has no `petasos/` directory, set it up first with the `petasos-setup` skill (`/petasos:setup` in the Claude Code plugin), or follow [its steps](https://github.com/kazutoyo/petasos/blob/main/skills/setup/SKILL.md).

**Do not use it** to judge what the operating system draws (keyboard, permission dialogs, exact look of alerts, tab bars and sheets), native code in Swift, Kotlin or Objective-C, or performance. Use a simulator or a phone for those, and say so. The known differences are in [RFC 0001](https://github.com/kazutoyo/petasos/blob/main/docs/rfcs/0001-headless-host.md).

## Rules

- **Never let the app reach a production server.** Requests are answered in `petasos/network.mts`, and the others fail. Do not set `network: 'device'` in an e2e config, which sends real requests from this computer, unless the user asks for it, and only for a development environment.
- Bundle with the app's development or test settings, never with production ones. Do not print the values.
- Never invent what native code answers. A wrong mock hides a problem.
- Do not report a result from petasos as tested on a device.

## Explore a running session

Check `npx petasos --help` for `serve` first. For multiple actions, start `npx petasos serve --session review --output diff` in a separate terminal. Use a unique name for your own session and append `--session review` to each command below, substituting your chosen name.

- Read `snapshot -i --json` for current controls. Use `press` or `fill` with a unique test ID or current ref. For a literal label like `@e1`, use `--label @e1`.
- Use `wait` with an expected element after a transition. Inspect `diff snapshot` for cumulative changes or `explain` for blocked controls.
- After code changes use `reload` and read the new refs. Use `screenshot` for visual checks with test data only.
- Close only the session you started with `close`. Older versions can use the one-shot workflow below.

## Look at a screen

Run it in the directory of the app:

```sh
npx petasos open                                        # the first screen
npx petasos open myapp://settings                       # another screen, by a link that the app handles
npx petasos open myapp://settings --platform android
npx petasos open --fill 'Email' 'alex@example.com' --tap 'Log in'
npx petasos open --fill 'タスク' '牛乳' --tap '追加' --json
```

It bundles the app first, so a change always shows. It waits 3 seconds of the app's own time, runs any `--fill <target> <value>` and `--tap <target>` flags in order (matching exact visible accessible text, label, `testID`, or for `--fill` only, editable input placeholder; failing on missing or ambiguous targets; runner step arguments and caught step errors redact fill values, while app-generated logs/warnings, screenshots, and shell history can still expose input — use test data), prints the final views with their roles, positions and texts, and saves the final `petasos/build/<platform>.png` (even when an action fails, along with the diagnostic report). Look at that picture too. The exit code is 1 when the app did not open, an action failed, or the app used native code without a mock.

Before you say that a change works, open each screen that it touches. Use `--fill` and `--tap` for quick interactive checks; for assertions and repeatable multi-step flows, use an `e2e` test. Always remember that mocks and the headless host can differ from a real device, and state that verification ran in petasos rather than on a device.

## Verify across devices and font scales

Use `npx petasos verify` to check that specific controls stay reachable and actionable across isolated iOS/Android devices and `fontScale` values (such as `1x` and `2x`), optionally after a repeatable `--flow`. Follow the `petasos-verify` skill ([`skills/verify/SKILL.md`](https://github.com/kazutoyo/petasos/blob/main/skills/verify/SKILL.md)) for selectors, config, triage, artifact privacy, and rerun rules. It checks only the controls and states you specify in the headless host—do not claim all UI or accessibility is verified.

## Run a flow with e2e

petasos is an engine for [e2e](https://github.com/e2e-inc/e2e), which is optional. If `e2e.config.ts` has a target with `petasos()`:

```sh
npx e2e run --target petasos                  # all tests. e2e bundles the app first
npx e2e run --target petasos e2e/login.e2e.ts # one file
```

`npx e2e guide writing-tests` explains tests, locators and flags. Steps with `agent.*` need a model and are not needed here. The settings of the engine, videos, and comparing a run with a device are in [petasos for e2e](https://github.com/kazutoyo/petasos/blob/main/adapters/e2e/README.md). To add e2e to an app, ask the user first.

Check a new test once by breaking what it checks, such as an answer in `network.mts`. It has to fail. The clock is virtual, so never add real waits. To see a screen in a test, call `app.screenshot(name)` (saved as a safe readable filename like `01-empty.png` or Japanese labels, with collision suffixing and UUID fallback) and open the file that the run prints.

## When it fails

| What you see | What to do |
|---|---|
| The app did not open, `FAIL launch` or `APP_CRASHED` | Read the first JavaScript error in the output. On a phone the app would have closed too. Most often a native module is missing, see below. In a test, the trace that the run names has the app's log |
| `X.y` is listed as used without a mock, or `Not in petasos: X.y` | The app used native code that petasos lacks. This fails even when the app caught the error, because a phone would have gone on differently. Add a mock for each name. If the app does not have the module on a phone of this platform either, write `__petasos.absent.add('X')` instead |
| `native view X` | The app shows a native view that is an empty box here. If nobody needs what it shows, such as an ad or an animation, add `__petasos.empty.add('X')` to the mocks, and tell the user which views you accepted. If a user reads or presses something in it, check that screen on a device. Do not accept it only to get a pass |
| An empty or loading screen | A request had no answer. The output names it. Add it to `network.mts`. Remote images without an answer stay blank |
| The host is missing, or an error about Nitro, Worklets or Unistyles at start | Run `npx petasos doctor`, which says what to do |
| The app could not be bundled | The error is Metro's. Run `bash petasos/bundle.sh ios /tmp/app.js /tmp/assets` to see all of it |

In e2e tests:

| What you see | What to do |
|---|---|
| An element is not found | It may be off screen or behind a sheet, as on a device. Use `scrollUntilVisible` on the list or scroll view, and look at the tree in the trace |
| A tab is not found on iOS after scrolling | The tab bar gets smaller while scrolling down when the app asks for it. Swipe up first: `swipe({ direction: 'up', momentum: 'fast' })` on the scroll view |
| `UNSUPPORTED_CAPABILITY` | The engine lacks that call, for example `scrollTo`. Use `swipe` or `scrollUntilVisible` |
| `toContainText` sees an empty text | The text belongs to a child: `getByTestId('banner').getByText('...')` |
| It passes here and fails on a device, or the other way round | [Compare both](https://github.com/kazutoyo/petasos/blob/main/adapters/e2e/README.md#compare-with-a-device). It may be a bug in petasos |

Do not change the app only to make petasos pass, and do not weaken a test. If petasos behaves differently from a device, tell the user and suggest an issue at https://github.com/kazutoyo/petasos/issues. Leave out the app's name, code and addresses.

## Write a mock

A mock is the JavaScript half of a native module that petasos does not have. Put those of the app in `petasos/mocks.js`, which runs before the app. Answer as a freshly installed app on a phone would, and read the library's native source or types for names and values. A type does not say what a function answers. If there is only a type, ask the user, or leave the function out so that petasos fails and names it. Do not invent a success that hides a problem: purchases, ads and logins should answer "nothing there".

Start from a draft. `init` adds one for each module that the first screen needs. For others, run the command yourself. It names the native source of each module on both platforms and lists its functions with their lines:

```sh
npx petasos draft . MyExpoModule MyAnalytics >> petasos/mocks.js   # without a module it lists all of them
```

Every function is a comment, so using it still fails. Open the source at the line, and add an entry only for the functions that the app uses and whose answer you found there. The draft comes from a text search, so it can miss a function or list a helper. For a module that autolinking puts on one platform only, it marks the module as absent on the other.

Write after each answer where it comes from: `// from source: ios/MyModule.swift:42`, `// recorded: iPhone 17, iOS 27.2`, or `// simplified: always empty`. Let the user confirm the answers for purchases, logins and permissions.

```js
(() => {
  const { expoModule, ignore, modules, nativeModule } = __petasos, ios = __petasosConfig.platform === 'ios'

  // An SDK that only sends, such as analytics. The listed functions do nothing. List only those whose result the app does
  // not use, and give the others an answer. Any other function makes the test fail.
  ignore('MyAnalytics', ['init', 'track', 'setUser'], { isEnabled: () => false })

  // A module from requireNativeModule('MyExpoModule'). A function without an entry throws and names itself.
  expoModule('MyExpoModule', { version: '1.0', load: async () => [] })

  // A module from NativeModules or TurboModuleRegistry. `nativeModule` merges into an existing mock. Write `name: undefined`
  // (or `__petasos.ABSENT`) for a function that the app checks for and the native module does not have.
  nativeModule('MyModule', { getConstants: () => ({}), addListener() {}, removeListeners() {}, open: async () => null })
})()
```

`expoModule` and `nativeModule` with a known name change single entries of petasos' own mock, for example the `manifest` of `ExponentConstants` when the app reads its settings from there. Larger apps can also split mocks into sorted files under `petasos/mocks/*.js`. See `src/modules` in the package for larger examples, also of native views.
