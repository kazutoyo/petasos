#!/bin/bash
# Puts the headless host into .rn/. Downloads the one that host.json names, or compiles it with --build.
# usage: scripts/setup.sh [--build]
set -euo pipefail
cd "$(dirname "$0")/.."
stop() { echo "setup.sh: $1" >&2; exit 1; }
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 24 || a == 24 && b >= 8 || a == 22 && b >= 23 ? 0 : 1)' || stop "Node 22.23 or later, or 24.8 or later, is needed."
if [ "${1:-}" = --build ] || [ -d .rn/.git ]; then exec scripts/build-host.sh; fi
dir=$(node src/cli.mjs fetch) || stop "to compile the host instead, which takes several minutes, run scripts/setup.sh --build"
# A copy, because the checks write into it.
rm -rf .rn.new; cp -R "$dir" .rn.new; rm -rf .rn; mv .rn.new .rn; echo "The host is ready ($(basename "$dir"))."
