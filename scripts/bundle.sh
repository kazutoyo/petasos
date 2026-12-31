#!/bin/bash
# Bundles an app of this repository with React Native's Metro. A downloaded host has no Metro, but the finished bundles.
# usage: scripts/bundle.sh <app.js> <ios|android> <out.js>
set -euo pipefail
cd "$(dirname "$0")/.."; rn=${PETASOS_RN:-$PWD/.rn}; name=$(basename "$1" .js)-$2
if [ -e "$rn/prebuilt.json" ]; then exec cp "$rn/bundles/$name.js" "$3"; fi
work=$(mktemp -d "$rn/private/react-native-fantom/petasos-bundle-$name.XXXXXXXX"); trap 'rm -rf "$work"' EXIT
cp src/bundle.js "$(dirname "$1")"/*.js "$work/"
node "$work/bundle.js" "${work##*/}/$(basename "$1")" "$3" "$2" > /dev/null
