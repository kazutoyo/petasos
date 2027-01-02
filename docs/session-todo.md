# Interactive session TODO

See [sessions](session-lifecycle.md), [inspection](session-inspect.md), [diagnostics](session-diagnostics.md), [automation](session-flows.md), [MCP](session-mcp.md) and [clock controls](session-clock.md).

## Available

- [x] Semantic snapshots, interactive filtering, session refs and explicit snapshot diffs
- [x] Find, press and fill by ref, label, test ID or role and name
- [x] Wait for visibility, disappearance, enablement or a stable semantic tree
- [x] Scroll in four directions and scroll down until a target appears
- [x] Per-action diffs and a session default for diff output

## Controls and lifecycle

- [x] Swipe by coordinates, go back, dismiss the keyboard and send keys such as Enter.
- [x] Save a screenshot on demand with secure fields masked.
- [x] Add batch commands and interactive-only or silent session output.
- [x] Reload code and manage named sessions without sharing state across tests.
- [x] Check observed motion, delayed jobs and pending requests alongside semantic stability.

## Reproduction and debugging

- [x] Record and replay actions using stable selectors and placeholders for secrets. Export a flow to e2e.
- [x] Inspect node bounds and explain failed hit tests, including the covering view.
- [x] Inspect React ancestry and source locations from React debug metadata.
- [x] Read console errors and warnings from the current session.
- [x] Inspect redacted network traffic and simulate delays, errors and offline responses.
- [x] Inspect native calls, missing mocks and device verification status.
- [x] Profile React commits and label uncertain causes separately from device performance.

## Automation

- [x] Detect likely forms and fill multiple fields with explicit user-provided values.
- [x] Expose session commands via MCP using the existing session implementation.
- [x] Extend virtual time controls to freeze, set and efficiently skip long intervals.

## Further coverage

- [x] Resolve original source locations via source maps when React debug metadata is absent.
- [x] Expose currently unobservable native timer and animation queues for idle detection.
- [x] Attach device contract evidence to native coverage via `petasos serve --contracts <file.json>` and `petasos native contracts`.
