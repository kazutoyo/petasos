# Session oracle tests

`test/quality/oracles.test.mjs` uses the published `@tanstack/oracles` API with independent reference models for the interactive-session contracts added in PR68. These are not example assertions around the library: production functions drive the observations, while the expected results are computed separately in `test/quality/oracles/`.

Run only these tests:

```sh
npm run test:oracles
```

The scoped Vitest configuration is `vitest.config.mjs`. The suite currently expands to 42 Vitest tests: 14 for MCP fill redaction, 17 for semantic refs/diffs, and 11 for batch representation equivalence. Each property also runs fixed-seed campaigns at seed `20270102` and a random-seed campaign. Base campaign sizes are deliberately small for CI:

- MCP: 8 generated runs plus 3 constructed histories per seed campaign.
- Semantic: 10 generated runs plus 4 constructed histories per seed campaign.
- Batch: 8 generated runs plus 2 constructed histories per seed campaign.

Oracles also registers deterministic double-run checks for constructed and sampled histories. Those checks catch nondeterministic drivers, but they mean the number of driver evaluations is larger than the number of generated base histories.

## Replaying a failure

A failure prints both the concrete history and a replay command. Use the printed command verbatim; it has this shape:

```sh
ORACLE_SEED=20270102 \
ORACLE_PATH=<fast-check-path> \
ORACLE_PROPERTY='petasos.session.semantic-refs-diff' \
ORACLE_UNIT='random seed: generated' \
npx --no -- oracle-replay test/quality/oracles.test.mjs -t '<printed-test-pattern>'
```

The fixed campaign seed is always `20270102`. Random campaign seeds are printed as `ORACLE_SEED` lines. Setting `ORACLE_SEED` without `ORACLE_PATH` reseeds the random campaign rather than replaying one path. `ORACLE_RUNS_MULTIPLIER` can be raised for a longer local campaign; ordinary CI stays bounded by the small base counts above.

## What the models cover

### MCP fill redaction

The driver exercises the real exported `mcp` implementation twice: once with an injected in-memory `send` function and once through a child process connected to real stdin/stdout JSON-RPC. Generated fill values include one-character lowercase alphanumeric values, constructed `e`, `1`, and `id` cases, and overlapping target/value terms. The independent model states that application text is redacted while JSON keys, refs, roles, test IDs, state fields, and diff-line structure remain usable. Error actions assert the same for free-text tool failures.

### Semantic refs and diffs

The driver feeds generated host trees to the real `semanticTree` and `diffSnapshot` functions. Controls have stable host IDs and generated removal, reappearance, hidden-state, disabled-state, and label-identity changes. Unreferenced duplicate text rows exercise diff sequences with repeated lines. The reference model independently projects the semantic tree, allocates refs, formats lines, and validates that a diff keeps one longest in-order sequence of unchanged lines.

### Batch representation equivalence

The driver writes generated batch files in equivalent forms: plain argv arrays, argv arrays prefixed by `petasos`, explicit `{command,args}` objects, and `{command,argv}` objects. It executes them through the real `createFlows`/`parseSession` path with an in-memory session executor. Selector terms include `press`, `wait`, and `petasos`, so command names are also tested as data rather than only as syntax.

## Limitations

- The MCP fixture uses testID selectors and a controlled in-memory session response. It does not prove that arbitrary application-generated output is recognizable as sensitive; it checks the bridge's redaction policy once a fill value is known.
- The semantic host is a flat tree of button/textbox controls plus unreferenced text rows. It does not cover duplicate host IDs, interactive-only filtering, inherited disabling containers, deep hierarchy, or native host behavior.
- The diff oracle checks the longest-common-sequence contract and multiset/order consistency, not one particular tie-breaking implementation when several longest sequences exist.
- The batch oracle covers the press/wait selector subset in isolated in-memory execution. It does not cover fill-secret substitution, scroll grammar, nested flow rejection, or execution against a native host.
- Data-URI network privacy is covered by the diagnostics tests rather than this oracle file.
