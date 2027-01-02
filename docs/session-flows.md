# Session automation flows

`src/session-flows.mjs` contains the shared implementation for higher-level interactive-session commands:

- `batch` — run a JSON list of session commands in order
- `forms` — report likely input groups and submit controls
- `fill-form` — fill fields from an explicit mapping
- `record` — record successful actions with stable selectors
- `replay` — replay a recording
- `export` — render a recording as an e2e test source string

The module exports `createFlows` and `replaySecrets`:

```js
const {handle, record} = createFlows({
  project,
  tree,
  read,
  execute,
  parseSession,
  required,
})
```

`replaySecrets(path)` validates a flow file in the invoking client and returns only the `PETASOS_SECRET_*` values that file references. The client transport sends that mapping with a replay request; the session server never reads those variables from its own environment.

`project` is the app working directory. Relative file paths used by the commands are resolved from that directory. `read()` returns the current semantic screen. `required(screen, query)` resolves one semantic node. Nested steps are run as normal serialized session requests with:

```js
await execute(parseSession(name, args))
```

`handle({name, args})` is async and returns JSON-serializable data. `args` does not include `--json`; the session router owns output formatting. `record(request, before, after)` is called by the router after a successful action, with the semantic screens that were current before and after that action. Newly reached targets, such as those reached by a successful wait or scroll, come from `after`. It returns information about whether the action was recorded. Recorder state is held in the `createFlows` closure, so separate sessions and tests do not share state.

## Batch

```text
batch <path>
```

The file is a JSON array of argv arrays. The first item in each argv is the session command name:

```json
[
  ["fill", "--id", "email", "me@example.com"],
  ["fill", "--id", "password", "correct horse battery staple"],
  ["press", "--id", "login"],
  ["wait", "Cart: 0"]
]
```

An optional leading `petasos` in an argv is ignored. A top-level object with a `steps` array is also accepted. Each entry may alternatively be `{ "command": "press", "args": ["--id", "login"] }`. In the explicit object form, `args` are already the command's arguments and are preserved verbatim; a leading `petasos` or repeated command name there is data, not an argv prefix to strip.

Batch steps may use only session commands supported by the interactive session parser: `press`, `tap`, `fill`, `wait`, `find`, `scroll`, `swipe`, `back`, `keyboard`, `key`, `advance`, `screenshot`, `snapshot`, `diff`, `inspect`, `explain`, `profile`, `logs`, `network`, `native` and `clock`. Flow commands cannot be nested, `close` and other lifecycle operations are rejected, and unknown/arbitrary commands are rejected. A batch is limited to 100 steps. Execution stops at the first failure and the error is annotated with the one-based step number. Fill values from the batch are redacted if an underlying error message or serialized step result echoes them.

Positional labels and fill values remain valid for compatibility. Use `--label <label>` for a label-only selector whose text looks like an `@eN` ref or starts with `--`; it is always literal. Use `fill <selector> --value <value>` when the fill value itself looks like an option (for example `--name`). New recordings write `--value` before fill placeholders, while replay and batch continue to accept positional values.

A relative path in a nested `screenshot` step is resolved from the invoking client's current working directory, which the client transport sends as `cwd`. Already-absolute paths are unchanged.

The result is:

```json
{
  "path": "/app/login.batch.json",
  "steps": 2,
  "results": [
    { "step": 1, "command": "fill", "result": { "nodes": [] } }
  ]
}
```

Each `result` is the normal JSON result returned by that serialized session action.

## Form detection

```text
forms
```

The command inspects the current semantic tree and returns likely forms. Containers with a `form` role or a form-like test ID/label group their descendant inputs first. Remaining editable `textbox`/`searchbox` controls are grouped in semantic document order. A strongly named control such as “Log in”, “Submit”, “Save”, “Continue”, “Search”, 「送信」 or 「次へ」 closes a group as its likely submit. If there is no strongly named submit, exactly one nearby button-like control can be reported as a weaker candidate.

Example result:

