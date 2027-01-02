---
name: petasos-verify
description: Checks React Native or Expo screens across isolated iOS/Android devices and fontScale values (1x, 2x, etc.) with petasos verify to confirm that specified controls remain reachable and actionable without a simulator or emulator. Use after UI or layout changes, when checking large-text reachability, or when debugging off-screen, clipped, or covered controls.
---

# petasos verify

`petasos verify` runs a screen (and optional repeatable flow) in isolated `petasos-headless` host processes across a matrix of devices and `fontScale` values. It checks whether the controls you name with `--reachable` stay uniquely matched, interactive, hit-test actionable, and unclipped—catching issues like a primary CTA pushed off screen or clipped at `2x` text.

If the app has no `petasos/` directory yet, set it up first with the `petasos-setup` skill.

## When to use which command

- **`petasos verify`**: Check specified controls and an optional flow across multiple devices and `fontScale` values after layout, styling, or screen changes.
- **`petasos open` / `petasos serve`**: Explore a single screen interactively and inspect its semantic tree or screenshot.
- **`e2e`**: Run full behavioral end-to-end test suites with assertions.

## Check a specific control

Run from the app directory:

```sh
npx petasos verify \
  --device iphone-se --device pixel-9 \
  --font-scale 1,2 \
  --reachable "id:add-to-bag" \
  --json
```

Common options

- `[link]`: Optional deep link URI (for example `myapp://product/42`).
- `--device <preset|json>`: Repeatable or comma-separated presets (`iphone-17`, `iphone-se`, `ipad-pro`, `pixel-9`, `pixel-tablet`) or a JSON override starting with `{`. Defaults: `iphone-17,pixel-9` on macOS; `pixel-9` on Linux.
- `--font-scale <n>`: Repeatable or comma-separated numbers in `[0.5, 4.0]`. Default: `1, 2`.
- `--color-scheme <light|dark>`: Override device color scheme (default: device default `light`).
- `--reachable <selector>`: Repeatable. Each control must pass all four criteria: unique logical match, interactive, hit-test actionable, and unclipped (within 1pt rounding tolerance).
- `--scroll-container <selector>`: Optional explicit scroll container for reachability sweeps.
- `--max-scrolls <n>`: Swipes per direction (`0..50`, default `12`). Use `0` to check the initial viewport only.
- `--settle-ms <ms>`: Virtual time advanced after launch (`0..30000`, default `3000`).
- `--timeout <ms>`: Per-case wall-clock deadline (`1000..120000`, default `30000`).
- `--concurrency <n>`: Max parallel host processes (`1..4`, default `1`). Output stays in deterministic matrix order.
- `--clock <iso|ms>`, `--initial-props <json>`, `--modules <spec>`, `--allow-mismatch`: Deterministic run and build overrides.
- `--artifacts-dir <dir>`: Output directory for failure screenshots (default: `petasos/build/verify/<run-id>`).
- `--json`: Emit structured JSON (`schemaVersion: 1`) on `stdout`.

### Selectors

Use the same syntax for `--reachable` and `--scroll-container`:

- `id:<testId>` or `#<testId>` — match by `testID` (preferred for stability)
- `label:<label>` — exact literal label (safe even if it starts with `--` or `@`)
- `role:<role>/<label>` or `role:<role>` — match by semantic role and optional label
- `<plain>` — match `testID` or `label` (ambiguity fails)

Do not pass `@e1`-style session refs; they are rejected with exit code `2` because every matrix cell runs in an isolated process.

### Config file

Pass `--config petasos/verify.json` for repeatable runs (no implicit auto-discovery; CLI flags override config, and passing `--reachable` on the CLI replaces `checks.reachable`). Relative `flow` paths resolve from the config directory. Unknown keys and missing `version: 1` fail with exit code `2`.

```json
{
  "version": 1,
  "link": "myapp://product/42",
  "devices": ["iphone-se", "pixel-9"],
  "fontScales": [1, 2],
  "checks": {
    "reachable": [
      "id:add-to-bag",
      {
        "selector": "label:Size M",
        "scrollContainer": "id:product-scroll",
        "maxScrolls": 12
      }
    ]
  }
}
```

Set `"allowDisabled": true` on a check entry only when the control is intentionally disabled in that state.

### Exit codes

- `0`: Every matrix cell passed (launch, optional flow, and all `--reachable` checks).
- `1`: Verification ran and at least one cell failed.
- `2`: Usage, config, selector, flow, missing `PETASOS_SECRET_*`, setup, host, or bundle error.

