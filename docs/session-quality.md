# Session quality tests

This repository has a small, host-independent quality suite for interactive-session logic. It is separate from `npm test` and `scripts/check.sh`: those commands are unchanged and still run the adapter and device-host checks.

## Toolchain

The root development dependencies pin these versions:

- Vitest `4.1.12` (a stable Vitest 4 release supported by Mutator)
- Mutator `@mizchi/mutator` `0.5.15`
- Oracle helpers `@tanstack/oracles` `0.0.11`
- Property generators `fast-check` `4.11.1`

The package's Node engine range is unchanged (`^22.23.0 || >=24.8.0`). Mutator itself requires Node 24 or newer, so run the mutation commands on Node 24+ even though the package also supports Node 22 for normal use.

## Unit tests

```sh
npm run test:quality
```

Vitest is configured by `vitest.config.mjs` and discovers only `test/quality/*.test.mjs`. It does not collect the repository's existing host-dependent `test/*.mjs` suites. `test/quality/mutations.test.mjs` contains focused boundary tests for:

- session-clock duration and timestamp parsing, command payload validation, result copying, and activity accounting;
- semantic ref stability and non-recycling, control filtering, inherited state, snapshot formatting, interactive projection, and snapshot diffs.

```sh
npm run test:oracles
```

runs only `test/quality/oracles.test.mjs`. That file and `docs/session-oracles.md` are maintained separately. Because it is in the same quality-test directory, the broader `npm run test:quality` command also runs it.

## Mutation testing

The focused mutation scope is real production code:

- `src/session-clock.mts`
- `src/semantic.mts`

Run every mutant in that scope with:

```sh
npm run test:mutations
```

Run only mutants in a Git diff with:

```sh
npm run test:mutations:diff
```

By default the diff base is `origin/main`. Choose another committed ref or SHA without editing the script:

```sh
MUTATOR_BASE=<ref-or-sha> npm run test:mutations:diff
```

The equivalent direct form is:

```sh
npm run test:mutations -- --since <ref-or-sha>
```

`mutator.config.mjs` selects the Vitest runner and `vitest.config.mjs`, uses a full dry run, stops starting new mutants after a 600-second time budget, and writes text output plus `.mutator/report/mutation.json`. `.mutator/` is a local cache/report directory and is Git-ignored.

A mutation report is real evidence, not a synthetic score fixture: Mutator rewrites the two production `.mjs` modules in memory, runs the Vitest tests that cover each mutant, and reports `Killed`, `Timeout`, `Survived`, or `NoCoverage`. Timeouts count as detected mutants because the mutation changed behavior enough to hang or repeatedly fail the test run. Survivors need investigation, but some are expected to be behaviorally equivalent mutants or mutations that only alter unreachable defensive code; they are not automatically defects.

## CI

`.github/workflows/session-quality.yml` is a standalone Ubuntu 24.04 workflow using Node 24 and read-only repository permissions. It does not build or start a host.

- The `quality` job runs `npm ci` and `npm run test:quality`. This job is blocking.
- On pull requests, `mutation-report` checks out full Git history, runs `npm ci`, and runs `npm run test:mutations:diff` with the PR base SHA as `MUTATOR_BASE`. This scopes the report to the PR changes.
- A manual **Run workflow** dispatch runs the full focused mutation suite instead of the diff-scoped run.
- The mutation job initially has no score threshold and no fail-on-survivors gate, so caught and survived mutants are reported without a mutation-quality gate. Runner, baseline-test and checkout failures still fail the job rather than being hidden. It uploads `.mutator/report` as the `session-mutation-report` artifact when a report exists.

Read the console output first for the compact caught/survived list, then the artifact's `mutation.json` for exact mutant locations, replacements, coverage, and test attribution. A survivor in a PR diff is a prompt to add a focused test or explain why the mutation is equivalent; it does not currently fail CI by itself.

## Limits

- Mutation coverage is intentionally limited to the two focused modules. It says nothing about the rest of `src/`, native code, or adapter code.
- These Vitest tests are pure unit tests. They do not exercise a compiled React Native host, platform-specific behavior, or end-to-end timing.
- Mutation results depend on test quality and coverage. A high score is evidence about these focused behaviors, not a proof of correctness.
- Type checking mutants uses the repository TypeScript configuration where applicable; type checking is not a substitute for the existing `npm run typecheck` command.
- Mutation caches are heuristic performance state. If results look stale after changing test infrastructure, remove the local `.mutator/` directory and rerun the command.