```json
{
  "forms": [
    {
      "id": "form-1",
      "inputs": [
        {
          "ref": "@e1",
          "role": "textbox",
          "label": "Email",
          "testId": "email",
          "selector": { "testId": "email" },
          "disabled": false,
          "secure": false,
          "placeholder": "you@example.com"
        }
      ],
      "submit": {
        "ref": "@e3",
        "role": "button",
        "label": "Log in",
        "testId": "login",
        "selector": { "testId": "login" },
        "disabled": true,
        "secure": false
      }
    }
  ]
}
```

This is a heuristic structural report. It never guesses or supplies field values. Selectors prefer `testId`, then a unique role+label pair, and finally the current session ref. Refs are ephemeral and are useful only in the current session.

## Explicit form filling

```text
fill-form <path>
```

The canonical mapping is explicit about both selectors and values:

```json
{
  "fields": [
    { "testId": "email", "value": "me@example.com" },
    {
      "target": { "role": "textbox", "label": "Password" },
      "value": "correct horse battery staple"
    }
  ],
  "submit": { "testId": "login" }
}
```

A field selector can use `testId`, `label`, `role` plus `label`, or a current-session `ref` such as `@e4`. The same keys can be top-level field properties or nested under `target`/`selector` (the shape returned by `forms`). Object selectors may combine constraints, such as `testId` and `role`; `fill-form` validates and executes the complete selector object rather than weakening it to only one constraint. Object-form labels are literal even when they look like `@eN` refs or start with `--`.

Two shorthand object forms are accepted:

```json
{
  "fields": {
    "email": "me@example.com",
    "label:Password": "correct horse battery staple"
  },
  "submit": "login"
}
```

or, when there is no `fields` property:

```json
{
  "email": "me@example.com",
  "label:Password": "correct horse battery staple",
  "submit": "login"
}
```

String keys have these forms:

- `id:email` or `#email` — test ID
- `label:Password` — label
- `role:textbox/Password` — role and label
- `@e4` — current session ref
- a plain string — resolved explicitly against the current screen as exactly one visible test ID or label; ambiguity is an error

Every field value must be a string. Fields are filled in file order. `submit` is optional; when present it is pressed with `press`. There is no automatic submit guessing in `fill-form`. At most 100 steps, including the optional submit, are accepted. The command validates that each target is an enabled editable input before filling it.

The result contains the count, whether submission happened, safe selector metadata, and the serialized step results:

```json
{
  "path": "/app/login.form.json",
  "filled": 2,
  "submitted": true,
  "fields": [
    { "step": 1, "command": "fill", "selector": { "testId": "email" } }
  ],
  "results": []
}
```

Errors and serialized step results never include submitted fill values.

## Recording

```text
record start <path>
record stop
```

`record start` begins a recording for that session and immediately creates a versioned JSON file. Steps are also written after every successful action, so the file survives an unclean session end. `record stop` finalizes the file. Starting a second recording while one is active is an error. If the initial file cannot be written, the start fails without activating the recorder, so a corrected path can be used in a new `record start`.

A recording looks like:

```json
{
  "version": 1,
  "steps": [
    {
      "command": "fill",
      "args": ["--id", "email", "--value", "${PETASOS_SECRET_EMAIL}"]
    },
    {
      "command": "press",
      "args": ["--role", "button", "--name", "Log in"],
      "selectors": {
        "target": {"role": "button", "label": "Log in", "labelSource": "name"}
      }
    }
  ]
}
```

Recorded commands are `press`, `tap`, `fill`, `wait`, `scroll`, `swipe`, `back`, `keyboard`, `key` and `advance`. Observations such as `snapshot`, `diff` and `find` are not recorded.

When an action used an ephemeral semantic ref, the recorder resolves it against the pre-action screen and writes a stable selector instead:

1. `--id <testId>` when the node has a test ID
2. otherwise `--role <role> --name <label>` when that role+label pair is unique on the screen

If neither is available, recording that action fails loudly rather than saving an unstable selector. Add a test ID or a unique accessible label in the app. When a flow must serialize a label-only selector, it writes `--label <label>` so labels resembling `@eN` refs or options remain literal.

For a role+label selector the recorder also stores `selectors.target.labelSource` (and, for scroll, `selectors.container.labelSource` when needed). It records whether the semantic label came from the node's accessible `name`, visible `text`, or input `placeholder`. This metadata is what lets export choose the corresponding e2e locator later; it is not secret data.

