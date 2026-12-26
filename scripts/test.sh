#!/bin/bash
# Bundles example/App.js with the driver, compiles it to bytecode and runs example/flow.mjs.
set -euo pipefail
cd "$(dirname "$0")/.."; ROOT=$PWD; F=${PETASOS_RN:-$ROOT/.rn}/private/react-native-fantom
rm -rf "$F/petasos"; mkdir -p "$F/petasos/app" "$F/petasos/out"
cp src/*.js src/*.mjs "$F/petasos/"; cp example/App.js "$F/petasos/app/"; cd "$F/petasos"
node bundle.js private/react-native-fantom/petasos/driver.js "$PWD/out/app.js" false
../build/hermesc/hermesc -w -emit-binary -O -out out/app.hbc out/app.js
node "$ROOT/src/run.mjs" ../build/tester-opt/fantom_tester "$PWD/out/app.hbc" "$ROOT/example/flow.mjs" "$@"
