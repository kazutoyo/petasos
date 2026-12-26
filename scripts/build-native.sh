#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
app=$(realpath "${1:?usage: scripts/build-native.sh <app directory>}")
rn=$(realpath "${PETASOS_RN:-$root/.rn}")
tester=$rn/private/react-native-fantom/tester
build=$rn/private/react-native-fantom/build/tester-opt
cmake=$(sed -n 's/^CMAKE_COMMAND:INTERNAL=//p' "$build/CMakeCache.txt")
package() {
  node -e 'console.log(require("path").dirname(require.resolve(process.argv[1]+"/package.json",{paths:[process.argv[2]]})))' "$1" "$app"
}
nitro=$(package react-native-nitro-modules)
mmkv=$(package react-native-mmkv)
# Tencent MMKV v2.4.1
sha=6ad828c3507a941f9692affdd283a5c968bf71b8
core=$rn/mmkv-$sha
if [[ ! -d $core ]]; then
  tmp=$(mktemp -d "$rn/mmkv.XXXXXXXX")
  curl -fsSL "https://codeload.github.com/Tencent/MMKV/tar.gz/$sha" | tar -xz -C "$tmp" --strip-components=1
  mv "$tmp" "$core"
fi
apply_patch() {
  git -C "$rn" apply --directory=private/react-native-fantom/tester "$@" "$root/native/fantom.patch"
}
if ! apply_patch --reverse --check 2>/dev/null; then
  apply_patch
fi
# Make regenerates on changes to CMake inputs. Reconfigure explicitly when
# switching apps or enabling the native build for the first time.
args=("PETASOS_NATIVE=$root/native" "PETASOS_NITRO=$nitro" "PETASOS_MMKV=$mmkv" "PETASOS_CORE=$core")
for arg in "${args[@]}"; do
  if ! grep -Fqx "${arg%%=*}:UNINITIALIZED=${arg#*=}" "$build/CMakeCache.txt"; then
    "$cmake" -S "$tester" -B "$build" "${args[@]/#/-D}"
    break
  fi
done
"$cmake" --build "$build" --target fantom_tester -j 10