### Secret placeholders

Every recorded fill value is replaced by an environment-variable placeholder. Raw typed text is never written to the recording. Variable names are derived from the target test ID or label, for example:

- `email` → `PETASOS_SECRET_EMAIL`
- `Password` → `PETASOS_SECRET_PASSWORD`

If the same typed value is used repeatedly it reuses one variable. Different values that derive the same base name receive `_2`, `_3`, and so on. The mapping of actual values exists only in memory while recording and is never saved.

## Replay

```text
replay <path>
```

Replay reads a recording and substitutes `${PETASOS_SECRET_*}` placeholders from the invoking client's `process.env`, then executes steps in order through the same serialized session execution path as interactive commands. Only variables referenced by the validated flow are read and sent over the local session socket. The server's own environment is never a fallback, so restarting or editing the server environment cannot stalely change replay values. For example:

```sh
PETASOS_SECRET_EMAIL=me@example.com \
PETASOS_SECRET_PASSWORD='correct horse battery staple' \
petasos replay login.flow.json
```

A missing variable fails before replay with the variable name. Secret values are redacted from errors and serialized step results. Replay is limited to 100 steps, stops on the first failure, rejects nested flow commands, lifecycle operations and unknown commands. Relative nested `screenshot` paths resolve from the invoking client's current working directory. Replay returns:

```json
{
  "path": "/app/login.flow.json",
  "replayed": 2,
  "results": []
}
```

A plain batch-style JSON argv array can also be replayed, although `record` writes the versioned object form above.

## e2e export

```text
export <path> --format e2e
```

`--format=e2e` is accepted as equivalent spelling. The command does not write the test file; it returns the generated source in JSON:

```json
{
  "path": "/app/login.flow.json",
  "format": "e2e",
  "steps": 2,
  "source": "import { expect, test } from 'e2e'\n..."
}
```

The generated TypeScript uses the repository's e2e vocabulary, for example:

```ts
import { expect, test } from 'e2e'

const secret = (name: string): string => {
  const value = process.env[name]
  if (value === undefined) throw new Error(`Missing environment variable ${name}`)
  return value
}

test("recorded login.flow", async ({ screen }) => {
  await screen.getByTestId("email").fill(secret("PETASOS_SECRET_EMAIL"))
  await screen.getByTestId("login").tap()
  await expect(screen.getByText("Cart: 0")).toBeVisible()
})
```

Export mappings include:

- `press`/`tap` → locator `.tap()`
- `fill` → locator `.fill(secret(...))`
- target `wait` → `expect(locator).toBeVisible()`, `.toBeHidden()` or `.toBeEnabled()`
- `scroll <container> until <target>` → `container.scrollUntilVisible(target)`
- `scroll until <target>` → `screen.scrollUntilVisible(target)`
- plain `scroll` → locator or screen `.swipe({ direction })`
- coordinate `swipe` → `screen.swipe({ from, to, duration? })`
- `back` → `app.back()`; the generated test destructures `{ app, screen }` in that case

Export refuses steps rather than emitting misleading code when there is no equivalent:

- `advance` (e2e advances Petasos virtual time while expectations wait)
- `wait --idle`
- observation-only `find`, `snapshot` and `diff`
- targetless `keyboard` and `key` (Petasos exposes that keyboard capability to e2e engines, but not as a targetless public test fixture)
- session `screenshot` paths (e2e screenshots are artifacts with their own naming)
- ephemeral `@eN` refs
- semantic roles that e2e cannot query, such as Petasos's synthetic `scrollview`, unless the step has a test ID
- role+label selectors without recorded label provenance, because a guessed locator can target the wrong text channel; re-record those flows or use test IDs
- raw fill values, because exported test source must contain secret placeholders rather than secrets

For unique role+label selectors, export uses the recorded provenance: an accessible `name` becomes `screen.getByRole(role, name)` for a standard accessibility role or `screen.getByLabel(label)` for Petasos's synthetic `pressable`/`text` roles, visible `text` becomes `screen.getByText(label)`, and an input `placeholder` becomes `screen.getByPlaceholder(label)`. Test IDs always become `screen.getByTestId(id)` and are the most reliable selector choice.
