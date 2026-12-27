#!/bin/bash
# Adds each set of packages in prebuilt/ to the host that scripts/setup.sh --build compiled, and packs the result.
# usage: scripts/package-all.sh <output directory>
set -euo pipefail
cd "$(dirname "$0")/.."
for dir in prebuilt/*/; do
  npm ci --prefix "$dir" --legacy-peer-deps --ignore-scripts
  scripts/build-native.sh "$dir"
  scripts/package.sh "$1" "$(basename "$dir")"
done
