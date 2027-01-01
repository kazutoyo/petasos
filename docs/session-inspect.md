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
- source file, line, and column metadata when the bundle carries React debug source metadata

Input values, raw props, and state values are not included. Secure text is never read or printed.

Session refs are assigned to controls. If a non-control semantic node has no stable host reference, the result is structured JSON with `inspectable: false` and guidance to inspect the nearest control.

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
- `covered by another view`
- `no view receives a touch at the visible center`

The explanation is a diagnosis only. It does not try to make the target actionable.

## `profile start` / `profile stop`

Render profiling is opt-in. `profile start` begins recording subsequent React commits; `profile stop` returns a bounded JSON summary. Outside profiling, the driver only performs the hook checks needed to see that profiling is off.

The summary distinguishes:

- `deviceVirtualMs`: virtual device time advanced by commands and timers
- `hostWallMs`: real elapsed time on the machine running the host, including harness and profiling overhead
- `reactReported`: React `actualDuration` when that field exists in the React build

For each component or host fiber with evidence, the report includes count, mounts/unmounts, commit numbers, changed prop keys, and evidence categories. Prop values, state values, and secure input contents are never included.

The evidence is commit evidence from React fiber alternates, not a complete tracer of every function invocation. Reference changes are strong evidence. Context, parent reconciliation, bailout behavior, and in-place mutation can be uncertain or invisible; those cases are explicitly qualified in the report. Production React builds normally do not expose per-fiber render durations.
