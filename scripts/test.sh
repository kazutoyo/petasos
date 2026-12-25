#!/bin/bash
# Bundles example/App.js with the driver, compiles it to bytecode and runs example/flow.mjs.
set -euo pipefail
cd "$(dirname "$0")/.."; ROOT=$PWD; F=${LC_RN:-$ROOT/.rn}/private/react-native-fantom
rm -rf "$F/lightcamel"; mkdir -p "$F/lightcamel/app" "$F/lightcamel/out"
cp src/*.js src/*.mjs "$F/lightcamel/"; cp example/App.js "$F/lightcamel/app/"; cd "$F/lightcamel"
node bundle.js private/react-native-fantom/lightcamel/driver.js "$PWD/out/app.js" false
../build/hermesc/hermesc -w -emit-binary -O -out out/app.hbc out/app.js
node "$ROOT/src/run.mjs" ../build/tester-opt/fantom_tester "$PWD/out/app.hbc" "$ROOT/example/flow.mjs" "$@"
