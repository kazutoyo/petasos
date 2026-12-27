#!/bin/bash
# The README's steps with the app that create-expo-app makes today, so that a release of Expo which breaks them is noticed.
# Needs npm, and downloads the host that host.json names for the app.
# usage: test/new-expo.sh [tag of the template, such as next. Without it, the one that create-expo-app chooses]
set -euo pipefail
template=default${1:+@$1}; cd "$(dirname "$0")/.."; dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
export CI=1 NO_COLOR=1 EXPO_NO_TELEMETRY=1
npm pack --silent --pack-destination "$dir" >/dev/null; mv "$dir"/petasos-*.tgz "$dir/petasos.tgz"
cd "$dir"
step() { # name, text that has to be in the output, command
  local start=$SECONDS name=$1 text=$2 code=0; shift 2; "$@" >log 2>&1 </dev/null || code=$?
  [ "$code" = 0 ] && grep -qF -- "$text" log || { cat log; echo "FAIL  $name (exit code $code, expected the text: $text)"; exit 1; }
  echo "ok    $name ($((SECONDS - start)) s)"
}
app() { (cd app && "$@"); }
step 'create-expo-app' '' npx --yes create-expo-app@latest app --yes --template "$template"
app node -p '"      Expo " + require("expo/package.json").version + ", React Native " + require("react-native/package.json").version'
step 'install' '' app npm install -D --no-audit --no-fund "$dir/petasos.tgz"
step 'doctor' 'ok    versions of the libraries with C++' app npx petasos doctor
step 'init' '' app npx petasos init
! grep '^drafted' log || { echo 'FAIL  a new app needs a mock that petasos does not have'; exit 1; }
scheme=$(node -p 'require("./app/app.json").expo.scheme')
platforms=android; [ "$(uname)" != Darwin ] || platforms='ios android' # the fonts of iOS only come with macOS
for platform in $platforms; do
  step "open, $platform" 'Welcome to' app npx petasos open --platform "$platform"
  step "open the second screen, $platform" 'This starter app includes example' app npx petasos open "$scheme://explore" --platform "$platform"
done
echo PASS