## Repeatable flows

To reach a screen behind navigation or form steps, pass `--flow <path>` (a `session-flows` JSON file). The flow runs in every matrix cell after launch and settle, before `--reachable` checks.

- Each case runs in a fresh host process. Keep mock responses deterministic and avoid shared external state.
- Store sensitive inputs as `${PETASOS_SECRET_*}` in the flow and provide them via environment variables when invoking `petasos verify`. Missing secrets fail upfront with exit code `2`.
- Keep flow `screenshot` steps inside the run's artifact directory.

## Artifact privacy and safety

- **Offline and test data only.** Answer requests in `petasos/network.mts`; never point mocks at production, and bundle with development or test settings.
- Use synthetic values. Screenshots, app logs and ordinary text fields can expose data even when secure fields are masked. Review artifacts before sharing and keep them out of version control.

## Triage failures

In `--json` output, inspect `cases[].failure`, `cases[].checks[]` (`reason`, `target`, `diagnosis`), and `cases[].evidence` (`screenshot`, `unanswered`, `logs`, `unsupported`, `omissions`, `empty`, `unhandledRejections`). Open the failure screenshot for every failing cell.

| Failure / `reason` | Likely cause & fix |
|---|---|
| `off-screen-unreachable` | If `diagnosis.matches[0].scrollAncestors` is empty, wrap the content in a `ScrollView` / `FlatList` or move the CTA into a safe footer that does not cover content. Otherwise check why scrolling stopped moving or increase `--max-scrolls`. |
| `clipped` | Check `clipping.edges` and `clippingAncestor`. Remove fixed `height` or `overflow: 'hidden'` on text/button containers, or allow wrapping (`flexShrink: 1`, `minHeight`). |
| `covered` | Inspect `hitTest.coveringView`, `coveringAncestor`, or `coveringWindow` (sticky bar, toast, modal, keyboard). Add bottom padding / `contentContainerStyle` or fix z-order/positioning. |
| `unmounted` | Check `evidence.unanswered` (missing `network.mts` mock), `evidence.logs`, `flow.failedStep`, or selector typo. |
| `ambiguous` | Tighten the selector with `id:`, `role:<role>/<label>`, or a unique `testID`. |
| `not-a-control` | Target the interactive parent instead of a decorative node. |
| `disabled` | Confirm whether the control should be enabled here. Set `allowDisabled: true` in config only when disabled is the intended state. |
| `transparent` / `zero-sized` | Fix opacity, visibility, or layout dimensions. |
| `scroll-container-not-found` / `scroll-container-not-scrollable` | Check `--scroll-container`, `scrollEnabled`, and content height vs frame height. |
| `FLOW_FAILED` | Inspect `flow.failedStep` and fix the flow step, mock, or app regression. |
| `APP_CRASHED` / `UNSUPPORTED_NATIVE` / `TIMEOUT` / `HOST_EXITED` | Read the first JS error, `evidence.unsupported`, and `evidence.logs`. Add accurate mocks (see `petasos` skill) or run `npx petasos doctor`. |

## Rerun

- Do **not** weaken `--reachable` selectors, remove small devices, lower `--font-scale`, or add `allowFontScaling={false}` just to turn a failure green.
- After fixing the app or mock, rerun the **exact same** `npx petasos verify ...` command to confirm all matrix cells exit `0`.
- When reporting, list the exact command, devices, `fontScale` values, pass/fail counts, `via` (`initial` vs `scroll`), `scrollSteps`, and any warnings.

## Limitations

- **Headless host, not a device.** Always state that verification ran in `petasos-headless`. Never claim real-device verification.
- **Scoped checks only.** Passing `petasos verify` means only that the launch, optional flow, and explicit `--reachable` controls passed for the tested devices and `fontScale` values. Do **not** claim that all UI, visual quality, or accessibility (contrast, screen-reader labels/focus order, touch-target sizes, etc.) is verified.
- **Uniform `fontScale` only.** `fontScale` applies React Native's uniform font-size multiplier. It does not simulate nonlinear iOS UIKit `UIFontMetrics` dynamic type styles or OS-level navigation bar height scaling.
- **Linux font limits.** Apple fonts are unavailable on Linux; requesting an iOS device on Linux emits `ios-fonts-unavailable-on-linux` and defaults are Android-only (`pixel-9`).
- **Out of scope for headless.** OS-drawn chrome (keyboards, permission dialogs, alerts, native sheets/tab bars), Swift/Kotlin/Objective-C code, and performance must be checked on a simulator, emulator, or physical device.
