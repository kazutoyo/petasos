#!/bin/bash
# Fetches the pinned React Native and builds the headless host into .rn/. Needs the Android SDK
# (platform 37, NDK 28.2, CMake 3.30.5), Node 22.23+ and about 6 GB of free disk.
set -euo pipefail
cd "$(dirname "$0")/.."
SHA=487484e8c87860f188a7d2c83b97c612d453848f
export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
if [ ! -d .rn ]; then git init -q .rn; git -C .rn remote add origin https://github.com/react/react-native.git; fi
cd .rn
../scripts/fonts.sh
git fetch -q --depth 1 origin $SHA && git checkout -q $SHA
../scripts/patch-host.sh .
# React Native's codegen script calls yarn outside the repo, where corepack may pick yarn 4.
mkdir -p .bin; printf '#!/bin/bash\nexec corepack yarn@1.22.22 "$@"\n' > .bin/yarn; chmod +x .bin/yarn; export PATH=$PWD/.bin:$PATH
yarn install --frozen-lockfile --non-interactive
tag=hermes-v$(node -p "require('./packages/react-native/package.json').dependencies['hermes-compiler']")
./gradlew --no-daemon "-Preact.internal.fantomHermesTag=$tag" :private:react-native-fantom:buildFantomTesterOpt :private:react-native-fantom:copyHermesCompiler
