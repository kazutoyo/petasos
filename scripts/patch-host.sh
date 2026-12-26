#!/bin/bash
# Applies native/fantom.patch to a React Native checkout. Safe to run again.
# usage: scripts/patch-host.sh <React Native checkout>
set -euo pipefail
patch=$(cd "$(dirname "$0")/.." && pwd)/native/fantom.patch
# Older hosts may already have a subset of the patched files.
while read -r file; do
  git -C "$1" apply --include="$file" --reverse --check "$patch" 2>/dev/null ||
    git -C "$1" apply --include="$file" "$patch"
done < <(sed -n 's|^+++ b/||p' "$patch")
layout=$1/private/react-native-fantom/tester/src/render/PlatformText.inc
cmp -s "$(dirname "$patch")/PlatformText.inc" "$layout" || cp "$(dirname "$patch")/PlatformText.inc" "$layout"
