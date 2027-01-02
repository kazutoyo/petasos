# Session diagnostics

`petasos serve` keeps diagnostics for the lifetime of that one session. They are debugging aids for the app that is open in the session, not a persistent trace format and not a substitute for device verification.

The session CLI commands are:

```text
petasos logs [--json]
petasos network list [--json]
petasos network offline [--json]
petasos network delay <ms> [--json]
petasos network fail <status> [--json]
petasos network reset [--json]
petasos native calls [--json]
petasos native missing [--json]
petasos native coverage [--json]
petasos native contracts [--json]
```

All output is JSON-serializable. In text output the session layer may format it; `--json` returns the object unchanged.

## Console logs

`logs` returns warnings and errors emitted by the app since launch:

```json
{
  "logs": [
    {"level": "warn", "message": "deprecated prop"},
    {"level": "error", "message": "failed to load"}
  ],
  "dropped": 0,
  "limit": 200
}
```

- Only `warn`, `error` and `fatal` entries are retained (`warning` is normalized to `warn`).
- At most 200 entries and 4000 characters per message are retained. `dropped` counts entries discarded after the limit.
- Values entered through `fill` or typing are replaced with `[redacted]` when the log is read. URLs in messages are reduced to scheme, host and path: credentials, query strings and fragments are removed.
- Console text is application-controlled. Petasos cannot recognize every token or password an app chooses to print, so this redaction is a safeguard, not a guarantee that arbitrary secrets cannot appear in console output.

## Network history

`network list` returns HTTP-style requests made through the React Native networking bridge:

```json
{
  "entries": [
    {"id": 1, "method": "GET", "url": "https://example.test/items", "status": 200},
    {"id": 2, "method": "POST", "url": "https://example.test/login", "error": "Network request failed: POST https://example.test/login"}
  ],
  "total": 2,
  "dropped": 0,
  "limit": 200,
  "overrides": {"offline": false, "delayMs": 0, "failStatus": null}
}
```

An entry with neither `status` nor `error` is still pending or was interrupted before completion. `total` counts every request seen by the session, including entries later evicted; `dropped` counts evicted entries.

The history deliberately does not contain request or response headers, request or response bodies, cookies, credentials, query strings or fragments. URLs are scheme, host and path only; a `data:` URL is reduced to `data:` because its payload is body data. Error strings receive the same URL redaction. WebSocket frames are not represented because they have no HTTP method/status shape.

## Network overrides

Overrides are stored only in the runner process for the current session. They are never written to `network.mts`, the bundle, device state or another E2E process. They apply only to requests started after the command; reset does not rewrite history or cancel requests already in flight.

- `network offline` makes every new request fail locally with React Native's normal `Network request failed` shape. The session network handler is not called. These intentional failures are not reported as unanswered mocks.
- `network delay <ms>` accepts an integer from 0 to 60000 and adds that many virtual milliseconds to every new response, including explicit offline/failure responses. It is additive with a response's existing `x-petasos-delay` header.
- `network fail <status>` accepts an integer HTTP failure status from 400 to 599. Every new request receives a synthetic empty response with that status and no headers; the session network handler is not called.
- `network offline` wins over `network fail` while both are set.
- `network reset` clears `offline`, `delayMs` and `failStatus`. It does not erase network history.

Each mutation command returns the current object:

```json
{"overrides": {"offline": true, "delayMs": 250, "failStatus": null}}
```

Because overrides bypass the application-provided network handler, use them to reproduce connectivity and HTTP failure behavior. They are not evidence of what a server would return.

## Native calls

`native calls` returns aggregate invocations of JavaScript-backed native module mocks:

```json
{
  "calls": [
    {"name": "Networking.sendRequest", "count": 2},
    {"name": "RNCAsyncStorage.multiGet", "count": 1}
  ],
  "total": 3,
  "dropped": 0,
  "limit": 512
}
```

Only module names, method names and counts cross the host boundary. Arguments, return values, objects and errors are never recorded. Calls are counted when invoked, whether they later succeed or throw. At most 512 distinct module-method names are itemized; `dropped` is the number of invocations omitted from the itemization after that bound, while `total` remains the full observed count.

## Missing native support

`native missing` exposes the existing runtime report without inventing additional evidence:

