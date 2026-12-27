#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
rn=$(realpath "${PETASOS_RN:-$root/.rn}")
app=$(realpath "${1:?usage: scripts/build-native.sh <app directory>}")
if [ -e "$rn/prebuilt.json" ]; then
  # A downloaded host cannot be changed. It fits when the app has the same versions of the packages that it uses.
  node -e '
    const [file, app] = process.argv.slice(1), {packages} = JSON.parse(require("fs").readFileSync(file)); let differs = 0;
    for (const [id, ours] of Object.entries(packages)) {
      let theirs; try { theirs = require(require.resolve(id + "/package.json", {paths: [app]})).version; } catch { continue; }
      if (theirs !== ours) { differs = 1; console.error(`${id}: the app has ${theirs}, the downloaded host has ${ours}`); }
    }
    if (differs) console.error("Build a host for this app: scripts/setup.sh --build, then this script again."); else console.log("The downloaded host fits this app.");
    process.exit(differs)' "$rn/prebuilt.json" "$app"
  exit
fi
tester=$rn/private/react-native-fantom/tester
build=$rn/private/react-native-fantom/build/tester-opt
cmake=$(sed -n 's/^CMAKE_COMMAND:INTERNAL=//p' "$build/CMakeCache.txt")
package() {
  node -e 'try {
    console.log(require("path").dirname(require.resolve(process.argv[1]+"/package.json",{paths:[process.argv[2]]})))
  } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e }' "$1" "$app"
}
nitro=$(package react-native-nitro-modules)
mmkv=$(package react-native-mmkv)
uni=$(package react-native-unistyles)
gesture=$(package react-native-gesture-handler)
reanimated=$(package react-native-reanimated)
codegen() {
  local out="$build/$1-codegen"
  rm -rf "$out"; mkdir -p "$out" # it may be from another version
  node "$rn/packages/react-native-codegen/lib/cli/combine/combine-js-to-schema-cli.js" \
    --platform android "$out/schema.json" "$2/src/specs"
  node "$rn/packages/react-native/scripts/generate-specs-cli.js" -p android -s "$out/schema.json" \
    -o "$out" -n "$3" -t components
}
if [[ -n $gesture ]]; then codegen gesture "$gesture" rngesturehandler_codegen; fi
if [[ -n $reanimated ]]; then codegen reanimated "$reanimated" rnreanimated; fi
# Tencent MMKV v2.4.1
sha=6ad828c3507a941f9692affdd283a5c968bf71b8
core=$rn/mmkv-$sha
if [[ -n $mmkv && ! -d $core ]]; then
  tmp=$(mktemp -d "$rn/mmkv.XXXXXXXX")
  curl -fsSL "https://codeload.github.com/Tencent/MMKV/tar.gz/$sha" | tar -xz -C "$tmp" --strip-components=1
  mv "$tmp" "$core"
fi
"$root/scripts/patch-host.sh" "$rn"
# Make regenerates on changes to CMake inputs. Reconfigure explicitly when
# switching apps or enabling the native build for the first time.
args=("PETASOS_APP=$app" "PETASOS_WORKLETS=$(package react-native-worklets)" "PETASOS_REANIMATED=$reanimated" "PETASOS_GESTURES=$gesture" "PETASOS_UNISTYLES=$uni" "PETASOS_NATIVE=$root/native" "PETASOS_NITRO=$nitro" "PETASOS_MMKV=$mmkv" "PETASOS_CORE=$core")
for arg in "${args[@]}"; do
  if ! grep -Fqx "${arg%%=*}:UNINITIALIZED=${arg#*=}" "$build/CMakeCache.txt"; then
    "$cmake" -S "$tester" -B "$build" "${args[@]/#/-D}"
    break
  fi
done
"$cmake" --build "$build" --target fantom_tester -j 6
