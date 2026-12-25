#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
prelude="$root/src/expo/prelude.js"
# An uncaught startup exception disables Fantom's interactive evaluator.
{
  cat "$prelude"
  echo 'try {'
  cat "$1"
  printf '\n%s\n' '} catch (error) { nativeLoggingHook("LC_REPORT "+JSON.stringify(globalThis.__lightcamel.expo),1); throw error; }'
} > "$tmp"
node "$root/src/expo/boot.mjs" "$tmp" "$(( $(wc -l < "$prelude") + 1 ))"
