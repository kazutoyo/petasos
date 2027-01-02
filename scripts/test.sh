#!/bin/bash
# Bundles example/ and runs example/flow.mjs on the host. usage: scripts/test.sh [ios|android] [--quiet] [--shots=<dir>]
set -euo pipefail
cd "$(dirname "$0")/.."; ROOT=$PWD; F=${PETASOS_RN:-$ROOT/.rn}/private/react-native-fantom
platform=android; case ${1:-} in ios|android) platform=$1; shift;; esac
work=petasos-$platform
mkdir -p "$F/$work"; scripts/bundle.sh example/index.js "$platform" "$F/$work/app.js"
node src/pack.mts "$platform" "$F/$work/app.js" "$F/$work/app.hbc"
node src/run.mts "$F/build/tester-opt/fantom_tester" "$F/$work/app.hbc" example/flow.mjs "$@"
