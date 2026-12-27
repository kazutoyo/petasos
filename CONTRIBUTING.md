# Work on petasos

```bash
npm install
scripts/setup.sh                  # downloads the compiled host into .rn/
scripts/test.sh                   # runs example/flow.mjs against example/App.js
scripts/test.sh --shots=/tmp/out  # also saves a PNG after every step
scripts/check.sh                  # runs all checks
test/new-expo.sh                  # opens the app that create-expo-app makes today, needs npm. With `next`, that of the next SDK
```

There is also a `Dockerfile`.

## Build the host yourself

The host is the command-line program that runs the app. You only need to build it when you change its C++ code, or when your app has other versions of the libraries than both hosts in [host.json](host.json).

This needs a checkout of this repository, JDK 17 or later, about 6 GB of free disk space and some parts of the Android SDK. It took about 6 minutes on an M2 Max. On GitHub's runners, building and checking it took 25 to 35 minutes. Install the parts with the SDK's command-line tools ("Android SDK Command-line Tools" in Android Studio's SDK Manager):

```bash
"${ANDROID_HOME:-$HOME/Library/Android/sdk}/cmdline-tools/latest/bin/sdkmanager" 'platforms;android-37.0' 'ndk;28.2.13676358' 'cmake;3.30.5'
scripts/setup.sh --build                    # fetches a pinned React Native into .rn/ and builds the host
scripts/build-native.sh <app directory>     # adds the C++ code of your app's packages
```

Then [point petasos at it](adapters/e2e/README.md#other-library-versions) with `PETASOS_RN`. On Linux, `docker build --build-arg SETUP=--build -t petasos .` does the first two steps without an Android SDK. The image takes 4.2 GB.

## Accept another patch release of a library

`doctor` accepts a version that differs from the host only when the pair or combination is in [compat.json](compat.json). To add one, install that version in an app and run both tests with the published host. They need the checkout above for bundling:

```bash
export PETASOS_TESTER=<published host>/private/react-native-fantom/build/tester-opt/fantom_tester # `petasos fetch` in the app prints <published host>
node test/worklets.mjs <app directory>
node test/gestures.mjs <app directory>
```

## Release a version

1. On main, run `npm version patch` (or `minor`). It commits the new version and adds the tag.
2. `git push --follow-tags`. [npm.yml](.github/workflows/npm.yml) tests the tag and then waits.
3. Approve the `npm` environment: open the run on GitHub in a browser, also on a phone, and choose "Review deployments". The job then publishes the version.
