# Session inspection and render profiling

Interactive sessions can inspect a visible target without changing the app. These commands are read-only: they do not scroll, focus, dispatch events, flush queues, or advance virtual time.

```sh
petasos inspect <selector>
petasos explain <selector>
petasos profile start
petasos profile stop
```

Selectors are the same as other session commands: `@eN`, a label, `--id <testID>`, or `--role <role> [--name <label>]`.

## `inspect <selector>`

Prints JSON for the host view behind the semantic target:

- layout bounds, visible bounds after clipping, viewport, and center point
- safe identity metadata such as role, test ID, accessibility label, type, and secure-input state
- disabled/focused state
- React fiber ancestry from the host view toward the application root
- source file, line, and column metadata when the bundle carries React debug source metadata, or resolved via source map (`resolvedVia: "source-map"`) when React debug metadata is absent and a source map is available

Input values, raw props, and state values are not included. Secure text is never read or printed.

When React `_debugSource` is absent, `inspect` lazily loads the source map sidecar (`<hbc-output>.map.json`, e.g., `android.hbc.map.json` for `android.hbc`) written by `pack.mjs` from an adjacent input map (`<js-bundle>.map`, e.g., `android.js.map` for `android.js`), a relative `//# sourceMappingURL=...` file, or an inline `//# sourceMappingURL=data:application/json;base64,...`. The sidecar stores SHA-256 hashes of the packed input bundle and external map, and fails closed if either file changed since packing. It resolves `_debugStack` generated coordinates after subtracting the prepended runtime `preludeLines`. When no `_debugStack` position is present, it only falls back to locating an unambiguous component definition in the unminified bundle source and mapping that position through the source map. Missing, invalid, or ambiguous mappings fail closed and leave `sourceAvailable` as `false`.

Session refs are assigned to controls. If a non-control semantic node has no stable host reference, the result is structured JSON with `inspectable: false` and guidance to inspect the nearest control.

## Synthetic controls

Some visible controls have no host view of their own: header items such as back buttons, tabs and compact date-picker pills, and the items of operating-system windows such as alert buttons, calendar days and popover dismiss regions. Their ids in the tree are the synthetic ids (`picker-…`, negative numbers, `window-<n>-<key>`) rather than host view tags.

Inspecting or explaining them answers the same shape as for host views, with accurate geometry read from the live synthetic control, plus a `synthetic` field of `header-item` or `window-item`. Because they are not React views, `fiber` is a structured unsupported result instead of an ancestry:

```json
{"supported": false, "reason": "synthetic-control", "detail": "…", "owner": {…}}
```

For header items `owner` is the safe identity of the nearest React view, such as the header or picker the control belongs to. Window items have no owner.

Actionability mirrors the real tap path. A window item is actionable only when a tap at its visible center would reach exactly that item in the top window; an overlapping later item is reported as `covered by another item in the window`, and a window underneath another one as `covered by another window`. Items of a window are not clipped by its frame — a popover dismiss region deliberately covers the whole screen outside the frame.

Synthetic items without a press action (dialog titles, tab bars, header titles) can never receive a tap, so actionability cannot be answered as interception. The diagnosis is then explicit and structured: `actionable` is `null` with `unsupported: {code: "no-press-action", detail: "…"}`.

## `explain <selector>`

Explains whether the target is actionable at its visible center. When derivable, the result names the hit target and the covering view or nearest meaningful covering ancestor. Typical reasons are:

- `disabled`
- `transparent`
- `zero-sized`
- `off screen`
- `clipped by an ancestor`
- `hidden by a containing view`
- `covered by the keyboard`
- `covered by a presented view`
- `covered by a window of the operating system`
- `covered by another window`
- `covered by another item in the window`
- `covered by another view`
- `no view receives a touch at the visible center`

A window of the operating system — an alert, a date-picker popover, a permission dialog — takes every touch while it is open, modal or not: a touch outside a nonmodal window is consumed by the window instead of reaching the app. While one is open, every underlying view and header item explains as `covered by a window of the operating system` with a `coveringWindow` field naming its frame and whether it is modal.

The explanation is a diagnosis only. It does not try to make the target actionable.

## `profile start` / `profile stop`

Render profiling is opt-in. `profile start` begins recording subsequent React commits; `profile stop` returns a bounded JSON summary. Outside profiling, the driver only performs the hook checks needed to see that profiling is off.

The summary distinguishes:

- `deviceVirtualMs`: virtual device time advanced by commands and timers
- `hostWallMs`: real elapsed time on the machine running the host, including harness and profiling overhead
- `reactReported`: React `actualDuration` when that field exists in the React build

For each component or host fiber with evidence, the report includes count, mounts/unmounts, commit numbers, changed prop keys, and evidence categories. Prop values, state values, and secure input contents are never included.

The evidence is commit evidence from React fiber alternates, not a complete tracer of every function invocation. Reference changes are strong evidence. Context, parent reconciliation, bailout behavior, and in-place mutation can be uncertain or invisible; those cases are explicitly qualified in the report. Production React builds normally do not expose per-fiber render durations.
