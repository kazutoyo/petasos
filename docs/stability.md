# Public Contract & Stability Policy (1.0)

This document defines what is covered by **SemVer 1.0** compatibility guarantees in Petasos, what is considered internal/unstable, and how deprecations and supported environments are handled.

## Covered by SemVer 1.0

In `1.x` releases, changes to the following surfaces are **backwards-compatible** (additive or bug fixes only). Breaking changes require a new major version (`2.0.0`).

### 1. npm Package Exports

Defined in `package.json`:

- `petasos/e2e` — e2e test framework adapter (`petasos()` and its public option/fixture TypeScript types)
- `petasos/e2e/trace` — `traced()` engine wrapper for trace comparison
- `petasos/contracts` — contract recording, instrumentation, parsing, and comparison APIs (`shapeOf`, `createRecorder`, `instrumentModule`, `parseContracts`, `validateContractShape`, `shapeHasLiteralValue`, `compareContracts`, `evaluateCoverageContracts`, and their TypeScript types)
- `petasos/package.json` — package metadata (including `version`)

### 2. CLI Surface

- **Command names and flags** documented in `petasos --help`
- **Version flags**: `petasos --version`, `petasos -v`, and `petasos version` print the exact `package.json` version string to stdout and exit `0`
- **Exit codes**:
  - `0` — success
  - `1` — runtime, test, or verification failure
  - `2` — invalid CLI usage, unknown command, or configuration error
- **Structured `--json` output**: field names and types are additive-only in `1.x`. The `verify --json` report explicitly carries `schemaVersion: 1`.

### 3. MCP v1 Contract (`petasos mcp`)

The stdio MCP server exposed by `src/session-mcp.mts`:

- **Tools (8)**: `snapshot`, `diff`, `press`, `fill`, `wait`, `scroll`, `find`, `advance`
- **Strict `inputSchema`**: each tool declares `additionalProperties: false` and validates inputs against its documented schema
- **Secret redaction**: `fill` values are redacted from the immediate `fill` tool response and error messages. Redaction does not persist across subsequent calls—later `snapshot` calls may expose non-secure filled text in node labels (secure text inputs remain masked).

### 4. Project & File Formats

- **Project directory layout** (`petasos/` or `.petasos/`):
  - `bundle.sh` — app bundling script
  - `network.mts` — network request handler module
  - `mocks.js` / `mocks/*.js` — native module mock files
- **`verify` config file**: `version: 1`
- **Contract files**: JSON array of `ContractEntry` objects, or `{version: 1, allowValues?: string[], entries: ContractEntry[]}`
- **Recorded flow JSON**: flow format produced and consumed by `record`, `replay`, and `verify --flow`

## Not Covered by SemVer 1.0 (Internal / Non-API)

The following surfaces may change in minor or patch releases without a major version bump:

- Unexported `src/*` modules and internal helper functions
- Host IPC JSON protocol (`$$petasos`, `native-call`, `native-contract`, `lc`, `repl-eval-complete`)
- Prebuilt host archive layout (`host.json`, `.rn/`) and source-map sidecar `.hbc.map.json`
- Exact formatting or wording of human-readable CLI output — CI and automation scripts should use `--json`
- Debug and investigation environment variables (`PETASOS_PROFILE`, `PETASOS_NO_NETWORK_WAIT`, `PETASOS_ALLOW_MISMATCH`, `PETASOS_RN`)

## Deprecation & Support Policy

- **Deprecations**: Any public API, CLI flag, or file format field scheduled for removal in the next major version will be marked deprecated with a warning before removal. It will remain supported for the remainder of the current major line.
- **Supported Node.js versions**: Specified by `engines.node` in [`package.json`](../package.json) (currently `^22.23.0 || >=24.8.0`).
- **Supported OS / architectures**: Prebuilt hosts are published for the platform/architecture pairs listed under `sets.*.sha256` in [`host.json`](../host.json) (`darwin-arm64`, `linux-arm64`, `linux-x64`). On Linux, only the `android` platform renders fonts accurately because iOS fonts come with macOS.
- **Supported React Native / Expo SDK versions**: Tested React Native minor lines and compatible native package version mappings are declared in [`compat.json`](../compat.json). Prebuilt native host library sets (e.g., Expo SDK 58 and SDK 59) are pinned in [`host.json`](../host.json).
