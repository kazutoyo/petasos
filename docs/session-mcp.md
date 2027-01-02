# Session MCP bridge

`petasos mcp [--session name]` connects an MCP client to a Petasos session that is already running. It speaks MCP over newline-delimited JSON-RPC on standard input and standard output. It does not start or bundle the app by itself.

Start the session first:

```sh
petasos serve
```

Then configure the MCP client to run this command in the app directory:

```sh
petasos mcp
```

For a named session, use the same name for `serve` and `mcp`:

```sh
petasos serve --session main
petasos mcp --session main
```

Run `petasos mcp` from the same app directory as `petasos serve`; the session endpoint is scoped to that project.

The bridge only forwards the typed session operations below. It has no shell, command execution, file access, or arbitrary Petasos CLI command tool.

## Protocol

The server implements these MCP methods:

- `initialize`
- `notifications/initialized`
- `ping`
- `tools/list`
- `tools/call`

Tool calls are serialized because the running native host has one command stream. A tool execution failure is returned as an MCP tool result with `isError: true`; malformed JSON-RPC messages and invalid tool arguments are returned as JSON-RPC errors.

## Tools

Selectors are typed objects. Use exactly one of these forms:

```json
{"ref": "@e2"}
{"label": "Log in"}
{"testId": "login-button"}
{"role": "button", "label": "Log in"}
```

`role` can also be used without `label` when the role is unique. Refs come from `snapshot` or `find` and can become stale after the screen changes. A typed `label` is always literal, even when its text looks like an `@eN` ref or starts with `--`.

Most action tools accept:

- `interactive` (`boolean`): return interactive controls only.
- `diff` (`boolean`): return semantic changes instead of a full snapshot.

### `snapshot`

Read the current semantic snapshot.

```json
{"interactive": true}
```

### `diff`

Read changes since the session started, the last snapshot, or the last diff.

```json
{"interactive": true}
```

### `find`

Find exactly one visible element.

```json
{"selector": {"testId": "login-button"}}
```

### `press`

Press a visible control.

```json
{"selector": {"role": "button", "label": "Log in"}, "diff": true}
```

### `fill`

Replace the text of an editable input.

```json
{"selector": {"testId": "password"}, "value": "correct horse battery staple"}
```

Fill values may be arbitrary strings, including text that starts with `--`; the bridge preserves them as values rather than selector or output options. Fill values are redacted from bridge responses and errors. Redaction does not rename fixed response schema keys such as `nodes`, `ref`, or `label`, even if the submitted value has the same text. Avoid using real credentials in tests.

### `wait`

Wait for a selector to be visible, hidden, or enabled:

```json
{"selector": {"label": "Welcome"}, "condition": "visible", "timeout": 5000}
```

`condition` is `visible` by default and can be `visible`, `hidden`, or `enabled`. `timeout` is virtual milliseconds from 0 to 60000.

Wait for the semantic tree to stop changing:

```json
{"idle": true, "timeout": 5000}
```

### `scroll`

Scroll in a direction, optionally inside a scrollable container:

```json
{"direction": "down", "container": {"testId": "settings-list"}}
```

Scroll down until a target appears:

```json
{"until": {"label": "Item 300"}, "container": {"testId": "settings-list"}}
```

### `advance`

Advance virtual time by 0–60000 milliseconds:

```json
{"ms": 500}
```

## Result shape

Successful tools return the parsed session response as `structuredContent` and as JSON text content. Snapshots contain semantic nodes, viewport and keyboard state, unsupported native modules, omissions, and unanswered network requests. Diff responses contain `changes` entries with `type` values `added` or `removed`.
