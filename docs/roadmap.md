# Roadmap

See the [interactive session TODO](session-todo.md) for CLI features and follow-ups, and the [1.0 public contract & stability policy](stability.md) for compatibility guarantees.

The goal: anyone with a React Native app can look at its screens and run its end-to-end tests with petasos after two commands, on a laptop, in CI or in a cloud agent, and can trust the result.

The steps below are in order. Each one ends with a check that anyone can run.

| Step | What a user can do afterwards | Done when |
|---|---|---|
| 1. Nothing missing goes unnoticed (done, except in minified bundles) | See the name of every native view and function that petasos lacks, instead of an empty box or `undefined` | A test fails on a mounted view without a mock and on a function missing from a mock. The sample apps still pass. |
| 2. A package with `doctor` and a safe download (done) | Install petasos like any other development tool, and learn before a large download whether the app fits | The packed file works in an empty project without a link to this repository. A damaged or missing download stops with a reason and never starts a long build. |
| 3. `petasos init` and `petasos open` (done) | Set up an app with one command and look at its screens with another. `open` bundles every time and packs only when something changed, and so does e2e with petasos as its engine. `init` lists the native modules that the app used and petasos lacks, with drafts that a coding agent fills in from the native source | Both commands work on an Expo app and a bare React Native app. A second `init` keeps edited files. A change to the app always shows the next time. |
| 4. Small and cloud machines (done, on Docker and in a Claude Code cloud session) | Run on a plain Ubuntu machine with 1 CPU, without a JDK, the Android SDK or a network connection during the tests | A clean container in CI does it, and prints the time of bundling, packing and testing separately. |
| 5. Mocks compared with devices (done) | See which answers of a mock were recorded on a device, read from the native source, or simplified | A recorder notes what native modules answer while tests or `e2e explore` use the app on a device. Without a list of allowed values it keeps only their types. petasos gives the same answers, and a wrong one put in on purpose is found. |
| 6. A second set of library versions (done, for Expo SDK 58 and 59) | Use a downloaded host with more than one version of Reanimated and the others | Two sets are built in CI and the right one is chosen for an app. |

## Decisions

- **The compiled host stays a GitHub release asset.** The package downloads it on `init` or on first use, not while it is installed, and checks its digest. Installs with scripts turned off work, and nobody needs a package per platform.
- **Compiling the bundle comes before the host.** The host runs the four sample tests in about a second on 1 CPU. Most of a run went into Hermes optimizing the bytecode, more than into Metro, so petasos leaves that out by default. On 1 CPU, only the first run waits for Metro.
- **Test frameworks are optional.** petasos opens an app without one. What connects petasos to a framework is in `adapters/`, so far e2e. Another one, such as Maestro, gets a directory when somebody needs it. What both need then moves to `src/`.
- **Sets of versions, not every combination.** A set is added when a real app needs it.

## Not planned

- A test framework of its own, a hosted service, a dashboard or a recorder.
- Made-up answers for native code, or a pass while something is missing.
- An app process shared between tests. A fresh one costs little and keeps tests apart.
- Accurate iOS text on Linux, because Apple's fonts only come with macOS.
