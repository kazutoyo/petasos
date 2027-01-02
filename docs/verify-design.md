# Petasos v0.6.0 Design: `petasos verify`

Status: Design proposal (`feat/verify-matrix`)
Target release: `0.6.0`
Independent of PR #71 (`example/pressing`) — no dependency on it.

## 1. Goal and Scope Boundaries

`petasos verify` adds an Expo Exact-inspired, agent-first verification loop to Petasos: a single deterministic command that checks a React Native or Expo screen (and optional repeatable user flow) across an isolated matrix of iOS/Android devices and `fontScale` values, asserting that critical user controls remain reachable and actionable—most notably catching Dynamic Type / large-text regressions where a primary CTA (such as **Add to bag**) is pushed below the viewport or clipped by a non-scrollable parent at `2x` text while passing when wrapped in a `ScrollView`.

It preserves Petasos's core invariants ([RFC 0001](rfcs/0001-headless-host.md), [roadmap.md](roadmap.md), [skills/petasos/SKILL.md](../skills/petasos/SKILL.md)):

- **Honest about runtime**: Every report explicitly identifies `runtime: "petasos-headless"` and never claims real-device verification.
- **Fail-closed**: Fatal JS crashes and unmocked native modules/views always fail a case.
- **Offline by default**: Requests are answered by `petasos/network.mts`; nothing calls production servers.
- **Process-isolated cases**: Every `(device, fontScale)` cell runs in a fresh host process with isolated persistent storage.
- **Zero secret leakage**: Fill values, `${PETASOS_SECRET_*}` values, URL query/credentials, and `secureTextEntry` contents never appear in text/JSON output, failure evidence, or screenshots.

### Scope Tiers

| Tier | Scope | Shipping in v0.6.0? |
|---|---|---|
| **P0 (Core)** | `petasos verify` matrix over isolated iOS/Android devices and `fontScale`; optional repeatable flow; explicit reachable-control checks (direct or via bounded scroll); deterministic text/JSON output & exit codes (`0`/`1`/`2`); structured, redacted failure evidence + failure screenshots; verification agent skill; unit & integration tests with failing and passing fixtures. | **Yes (required)** |
| **P1 (Optional Diagnostics)** | Opt-in `--diagnostics` flags (`clipping`, `overlap`, `labels`, `replay`, `screenshots`) and `--fail-on` promotion; schema slots reserved in v0.6.0, default OFF so P0 has zero heuristic false positives. | **Contract reserved; follow-up after P0** |
| **P2 (Explicit Backlog)** | Autonomous UI exploration/crawling, RTL (`I18nManager.isRTL`) matrix axis, cross-commit / device visual regression diffing, CI templates / bots / hosted dashboards, nonlinear iOS Dynamic Type text-style categories beyond `fontScale`. | **No (out of scope)** |

---

## 2. Reuse & Limitation Analysis of Existing APIs

Before adding new code, each existing subsystem was audited against P0 requirements:

