#!/bin/bash
# Applies native/fantom.patch to a React Native checkout. Safe to run again.
# usage: scripts/patch-host.sh <React Native checkout>
set -euo pipefail
patch=$(cd "$(dirname "$0")/.." && pwd)/native/fantom.patch
# Older hosts may already have a subset of the patched files.
while read -r file; do
  if git -C "$1" apply --include="$file" --reverse --check "$patch" 2>/dev/null; then
    continue
  fi
  if ! git -C "$1" apply --include="$file" "$patch" 2>/dev/null; then
    if [[ "$file" == */TurboModuleBinding.cpp ]] &&
       grep -q '// petasos: writable, so that stand-ins also reach code that uses NativeModules\.' "$1/$file" &&
       ! grep -q '__petasosSkiaCircles' "$1/$file"; then
      node -e '
        const fs = require("fs");
        const p = process.argv[1];
        const marker = "  // petasos: writable, so that stand-ins also reach code that uses NativeModules.";
        const src = fs.readFileSync(p, "utf8");
        fs.writeFileSync(p, src.replace(marker, "  runtime.global().setProperty(runtime, \"__petasosSkiaCircles\", true);\n" + marker));
      ' "$1/$file"
      git -C "$1" apply --include="$file" --reverse --check "$patch"
    else
      git -C "$1" apply --include="$file" "$patch"
    fi
  fi
done < <(sed -n 's|^+++ b/||p' "$patch")
put() { cmp -s "$(dirname "$patch")/$1" "$2/$1" || cp "$(dirname "$patch")/$1" "$2/$1"; }
put PlatformText.inc "$1/private/react-native-fantom/tester/src/render"
put Drawing.inc "$1/private/react-native-fantom/tester/src/render"
put NumberFormatICU.inc "$1/packages/react-native/ReactAndroid/hermes-engine"
