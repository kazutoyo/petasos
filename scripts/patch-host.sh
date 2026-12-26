#!/bin/bash
# Applies native/fantom.patch to a React Native checkout. Safe to run again.
# usage: scripts/patch-host.sh <React Native checkout>
set -euo pipefail
patch=$(cd "$(dirname "$0")/.." && pwd)/native/fantom.patch
git -C "$1" apply --reverse --check "$patch" 2>/dev/null || git -C "$1" apply "$patch"
