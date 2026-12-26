#!/bin/bash
# Puts the headless host into .rn/. Downloads it when there is one for these sources and this computer. Otherwise, or with
# --build, fetches the pinned React Native and builds it. That needs JDK 17+, about 6 GB of free disk and the parts of the
# Android SDK listed below. usage: scripts/setup.sh [--build]
set -euo pipefail
cd "$(dirname "$0")/.."
SHA=487484e8c87860f188a7d2c83b97c612d453848f
stop() { echo "setup.sh: $1" >&2; exit 1; }
node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || a == 22 && b >= 23 ? 0 : 1)' || stop "Node 22.23 or later is needed."
if [ "${1:-}" != --build ] && [ ! -d .rn/.git ]; then
  name=$(scripts/host-name.sh)
  if grep -qs "\"$name\"" .rn/prebuilt.json; then echo "The host is up to date ($name)."; exit; fi
  tag=$(echo "$name" | cut -d- -f1,2); rm -rf .rn.new; mkdir .rn.new
  if curl -fsSL "https://github.com/kazutoyo/petasos/releases/download/$tag/$name.tar.gz" | tar -xz -C .rn.new 2> /dev/null; then
    rm -rf .rn; mv .rn.new .rn; echo "Downloaded the host ($name)."; exit
  fi
  rm -rf .rn.new; echo "There is no host to download for $name. Building it, which takes several minutes."
fi
export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
unset ANDROID_SDK_ROOT ANDROID_NDK ANDROID_NDK_VERSION # the build prefers them, and they may name another version
[ "$(uname)" != Darwin ] || export MACOSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-14.0}
java=${JAVA_HOME:+$JAVA_HOME/bin/}java
[ "$("$java" -version 2>&1 | sed -nE 's/.*version "([0-9]+).*/\1/p')" -ge 17 ] 2> /dev/null || stop "JDK 17 or later is needed. Set JAVA_HOME to it."
sdk=$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager
[ -e "$sdk" ] || stop "$sdk is missing. Install \"Android SDK Command-line Tools (latest)\" in Android Studio's SDK Manager, or set ANDROID_HOME."
for part in ndk/28.2.13676358 cmake/3.30.5; do
  [ -d "$ANDROID_HOME/$part" ] || stop "$ANDROID_HOME/$part is missing. Run: $sdk 'platforms;android-37.0' 'ndk;28.2.13676358' 'cmake;3.30.5'"
done
[ ! -e .rn/prebuilt.json ] || rm -rf .rn
if [ ! -d .rn ]; then git init -q .rn; git -C .rn remote add origin https://github.com/react/react-native.git; fi
cd .rn
../scripts/fonts.sh
git fetch -q --depth 1 origin $SHA && git checkout -q $SHA
../scripts/patch-host.sh .
# Yarn 1 for the install and for React Native's codegen script. Node 25 and later come without corepack.
npm install --silent --no-save --prefix .bin yarn@1.22.22; export PATH=$PWD/.bin/node_modules/.bin:$PATH
yarn install --frozen-lockfile --non-interactive
tag=hermes-v$(node -p "require('./packages/react-native/package.json').dependencies['hermes-compiler']")
./gradlew --no-daemon "-Preact.internal.fantomHermesTag=$tag" :private:react-native-fantom:buildFantomTesterOpt :private:react-native-fantom:copyHermesCompiler