| Module & Symbols | What `verify` Reuses | Limitations & Required Adjustments |
|---|---|---|
| `src/device.mts` (`DEVICE_PRESETS`, `resolveDeviceOption`, `mergeDeviceEnvs`, `parseDeviceEnv`, `resolveClockOption`) | Reuses all 5 device presets (`iphone-17`, `iphone-se`, `ipad-pro`, `pixel-9`, `pixel-tablet`), JSON device overrides, `colorScheme`, `insets`, `clock`, and positive-number validation for `fontScale` (`src/device.mts:81`). | `resolveDeviceOption` accepts any positive `fontScale`; `verify` should bound `fontScale` to `[0.5, 4.0]` to catch typos like `200`. On Linux, Apple fonts are absent (`src/cli.mts:115`, RFC 0001), so default devices must be Android-only on Linux (`['pixel-9']`) vs `['iphone-17', 'pixel-9']` on macOS, with an explicit warning if an iOS device is requested on Linux. |
| `src/project.mts` (`findProject`, `bundle`, `host`, `networkOf`, `websocketOf`, `bundlePathOf`) | Reuses `findProject`, `networkOf`, `websocketOf`, `bundlePathOf`, and the SHA-256 cached Metro+`hermesc` pipeline so a 4-case matrix bundles **at most once per unique platform** (ios/android). | `host()` (`src/project.mts:89`) and `bundle()` (`src/project.mts:102`) are currently module-private; export thin wrappers (`prepareProjectHost`, `prepareProjectBundle`). `explore()` (`src/project.mts:210`) is hardcoded to `open.mjs` and overwrites `build/<platform>.png`; do **not** reuse `explore()`. |
| `src/session.mts` & `src/session-lifecycle.mts` (`serve`, `endpoint`, `acquireSessionOwnership`) | Do **not** route `verify` over Unix sockets or `petasos serve`. Reuse `src/session-redaction.mts` (`redactSessionJson`, `redactedErrorMessage`). | Interactive session sockets + lockfile ownership generations are designed for long-lived multi-command CLI/MCP sessions, not short-lived matrix runs; adding a socket hop adds process overhead, lock cleanup risk on `SIGKILL`, and blocks internal diagnostic calls. Spawn `fantom_tester` directly per case (like `src/run.mts:22` and `adapters/e2e/host.ts:32`). |
| `src/semantic.mts` & `src/session-actions.mts` (`semanticTree`, `act`, `parseSession`, `required`) | Reuses `semanticTree()`, `parseSession()`, `required()`, and `act()` verbatim in-process for flow steps and scroll gestures. | `act()`'s `scroll until` (`src/session-actions.mts:199-213`) stops as soon as `select(screen, target)` finds *any* visible node—even a 1pt sliver or a button covered by a sticky bar—and has no off-screen diagnosis on failure. `verify` needs its own reachability evaluator built on `observe` + `swipe` + `explain`/`inspect` + mounted-tree diagnosis. |
| `src/session-flows.mts` (`createFlows`, `replaySecrets`) | Reuses `replaySecrets(path)` (validates flow file and reads only referenced `PETASOS_SECRET_*` env vars) and `createFlows({project, tree, read, execute, parseSession, required})` verbatim! | `createFlows` is completely decoupled from Unix sockets. Only constraint: forbid `screenshot` steps inside a verify flow from escaping the run's artifact directory (or resolve relative paths into the case's artifact directory). |
| `src/session-inspect.mts` & `src/driver.js` (`inspect`, `explain`, `describe`, `hitDiagnosis`, `visibleRect`, `scrollInfo`) | Reuses `launch({redactSecure: true})`, `observe({semantic: true})`, `inspect`, `explain`, `swipe`, `report`, `screenshot`, and native `fontScale` wiring (`host.startSurface(w, h, scale, device.fontScale ?? 1, 0, 0)` at `src/driver.js:2031`, `DeviceInfo` at `src/driver.js:209`, `Unistyles` at `native/Unistyles.cpp:81`, `PlatformText.inc:224`). | **Key limitation**: `describe()` (`src/driver.js:1236-1276`) omits nodes where `seen.width <= 0 || seen.height <= 0` (`gone = true`), so off-screen or completely clipped controls are **absent from `observe()`**. `session-inspect.mjs` also cannot inspect non-control semantic nodes (`no-host-reference`, `src/session-inspect.mts:27`). Solution: add one ~55-line read-only `diagnoseTarget` command in `src/driver.js` (pure JS, no C++ host rebuild needed) that scans mounted `byTag` fibers on failure. |
| `src/session-diagnostics.mts` (`createSessionDiagnostics`, `sanitizeDiagnosticText`, `sanitizeDiagnosticUrl`) | Reuses per-case bounded, redacted console log history (`LOG_LIMIT = 200`), redacted network history, and URL secret stripping. | Currently `run.mjs` only invokes `diagnostics.recordConsole` / `diagnostics.answer` when `--serve` is set. `verify-runner.mjs` wires `createSessionDiagnostics({secrets})` unconditionally for every case. |
| `native/Host.cpp` (`Files`, `StateModule`) | Reuses automatic temporary per-process `Files` directory (`native/Host.cpp:39-49`) when `PETASOS_FILES_DIR` is unset, and `StateModule::getEnv` (`native/Host.cpp:96-102`) which reads `PETASOS_DEVICE` and `PETASOS_CLOCK`. | If the caller's shell has `PETASOS_FILES_DIR` set, cases would share persistent MMKV/permissions/storage state. `verify-runner.mjs` **must** `delete caseEnv.PETASOS_FILES_DIR` so every case starts clean. |

### Native `fontScale` Fidelity Check

Verified in the current repository:

- `src/driver.js:56-62` reads `PETASOS_DEVICE` via `PetasosState.getEnv` **before** app JS executes, so `Dimensions.get('window').fontScale` (`src/driver.js:209`), `PixelRatio.getFontScale()`, `Unistyles` (`native/Unistyles.cpp:81`), and `react-native-device-info` (`src/modules/libraries.js:22`) all see the case's `fontScale` at module load time.
- `src/driver.js:2031` calls `host.startSurface(device.width, device.height, device.scale, device.fontScale ?? 1, 0, 0)`, which feeds Fabric's `context.fontSizeMultiplier` (`native/fantom.patch:950`) and `PlatformText.inc:224` (`getFontSizeMultiplier`), respecting `allowFontScaling` and `maxFontSizeMultiplier` (`native/fantom.patch:480-493`).
- **Known limitation (document honestly)**: `fontScale` models React Native's uniform font-size multiplier; it does not simulate nonlinear iOS UIKit `UIFontMetrics` dynamic text styles or OS-level navigation bar height scaling.

---

## 3. Concrete CLI Contract

```text
petasos verify [link] [options]
```

### P0 Options

