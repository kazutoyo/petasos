#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
prelude="$root/src/expo/prelude.js"
# An uncaught startup exception disables Fantom's interactive evaluator.
{
  cat "$prelude" "$root"/src/modules/*.js
  offset=$(( $(wc -l < "$tmp") + 1 ))
  echo 'try { nativeModuleProxy.NativeFantomCxx.setTimerMockEnabled(true);'
  cat "$1"
  printf '\n%s\n' '} catch (error) { nativeLoggingHook("PETASOS_REPORT "+JSON.stringify(globalThis.__petasos.expo),1); throw error; }'
} > "$tmp"
node "$root/src/expo/boot.mjs" "$tmp" "$offset" "${2:-}"
