# Session lifecycle

`petasos serve` can run several independent sessions for one app. A session is a named, long-lived `run.mjs` process with its own Unix socket and, for non-default names, its own packed-bundle slot.

## Names and endpoints

`src/session-lifecycle.mts` exports:

```js
sessionName(value)       // validated name; undefined -> "default"
endpoint(project, name)  // per-user Unix socket path for project + name
```

Session names are 1–64 letters, numbers, dots, underscores or hyphens and must start with a letter or number. Unicode letters and numbers are accepted. Spaces, path separators, control characters and other punctuation are rejected.

`endpoint(project, name)` canonicalizes `project` with `realpathSync`, hashes the canonical project path and validated session name together, and returns a short path such as:

```text
/tmp/petasos-<uid>/<24 lowercase hex chars>.sock
```

The `/tmp/petasos-<uid>` directory is created with mode `0700`. Like the original session implementation, an existing path must be a directory owned by the current user with no group/other permissions; otherwise endpoint creation throws instead of using an unsafe socket location. Server and client code must both use this function. Do not keep a second copy of the path logic.

## Output and runner flags

`serve` accepts:

```text
--session <name>
--output full|diff|interactive|none
```

The defaults are `--session default` and `--output full`, so an unadorned `petasos serve` keeps the existing behavior. `open` rejects both options; its one-shot output flags are unchanged.

For every served launch, `project.mjs` passes these flags to `run.mjs`:

```text
--session=<validated-name> --output=<mode>
```

For `--output diff` it also passes the legacy `--diff` flag, so older runner/session code that only understands `--diff` keeps working while newer code reads `--output`.

## Session ownership and shutdown

The launcher reserves the canonical project and session name before bundling. A second `serve` for the same pair fails before it can overwrite the bundle or perform startup actions. The reservation stays in place across reloads. Use another session name to run an independent app.

After an unexpected launcher exit, a subsequent launch checks the previous owner and the session socket. If the old runner is still accepting connections, wait for it to exit before retrying. There is no need to delete the socket manually.

Closing or reloading can interrupt an outstanding action. The runner cancels pending network work and allows a short grace period before terminating a stuck host. Unexpected host failures are reported to the caller.

## Build isolation

The default session continues to use the historical artifact:

```text
petasos/build/<platform>.hbc
```

A named session uses a deterministic hashed artifact instead:

```text
petasos/build/<platform>-session-<12 hex chars>.hbc
```

The session name itself is not placed in the path. Because `project.mjs` derives intermediate bundle, asset and cache-stamp slots from the artifact path, concurrent builds for different session names do not overwrite one another. Starting two servers with the same project and session name is still one logical session and is rejected by the session socket listener.

Session screenshots use the same stem: the default remains `petasos/build/session.png`, while a named session writes `petasos/build/session-<same 12 hex chars>.png` unless the caller gives an explicit path.

## Reload contract

The reload command is implemented in the session/router layer. Its contract with the lifecycle layer is:

1. the session server closes in response to `reload`;
2. the runner exits with `process.exitCode = 75` (`RELOAD_EXIT_CODE`);
3. `project.mjs` observes exit code 75, runs the bundle/pack step again, and launches a fresh app with the same link, platform, device, clock, initial props, session name and output mode;
4. this repeats for subsequent reloads until the session closes normally or fails.

`run.mjs` must preserve exit code 75. In particular, its final failure/status normalization must not overwrite an existing `process.exitCode` with `0` or `1`, or the reload loop in `project.mjs` cannot see the reload request.

Initial `--fill` and `--tap` actions run once. After a reload, use explicit session commands to enter credentials or submit a form.