| Flag | Type / Repeatable | Default | Rules & Semantics |
|---|---|---|---|
| `[link]` | positional URI | none | Optional deep link matching `/^[a-z][a-z0-9+.-]*:/i` (same as `petasos open`). |
| `--config <path>` | single path | none | Load a versioned JSON verify config (Section 4.1). No implicit auto-discovery so ad-hoc runs stay predictable. CLI flags override config values. |
| `--device <preset\|json>` | repeatable (or comma-separated presets) | macOS: `iphone-17`, `pixel-9`<br>Linux: `pixel-9` | If value starts with `{`, parsed as one JSON device override; otherwise split on `,` and resolved via `resolveDeviceOption`. |
| `--font-scale <n>` | repeatable (or comma-separated) | `1, 2` | Finite numbers in `[0.5, 4.0]`. Deduplicated preserving order. |
| `--color-scheme <light\|dark>` | single | device default (`light`) | Overrides `colorScheme` for every matrix device. |
| `--flow <path>` | single path | none | Repeatable JSON flow file (`session-flows.mjs` format). Executed in every case after launch+settle and before reachable checks. `${PETASOS_SECRET_*}` resolved upfront from invoking `process.env`. |
| `--reachable <selector>` | repeatable | `[]` (launch/flow smoke check only) | Explicit control that must be uniquely matched, unclipped, and hit-test actionable (directly or via bounded scroll). Selector syntax below; **`@eN` refs are rejected**. |
| `--scroll-container <selector>` | single | auto (viewport / visible vertical `scrollview`) | Optional explicit scroll container for `--reachable` sweeps. |
| `--max-scrolls <n>` | integer `0..50` | `12` | Max scroll swipes per direction during reachability checks. `0` checks initial viewport only (no scrolling). |
| `--settle-ms <ms>` | integer `0..30000` | `3000` | Virtual time advanced after `launch` in `500ms` steps (matching `open.mjs`). |
| `--timeout <ms>` | integer `1000..120000` | `30000` | Per-case wall-clock deadline. |
| `--concurrency <n>` | integer `1..4` | `1` | Max parallel host processes. Default `1` keeps memory low on 1-CPU/2GB containers and avoids CPU contention. Output order is always deterministic matrix order. |
| `--clock <iso\|ms>` | single | unset | Deterministic wall clock (`resolveClockOption`). |
| `--initial-props <json>` | JSON object | unset | Passed to `launch({initialProps})`. |
| `--modules <spec>` | single | auto | Forwarded to `resolveModules` / `bundle`. |
| `--allow-mismatch` | boolean | `false` | Forwarded to host compatibility check. |
| `--artifacts-dir <dir>` | single path | `<project>/build/verify/<run-id>` | Directory for failure screenshots (and P1 all-case screenshots). |
| `--json` | boolean | `false` | Emit deterministic JSON report to `stdout` (bundling logs routed to `stderr` or suppressed). |

### Selector Grammar (`--reachable` and `--scroll-container`)

Reuses `src/session-flows.mts:428-438` so agents use one consistent syntax:

- `id:<testId>` or `#<testId>` → `{ testId }`
- `label:<label>` → `{ label }` (literal even if it starts with `--` or looks like `@e1`)
- `role:<role>/<label>` → `{ role, label }`
- `role:<role>` → `{ role }`
- `<plain>` → `{ any: plain }` (matches `testId === plain || label === plain`; ambiguity fails)
- `@e<N>` → **rejected with exit code 2** (ephemeral session refs are invalid across isolated matrix runs).

### P1 Reserved Flags (Not Required for P0, Accepted/Validated in Schema)

- `--diagnostics <list>`: comma-separated subset of `clipping,overlap,labels,replay,screenshots` (default empty). In P0, if P1 analyzers are not yet implemented, fail fast with exit code `2` naming unsupported diagnostic(s) rather than silently ignoring them.
- `--fail-on <list>`: comma-separated diagnostic kinds promoted from `warning` to `error` (default empty).

### Exit Codes

| Code | Meaning | `--json` Output |
|---|---|---|
| `0` | All matrix cases passed (no crashes, no unsupported native code, flow succeeded, all reachable checks passed, no error-severity diagnostics). | Full `VerifyReport` JSON (`ok: true, exitCode: 0`) on `stdout`. |
| `1` | Verification executed, and ≥1 case failed. | Full `VerifyReport` JSON (`ok: false, exitCode: 1`) on `stdout`. |
| `2` | Usage error, invalid config/selector/flow, missing `PETASOS_SECRET_*`, missing `petasos/` setup, incompatible host, or bundle/pack failure. | Structured `{ schemaVersion: 1, ok: false, exitCode: 2, error: { code, message } }` on `stdout` (or plain error on `stderr` in text mode). |

---

## 4. Concrete Data Contracts

### 4.1 Config File Schema (`--config petasos/verify.json`)

```json
{
  "version": 1,
  "link": "myapp://product/42",
  "devices": ["iphone-se", "pixel-9"],
  "fontScales": [1, 2],
  "colorScheme": "light",
  "clock": "2026-06-01T12:00:00Z",
  "initialProps": {},
  "flow": "flows/open-product.flow.json",
  "settleMs": 3000,
  "timeoutMs": 30000,
  "maxScrolls": 12,
  "checks": {
    "reachable": [
      "id:add-to-bag",
      {
        "selector": "Add to bag",
        "scrollContainer": "id:product-scroll",
        "maxScrolls": 15,
        "allowDisabled": false
      }
    ]
  },
  "diagnostics": [],
  "failOn": []
}
```

Validation rules:
- Top-level object must have `version: 1`. Unknown keys at any level are rejected (exit code `2`).
- Relative `flow` paths resolve from `dirname(configPath)`.
- `checks.reachable` entries accept either a string selector or `{ selector, scrollContainer?, maxScrolls?, allowDisabled? }`.
- Precedence: **CLI flags override config fields; config fields override defaults.** When `--reachable` is passed on CLI alongside `--config`, CLI `--reachable` replaces `checks.reachable` (explicit, predictable override).