```json
{
  "missingModules": ["OptionalMissing"],
  "unsupported": ["native module RequiredMissing"],
  "ignored": ["Analytics.track"],
  "empty": ["EmptyView"],
  "omissions": ["Module.part"],
  "minified": false
}
```

`missingModules` is the runtime's TurboModule lookup list. It can include optional modules that the app probed and handled, so presence there is not proof of a broken screen. `unsupported` is the fail-significant missing support report. `minified` means caught missing-module lookups may be incomplete because the bundle was minified.

## Native coverage and verification

Start a session with `--contracts <file.json>` to attach a contract file for live verification:

```text
petasos serve --contracts contracts/device.json
```

The file may be a JSON array of `ContractEntry` objects or an envelope `{version?: 1, allowValues?: string[], entries: ContractEntry[]}`. It is validated eagerly before the app starts. When attached, the host emits privacy-safe `native-contract` shapes for invoked module mocks (stripping raw values except for entries listed in `allowValues` or containing literal expected values in the contract). Without `--contracts`, no `native-contract` events are emitted.

`native contracts` returns the observed runtime shapes alongside the attached contract metadata:

```json
{
  "entries": [
    {"module": "ExpoDevice", "method": "osName", "source": "simplified", "shape": {"kind": "string", "value": "iOS"}}
  ],
  "attached": {"file": "/abs/path/to/device.json", "count": 1}
}
```

`native coverage` returns invocation coverage plus an explicit verification object:

```json
{
  "verification": {
    "status": "verified",
    "evidence": "device-contract",
    "reason": "All 1 observed session native call(s) matched device-recorded contracts.",
    "file": "/abs/path/to/device.json",
    "checked": 1,
    "matched": 1,
    "deviceMatched": 1,
    "mismatches": [],
    "unverifiedCalls": [],
    "sources": {"device": 1, "native-source": 0, "simplified": 0}
  },
  "coverage": {
    "modules": 2,
    "methods": 2,
    "calls": 3,
    "uncountedCalls": 0,
    "missingModules": 1,
    "unsupported": 0
  }
}
```

Verification states:

- `verified`: at least one observed session call matched a `source: "device"` entry, with no mismatches and no unverified calls.
- `partial`: at least one observed call matched a `source: "device"` entry, with no mismatches, but other observed calls lacked device-recorded evidence (`unverifiedCalls`).
- `mismatch`: one or more observed call shapes differed from the attached contract (`mismatches`). `evidence` is `"device-contract"` if the file contains device entries, or `"contract"` otherwise.
- `unknown`: no contract is attached (`evidence: "none"`), the attached file has no `source: "device"` entries (`evidence: "none"`), or no observed session call matched a device entry (`evidence: "device-contract"`).

`sources` counts checked entries by provenance (`device`, `native-source`, `simplified`). Only `source: "device"` entries count as device verification evidence. Petasos does not infer verification from the fact that a call was counted, a mock exists or a library is listed as tested. `petasos verify-contracts <expected.json> <actual.json>` remains available for offline comparison and accepts both array and envelope contract files.

## Instrumentation limitations

- Counts cover JavaScript-backed native module mocks reached through Petasos' module wrapper. Direct C++ host objects, Fabric/view operations and renderer work are not itemized as module calls.
- A count can include infrastructure used to implement another mock, such as storage initialization, when that infrastructure itself is exposed as a module.
- Calls made before launch are buffered as bounded counts and flushed when the interactive session launch is recognized. Non-session E2E runs do not emit native diagnostic protocol messages.
- Activation uses the standard React Native `RN$AppRegistry` launch path. A runtime that bypasses that path cannot be recognized as an interactive session; counts then stay internal and are not reported.
- Diagnostics are session-local and bounded. Closing or crashing the session discards them.

## Runner integration interface

`src/run.mjs` constructs one diagnostics object per runner and passes its handler as the sixth argument:

```js
await serve(project, call, child, flags, unanswered, diagnostics);
```

The sixth value is an async function:

```js
const result = await diagnostics(request, call);
```

`request` is `{name, args}` where `name` is `logs`, `network` or `native`, and `args` is a string array with transport flags such as `--json` already removed. `call` is the existing serialized host command function and is used only for `native missing` and `native coverage`, where it calls `report`.

The function resolves to the plain JSON object documented above. Invalid names, actions or values throw an `Error` whose message is suitable for the session error response. It never returns class instances, streams, buffers, functions or circular objects.
