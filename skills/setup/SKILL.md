---
name: petasos-setup
description: Sets petasos up in a React Native or Expo app, so that a coding agent, CI or a developer can open the app and look at its screens without a simulator, emulator or phone. Use when the user wants to add, install or configure petasos, or when a project should use it and has no petasos/ directory yet.
---

# Set up petasos in an app

petasos runs a React Native app's production bundle in a command-line program and shows what is on screen. At the end of this setup, `npx petasos open` works in the app, and its `AGENTS.md` says when to use it.

## Rules

- Bundle with the app's development or test settings, never with production ones. Do not print the values.
- The app's requests never go to a real server. Answer them in `petasos/network.mts`.
- Never invent what native code answers.
- Do not change the versions of the app's libraries for petasos.
- Do not commit unless the user asks.

## Steps

It needs macOS 14 on Apple silicon or Linux with glibc 2.39 (Ubuntu 24.04), and Node 22.23 or later. Run everything in the directory of the app. In a monorepo that is not the root.

1. **Install it** as a development dependency with the package manager that the app uses, for example `npm install -D petasos@alpha`. Yarn's Plug'n'Play does not work, because petasos needs `node_modules`.

2. **Run `npx petasos doctor`.** It downloads nothing. If it says that library versions differ, stop: the host, which is the program that runs the app, does not fit. One for this app can be built from a checkout of petasos, which needs about 6 GB, a JDK and parts of the Android SDK. Tell the user, and only go on with [Build the host yourself](https://github.com/kazutoyo/petasos/blob/main/CONTRIBUTING.md#build-the-host-yourself) if they want it.

3. **Run `npx petasos init`.** It downloads the host (about 60 MB, into `~/.cache/petasos`), writes `petasos/`, opens the app, prints what is on the first screen and names a screenshot. It keeps files that exist, so it can run again.

4. **Check `petasos/bundle.sh`.** Set the app's test environment there if it has one, for example `export APP_ENV=test`.

5. **Look at the screenshot.** A blank or loading screen usually lacks an answer from a server. The output names each request that failed. Add an answer to `petasos/network.mts`, in the shape that the app's own types or API client expect.

6. **Fill in `petasos/mocks.js`** if `init` drafted mocks there. Follow "Write a mock" in the `petasos` skill, or [here](https://github.com/kazutoyo/petasos/blob/main/skills/petasos/SKILL.md#write-a-mock).

7. **Run `npx petasos open`** until it exits with 0 and the screenshot shows the first screen. If the app has a link scheme, also open another screen, such as `npx petasos open myapp://settings`.

8. **Tell coding agents about it.** A skill is only read when its description matches the task, so the project's instructions should name the command. Show the user this text, and add it when they agree. Put it in `AGENTS.md`, or in `CLAUDE.md` if the project only has that. If it has both and `CLAUDE.md` does not import `@AGENTS.md`, add it to both. If the text is there already, update it instead of adding another.

   ```md
   ## Check the app with petasos

   After a change to a screen or a flow, run `npx petasos open`, or `npx petasos open myapp://path` for another screen. Read what it prints and look at the screenshot in `petasos/build/` before you say that it is done. It is not a device: say so when you report the result.
   ```

   Use the app's real scheme and a real path. If the app has end-to-end tests that run with petasos, name that command too.

## Ask before adding these

- **End-to-end tests.** petasos can be the engine of [e2e](https://github.com/e2e-inc/e2e). If the app has e2e tests, or the user wants some, follow [petasos for e2e](https://github.com/kazutoyo/petasos/blob/main/adapters/e2e/README.md). Do not install e2e otherwise.
- **CI.** On `ubuntu-24.04`, install the app's packages and run `npx petasos open`. The exit code is 1 when the app does not open or uses native code without a mock. On Linux only Android is checked.
- **A cloud environment for agents.** Add `npx petasos fetch` to its setup script, after the packages are installed, while it can still reach GitHub.

## Report

Say which screens you opened, on which platform, which mocks and answers you wrote and where each answer comes from, and what is still missing. Ask the user to confirm the answers for purchases, logins and permissions.