### 4.2 JSON Output Contract (`VerifyReport`, `schemaVersion: 1`)

```ts
export interface VerifyReport {
  schemaVersion: 1;
  ok: boolean;
  exitCode: 0 | 1;
  runtime: 'petasos-headless';
  disclaimer: string;
  project: string;           // relative to cwd
  matrix: {
    devices: string[];       // preset names or custom labels
    fontScales: number[];
  };
  warnings: Array<{ code: string; message: string }>; // e.g. ios-fonts-unavailable-on-linux
  summary: {
    total: number;
    passed: number;
    failed: number;
    durationMs: number;
  };
  cases: VerifyCaseResult[];
}

export interface VerifyCaseResult {
  id: string;                // deterministic, e.g. "iphone-se@2x"
  ok: boolean;
  platform: 'ios' | 'android';
  device: {
    name: string;
    model: string;
    width: number;
    height: number;
    scale: number;
    fontScale: number;
    colorScheme: 'light' | 'dark';
  };
  fontScale: number;
  durationMs: number;
  virtualMs: number;
  failure?: {
    code:
      | 'APP_CRASHED'
      | 'UNSUPPORTED_NATIVE'
      | 'FLOW_FAILED'
      | 'REACHABLE_CHECK_FAILED'
      | 'DIAGNOSTIC_FAILED'
      | 'HOST_EXITED'
      | 'TIMEOUT';
    message: string;
  };
  flow: {
    path: string | null;
    steps: number;
    ok: boolean;
    failedStep?: { step: number; command: string; message: string };
  };
  checks: VerifyCheckResult[];
  diagnostics: VerifyDiagnostic[]; // empty in P0; populated by P1 --diagnostics
  evidence: VerifyEvidence | null; // non-null on failure (or when P1 screenshots enabled)
}

export interface VerifyCheckResult {
  kind: 'reachable';
  selector: string;
  ok: boolean;
  via?: 'initial' | 'scroll';
  scrollSteps: number;
  scrollMoved?: boolean;
  reason?:
    | 'unmounted'
    | 'off-screen-unreachable'
    | 'clipped'
    | 'covered'
    | 'disabled'
    | 'transparent'
    | 'zero-sized'
    | 'ambiguous'
    | 'not-a-control'
    | 'scroll-container-not-found'
    | 'scroll-container-not-scrollable';
  target?: {
    role: string;
    label?: string;
    testId?: string;
    bounds: { rect: Rect; visibleRect: Rect };
  };
  diagnosis?: TargetDiagnosis; // present on failure
}

export interface TargetDiagnosis {
  mounted: boolean;
  matchCount?: number;
  matches?: Array<{
    identity: { id: string; type?: string; role: string; testId?: string; name?: string; text?: string; secure?: boolean };
    interactive: boolean;
    bounds: { rect: Rect; visibleRect: Rect; viewport: { width: number; height: number } };
    hitTest: {
      actionable: boolean | null;
      reason?: string;
      coveringView?: Record<string, unknown>;
      coveringAncestor?: Record<string, unknown>;
      coveringWindow?: { modal: boolean; frame?: Rect };
    };
    clipping: {
      clipped: boolean;
      edges: Array<'top' | 'bottom' | 'left' | 'right'>;
      visibleRatio: number;
      clippingAncestor?: { id: string; type?: string; role: string; testId?: string; rect: Rect };
    };
    scrollAncestors: Array<{
      id: string;
      testId?: string;
      horizontal: boolean;
      scrollEnabled: boolean;
      canScrollY: boolean;
      canScrollX: boolean;
      frameHeight: number;
      contentHeight: number;
    }>;
    fiber?: { ancestry: string[]; sourceAvailable: boolean; source?: { fileName: string; lineNumber?: number; columnNumber?: number } };
  }>;
}

export interface VerifyEvidence {
  screenshot: string | null;       // path relative to app dir when inside app, else absolute
  logs: Array<{ level: string; message: string }>;
  logsDropped: number;
  unanswered: string[];            // sanitized URLs (no query/hash/credentials)
  unsupported: string[];
  omissions: string[];
  empty: string[];
  unhandledRejections: string[];
}

export interface VerifyDiagnostic {
  kind: 'clipping' | 'overlap' | 'labels' | 'replay' | 'screenshots';
  severity: 'warning' | 'error';
  message: string;
  target?: Record<string, unknown>;
  details?: Record<string, unknown>;
}
```

### 4.3 Deterministic Text Output Format

Matches Petasos's `ok  ` / `FAIL` style (`src/cli.mts:75`, `src/run.mts:231`):

```text
petasos verify (headless host — not a physical device)
  ok    iphone-se @ 1x (ios, 375x667) — Add to bag reachable (initial)
  FAIL  iphone-se @ 2x (ios, 375x667) — Add to bag unreachable (off-screen-unreachable)
        mounted #add-to-bag at y=742..806 (viewport height 667), 0 scrollable ancestors, 0 scroll steps moved
        screenshot: petasos/build/verify/20270102-133700-a1b2/iphone-se-2x.png
  ok    pixel-9 @ 1x (android, 411x923) — Add to bag reachable (initial)
  FAIL  pixel-9 @ 2x (android, 411x923) — Add to bag unreachable (off-screen-unreachable)
        mounted #add-to-bag at y=948..1012 (viewport height 923), 0 scrollable ancestors, 0 scroll steps moved
        screenshot: petasos/build/verify/20270102-133700-a1b2/pixel-9-2x.png

Summary: 2/4 passed, 2 failed (1.4 s)
```

On failure, additionally print concise redacted lines if non-empty:
- `unsupported: <list>`
- `unanswered network: <count> (<first 3 sanitized URLs>)`
- `console errors/warnings: <count> (<first 3 summarized lines>)`

---

## 5. Reachability Evaluation Algorithm

### 5.1 Pass Criteria for a Single Control

A `--reachable` target passes **if and only if all 4 hold**:

1. **Unique logical match**: Exactly 1 logical target matches in the semantic tree (matching `text` leaves inside a pressable/interactive ancestor collapse to that ancestor, mirroring `src/open-actions.mts:153-184`; 2+ distinct matches fail as `ambiguous`).
2. **Interactive control**: Matched node has an interactive role (`INTERACTIVE_ROLES`), `pressable`, or `scrollable` (unless the user explicitly wrote a non-interactive role selector like `role:heading/Title`). Otherwise fail as `not-a-control`.
3. **Hit-test actionable**: `explain` (`hitDiagnosis`) returns `actionable === true` (or `reason === 'disabled'` ONLY when config explicitly sets `allowDisabled: true`).
4. **Unclipped geometry**: `visibleRect.width >= rect.width - 1` and `visibleRect.height >= rect.height - 1` (1pt tolerance for subpixel rounding such as Pixel 9's `411.43` / `2.625` scale).
   - **Why this matters**: Without condition 4, a 52pt button peeking 4pt above the bottom edge of a non-scrollable screen passes `hit(center(visible))` as a **false positive**. With condition 4, a sliver fails cleanly as `clipped` when non-scrollable, and inside a `ScrollView` the sweep performs one more scroll to bring all 52pt into view!

### 5.2 Multi-Phase Sweep (Prevents Cross-Check Scroll Interference)

If a case specifies multiple `--reachable` checks (e.g., a top filter control and a bottom `"Add to bag"` CTA), scrolling for check #1 must not break check #2:

1. **Phase 0 (Initial viewport)**: Observe once (`semantic: true`). Evaluate all checks against the initial post-flow screen. Any check passing all 4 criteria immediately records `ok: true, via: 'initial', scrollSteps: 0`.
2. **Phase 1 (Downward sweep)**: If any checks remain unresolved and `maxScrolls > 0`:
   - Group remaining checks by their effective scroll container (`default` vs explicit `scrollContainer`).
   - For each group, perform up to `maxScrolls` downward swipes (`0.75 → 0.25`, `ms: 300, momentum: false, settle: true`) followed by `read(32)`.
   - For the `default` container: swipe viewport center first; if `moved === false`, check for a visible vertical `scrollview` in `semanticTree` with a smaller visible rectangle than the viewport and swipe inside it.
   - After each swipe, re-evaluate all unresolved checks in the group. Note: if a target appears partially clipped or covered by a sticky bar, keep swiping while `moved === true` so a `ScrollView` can bring it cleanly into view.
   - Stop when all checks pass, `!moved`, or `scrollSteps >= maxScrolls`.
3. **Phase 2 (Upward sweep)**: If unresolved checks remain after Phase 1 and scrolling is enabled (e.g., `--flow` left the view scrolled down), perform up to `maxScrolls` upward swipes (`0.25 → 0.75`), stopping immediately on `!moved`.
4. **Phase 3 (Failure Diagnosis)**: For every still-unresolved check, invoke the read-only `diagnoseTarget` command in `src/driver.js` (scans mounted `byTag` fibers) and classify deterministically:
   - `mounted === false` → `unmounted`
   - `matchCount > 1` → `ambiguous`
   - `!interactive` → `not-a-control`
   - `hitTest.reason === 'disabled'` → `disabled`
   - `hitTest.reason === 'transparent'` → `transparent`
   - `hitTest.reason === 'zero-sized'` → `zero-sized`
   - `hitTest.reason` starts with `'covered by'` or `'no view receives'` → `covered`
   - `hitTest.reason === 'off screen'` → `off-screen-unreachable`
   - `hitTest.reason === 'clipped by an ancestor'` or `clipping.clipped === true` → `clipped`

---

## 6. Safe Lifecycle, Isolation, and Secret Hygiene

### 6.1 End-to-End Lifecycle

1. **Validate upfront (Exit 2, no side effects)**: Parse CLI + `--config`, validate project (`findProject`), devices, `fontScales`, selectors, flow file, and `replaySecrets(flowPath)`.
2. **Prepare host & bundles once per unique platform**: Call `prepareProjectHost` once and `prepareProjectBundle` once per unique platform (`ios`, `android`) in the matrix, reusing `petasos/build/` SHA-256 cache stamps.
3. **Install process signal guards**: Track all active `fantom_tester` children in a `Set`. On `SIGINT`/`SIGTERM`, abort all in-flight cases, end stdin, escalate to `SIGKILL` after 250ms, and exit without leaving orphaned native processes.
4. **Run isolated cases** (default `concurrency: 1`, bounded `1..4`):
   - Build clean `caseEnv`: copy `process.env`, **delete** `PETASOS_FILES_DIR`, `PETASOS_OPEN_ACTIONS_FILE`, and all `PETASOS_SECRET_*` keys; set `PETASOS_DEVICE = JSON.stringify(caseDeviceEnv)` and optional `PETASOS_CLOCK`.
   - Spawn `fantom_tester` directly with per-case `AbortController` + wall-clock timer (`timeoutMs`, default 30s).
   - Launch with `launch({explore: false, url, initialProps, redactSecure: true})`.
   - Step virtual time in `500ms` chunks up to `settleMs` so mocked network responses interleave cleanly.
   - Execute optional `--flow` via `createFlows` using the pre-resolved `secrets` mapping.
   - Run reachability checks (Section 5).
   - Call `report()` (works even after `APP_CRASHED` / `UNSUPPORTED_NATIVE` per `src/driver.js:2168`).
   - On failure (or P1 `screenshots`), capture screenshot atomically (temp dir + rename into `<artifactsDir>/<safe-case-id>.png`, mode `0700` dir) while host is still alive.
   - `finally`: clear timeout timer, abort pending network fetches, stop streams & sockets, close `child.stdin`, escalate to `SIGKILL` after 250ms, `await hostClosed`.
5. **Artifact pruning**: When using the default `<project>/build/verify/<run-id>` directory, keep the 10 most recent run directories and remove older ones so repeated agent loops do not fill disk. Never prune a user-supplied `--artifacts-dir`.
6. **Final redaction & output**: Sort `cases` in deterministic matrix order, pass the entire `VerifyReport` through `redactSessionJson(report, allSecrets)`, emit JSON or text, set `process.exitCode`.

### 6.2 Secret & Privacy Guarantees

| Threat Surface | Defense |
|---|---|
| Flow `${PETASOS_SECRET_*}` & `fill` values | Resolved only via `replaySecrets(flowPath)` in parent; stripped from `fantom_tester` env; added to `secrets` set passed to `createSessionDiagnostics`, `redactedErrorMessage`, and final `redactSessionJson`. |
| `secureTextEntry` inputs | `launch({redactSecure: true})` masks secure fields in screenshots (`src/driver.js:146-151`) and omits values in `describe()` (`src/driver.js:1265`) and `inspectIdentity()` (`src/driver.js:603-610`). |
| URL query strings, tokens, `data:` URIs | Stripped by `sanitizeDiagnosticUrl` and `sanitizeDiagnosticText` (`src/session-diagnostics.mts:34-43`). |
| Raw React props / state | `diagnoseTarget` uses `inspectIdentity` and `fiberAncestry` (names + source locations only; never raw props/state/input values). |
| Unanswered network requests / console logs | Captured (sanitized, bounded to 200 entries) in `evidence` on failure; **not** an automatic P0 hard failure (prevents false positives on unmocked remote images/telemetry while surfacing root causes when a screen stalls on a spinner). |

---

## 7. Implementation Boundaries

Every file below has a single, clear responsibility and respects `tsconfig.json` (`checkJs: true`, `strict: true`, `src/*.mts`):

| File | Change Type | Exact Responsibility & Source References |
|---|---|---|
| `src/driver.js` | Edit (~60 lines) | Add read-only `diagnoseTarget({testId, label, role, any, limit = 5})` to `commands` (next to `inspect`/`explain` at `src/driver.js:2036-2048`). Reuses `byTag`, `find`, `rectOf`, `visibleRect`, `clips`, `parentView`, `isScroll`, `scrollInfo`, `hitDiagnosis`, `inspectIdentity`, `fiberAncestry`, `spoken`, `roleOf`, `isText`. Must omit secure text and never mutate state or advance time. |
| `src/project.mts` | Edit (~15 lines) | Export `prepareProjectHost(appDir, opts)` (wrapping `host()` at `src/project.mts:89`) and `prepareProjectBundle(project, platform, hostInfo, opts)` (wrapping `bundle()` at `src/project.mts:102`). Keep `init`/`build`/`open`/`serve` untouched. |
| `src/verify-config.mts` | New | `VerifyUsageError`, `parseVerifyArgs`, `loadVerifyConfig`, `parseSelector`, `resolveVerifyPlan`. Reuses `src/device.mts` (`resolveDeviceOption`, `mergeDeviceEnvs`, `parseDeviceEnv`, `resolveClockOption`) and `src/session-flows.mts` (`replaySecrets`). Validates bounds, rejects unknown config keys and `@eN` refs, emits Linux iOS warning. |
| `src/verify-runner.mts` | New | Direct host process transport (modeled on `src/run.mts:22-135` + `adapters/e2e/host.ts` timeout/kill discipline), clean `caseEnv` (`delete PETASOS_FILES_DIR` & `PETASOS_SECRET_*`), `createSessionDiagnostics({secrets})`, `createFlows(...)`, multi-phase `checkReachability`, `diagnoseTarget` classification, atomic failure screenshots, signal cleanup reaper. |
| `src/verify.mts` | New | Orchestrates `resolveVerifyPlan` → `prepareProjectHost` → `prepareProjectBundle` (once per unique platform) → bounded-concurrency `runVerifyCase` → artifact pruning → `redactSessionJson` → deterministic text/JSON formatting → `process.exitCode` (`0`/`1`/`2`). |
| `src/cli.mts` | Edit (~15 lines) | Add `verify` to `usage` (`src/cli.mts:9`) and `commands` (`src/cli.mts:62`). Preserve exit code `2` for `VerifyUsageError` (and emit JSON error envelope when `--json` is passed). |
| `src/types.d.ts` | Edit (~80 lines) | Add TypeScript interfaces from Section 4.2 (`VerifyPlan`, `VerifyReport`, `VerifyCaseResult`, `VerifyCheckResult`, `TargetDiagnosis`, `VerifyEvidence`, `VerifyDiagnostic`) so `npm run typecheck` validates all new `.mjs` files. |
| `skills/verify/SKILL.md` | New | Verification agent skill (Section 8). |
| `skills/petasos/SKILL.md` | Edit (~6 lines) | Add short pointer to `petasos verify` and the `petasos-verify` skill for multi-device / `fontScale` / reachability checks. |
| `test/verify-config.mjs` | New | Unit tests (no host binary needed). |
| `test/verify.mjs` | New | Host integration tests with failing and passing fixtures (Section 9). |
| `scripts/check.sh` | Edit (~2 lines) | Run `node test/verify-config.mjs` and `node test/verify.mjs` in CI/local check suite. |

**Explicit non-edits in P0**: Do **not** modify `src/run.mts`, `src/session.mts`, `src/session-lifecycle.mts`, `src/session-mcp.mts`, `native/*`, or `adapters/e2e/*`.

---

## 8. Verification Agent Skill Design (`skills/verify/SKILL.md`)

Frontmatter:
- `name: petasos-verify`
- `description`: Verifies React Native or Expo screens across iOS/Android devices and `fontScale` settings (`1x`, `2x`, etc.) with `petasos verify`, checking that primary controls remain reachable and actionable without a simulator or emulator. Use after UI/layout changes, before claiming accessibility or large-text readiness, or when debugging off-screen/clipped/covered controls.

Key sections in `skills/verify/SKILL.md`:
1. **When to run `petasos verify` vs `petasos open` vs `e2e`**:
   - Use `petasos verify` after layout/styling/screen changes to check multiple device sizes and `fontScale` (`1x`, `2x`) with explicit `--reachable` controls.
   - Use `petasos open` / `petasos serve` for single-screen exploration; use `e2e` for full behavioral test suites.
2. **Standard agent loop**:
   - Run `npx petasos verify --device iphone-se --device pixel-9 --font-scale 1,2 --reachable "Add to bag" --json` (or `--config petasos/verify.json`).
   - Inspect `cases[].checks[].diagnosis` and open `evidence.screenshot` for any failing cell.
   - Map failure `reason` directly to the React Native fix:
     - `off-screen-unreachable` with `scrollAncestors: []` → wrap content in a `ScrollView` / `FlatList` (or move primary CTA into a safe fixed footer that does not cover content).
     - `clipped` → remove fixed `height` / `overflow: 'hidden'` on text/button containers or allow multi-line wrapping (`flexShrink: 1`, `minHeight` instead of `height`).
     - `covered` → inspect `coveringAncestor` / `coveringView` (sticky footer, toast, keyboard) and add bottom padding / `contentContainerStyle` / keyboard avoidance.
     - `unmounted` → check `evidence.unanswered` (missing `network.mts` mock), `evidence.logs`, or selector typo.
   - Re-run the exact same `petasos verify` command to prove the fix passes across all cells.
3. **Safety & honesty rules**:
   - Never weaken `--reachable` checks, lower `fontScale`, or set `allowFontScaling={false}` just to turn red to green.
   - Use test data only; store flow inputs as `${PETASOS_SECRET_*}`; never point `network.mts` at production.
   - Report results as verified in Petasos headless host, noting macOS vs Linux font limits and recommending a real device/simulator check for OS chrome or final visual sign-off.

---

## 9. Test Strategy (Including Failing & Passing Fixtures)

### 9.1 Unit Tests (`test/verify-config.mjs` — no host required)

1. CLI parsing: repeatable `--device` (presets + JSON objects + CSV presets), repeatable/CSV `--font-scale`, `--reachable` selector forms (`id:`, `#`, `label:`, `role:a/b`, plain), `--max-scrolls 0`, `--timeout`, `--concurrency`, `--json`.
2. Rejection with `VerifyUsageError` (exit code `2`): `@e1` refs in `--reachable`, `fontScale <= 0.4` or `> 4`, unknown device preset, unknown `--config` key, wrong config `version`, missing flow file, missing `PETASOS_SECRET_*` env var.
3. Config + CLI precedence: CLI overrides config cleanly; relative `flow` path resolves against config file directory.
4. Platform warning: requesting an iOS device on Linux appends `ios-fonts-unavailable-on-linux` warning without crashing.
5. Exit code `2` with `--json` produces valid JSON `{schemaVersion: 1, ok: false, exitCode: 2, error: {...}}`.

### 9.2 Host Integration Tests (`test/verify.mjs` — requires `.rn` / `PETASOS_RN`)

Reuse the self-contained Metro-bundle module injection pattern from `test/session-inspect.mjs:17-57` (zero external app or PR #71 dependency). Build two compact product-screen fixtures packed via `src/pack.mts` in a temp `petasos/` project:

1. **Failing fixture (non-scrollable parent at `fontScale: 2`)**:
   - Renders a product title, multi-paragraph description (normal `allowFontScaling` default), and `<Pressable testID="add-to-bag"><Text>Add to bag</Text></Pressable>` inside a plain `<View style={{flex: 1, padding: 20}}>`.
   - At `iphone-se @ 1x` (`375x667`) and `pixel-9 @ 1x`: fits on screen → **PASS** (`via: 'initial'`, `scrollSteps: 0`).
   - At `iphone-se @ 2x` (and `pixel-9 @ 2x`): scaled text pushes `#add-to-bag` below viewport height → **FAIL** (`exitCode: 1`, `reason: 'off-screen-unreachable'`, `diagnosis.mounted === true`, `diagnosis.matches[0].scrollAncestors.length === 0`, `evidence.screenshot` exists as non-empty PNG).
2. **Passing fixture (same content inside `<ScrollView testID="product-scroll">`)**:
   - Exact same title, description, and `#add-to-bag` button, wrapped in `<ScrollView>`.
   - At `1x`: **PASS** (`via: 'initial'`, `scrollSteps: 0`).
   - At `2x`: initially off-screen, reached by sweeping down → **PASS** (`via: 'scroll'`, `scrollSteps >= 1`, `target.bounds.visibleRect.height >= target.bounds.rect.height - 1`, `exitCode: 0`).
3. **False-positive & edge-case tests**:
   - **Partial sliver clipping**: Button placed so only 6pt peeks above bottom edge of non-scrollable `<View>` → **FAIL** (`reason: 'clipped'`, NOT a false pass!).
   - **Covered control**: Sticky footer `<View testID="sticky-footer">` covering the button → **FAIL** (`reason: 'covered'`, `diagnosis` names `sticky-footer`).
   - **Unmounted selector**: `--reachable id:does-not-exist` → **FAIL** (`reason: 'unmounted'`, `diagnosis.mounted === false`).
   - **Multi-control reachability**: `--reachable id:size-m --reachable id:add-to-bag` (one top control + one below-the-fold control) both **PASS** in the passing fixture.
   - **Repeatable flow + secret redaction**: Flow fills a normal input and a `secureTextEntry` input using `${PETASOS_SECRET_PASSCODE}`, navigates to the product screen, and checks `--reachable id:add-to-bag` across `1x` and `2x`. Assert the secret value appears **nowhere** in `stdout`, `stderr`, JSON report, console evidence, or errors.
   - **Fail-closed unsupported native module**: Fixture calls an unmocked TurboModule → **FAIL** (`failure.code === 'UNSUPPORTED_NATIVE'`, `evidence.unsupported` non-empty).
   - **Case state isolation**: Fixture increments a persistent counter (via `AsyncStorage` / `PetasosState`) on launch; verify every case starts at count `1` (proving `PETASOS_FILES_DIR` isolation).
   - **Per-case timeout cleanup**: Slow/hanging fake tester with `--timeout 1000` exits cleanly with `failure.code === 'TIMEOUT'` and leaves no lingering child process.

---

## 10. P1 Diagnostics Extension Plan (Post-P0)

Reserved in `VerifyPlan` and `VerifyReport.cases[].diagnostics[]` so P1 requires no breaking schema changes:

1. `clipping`: Walk mounted `RCTText` and interactive host views; flag nodes whose `visibleRect` is smaller than `rect` while inside a non-scrollable clipping ancestor (`overflow: 'hidden'` or fixed height smaller than measured text lines).
2. `overlap`: Compare `visibleRect` pairs of sibling interactive controls; flag when `intersectionArea / min(areaA, areaB) > 0.15` (excluding deliberate ancestor-descendant containment).
3. `labels`: Flag visible interactive controls (`button`, `pressable`, `textbox`, `switch`, `tab`) with empty `label` and `testId` (or empty accessible `name`/`text`/`placeholder`).
4. `replay`: Emit step-by-step flow replay timing and semantic diff counts per matrix cell.
5. `screenshots`: Capture and attach `evidence.screenshot` for passing cases as well as failing cases.

All P1 diagnostics default to `severity: 'warning'` unless explicitly promoted via `--fail-on <kind>`.

## 11. P2 Explicit Backlog (Out of Scope for v0.6.0)

- **Autonomous exploration / crawling**: Agent-guided screen discovery and monkey-testing.
- **RTL matrix axis**: `I18nManager.isRTL` / `forceRTL` layout mirroring (requires native/Yoga direction wiring + real-device oracle validation first).
- **Visual regression diffing**: Pixelmatch baselines across commits (separate from `adapters/e2e/regression`).
- **CI integrations & dashboards**: GitHub Action wrappers, PR comment bots, cloud runners.
- **Nonlinear iOS Dynamic Type categories**: Mapping `UICTContentSizeCategory*` curves beyond uniform `fontScale`.
