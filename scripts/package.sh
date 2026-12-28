#!/bin/bash
# Packs the built host for download: what src/ and engine/ need at run time, in the same places as in .rn/.
# Build it first: scripts/setup.sh --build && scripts/build-native.sh prebuilt/<set>, after npm ci in that directory. CI uses
# scripts/package-all.sh. usage: scripts/package.sh <output directory> <set, such as sdk58>
set -euo pipefail
cd "$(dirname "$0")/.."; root=$PWD; mkdir -p "$1"; out=$(cd "$1" && pwd); set=$2; name=$(scripts/host-name.sh "$set")
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cd "${PETASOS_RN:-.rn}"; build=private/react-native-fantom/build; to=$tmp/$build/tester-opt
mkdir -p "$to" "$tmp/$build/hermesc" "$tmp/licenses" "$tmp/node_modules/dejavu-fonts-ttf" "$tmp/node_modules/@expo-google-fonts/noto-color-emoji"
cp $build/tester-opt/fantom_tester "$to/"; cp $build/hermesc/hermesc "$tmp/$build/hermesc/"
cp -R fonts "$tmp/"; cp -R node_modules/dejavu-fonts-ttf/ttf "$tmp/node_modules/dejavu-fonts-ttf/"
cp -R node_modules/@expo-google-fonts/noto-color-emoji/400Regular "$tmp/node_modules/@expo-google-fonts/noto-color-emoji/"
hermes=packages/react-native/ReactAndroid/hermes-engine/build/hermes/lib/libhermesvm; jsi=$build/tester-opt/ReactCommon/jsi/libjsi
# Libraries lie next to the program and are found from there.
if [ "$(uname)" = Darwin ]; then
  cp $hermes.dylib $jsi.dylib "$to/"
  for file in "$to"/*; do
    otool -l "$file" | awk '/LC_RPATH/ {r = 1} r && $1 == "path" {print $2; r = 0}' | while read -r path; do install_name_tool -delete_rpath "$path" "$file"; done
    install_name_tool -add_rpath @loader_path "$file"; strip -x "$file"; codesign -fs - "$file"
  done
else
  cp $hermes.so $jsi.so "$to/"
  # Everything but glibc, so that nothing has to be installed.
  ldd $build/tester-opt/fantom_tester $build/hermesc/hermesc | awk '$3 ~ /^\/(usr\/)?lib/ {print $3}' | sort -u |
    grep -vE '/(libc|libm|libdl|libpthread|librt)\.so' | while read -r lib; do
      cp -L "$lib" "$to/"; cp "/usr/share/doc/$(dpkg -S "*/$(basename "$lib")" | head -1 | cut -d: -f1)/copyright" "$tmp/licenses/$(basename "$lib").txt"
    done
  for file in "$to"/*; do strip --strip-unneeded "$file"; patchelf --set-rpath '$ORIGIN' "$file"; done
  patchelf --set-rpath '$ORIGIN/../tester-opt' "$tmp/$build/hermesc/hermesc"
fi
# The apps that the checks run, because Metro is not in the package.
mkdir "$tmp/bundles"
for platform in ios android; do for app in example/index test/assets-app test/intl-app; do
  "$root/scripts/bundle.sh" $app.js $platform "$tmp/bundles/$(basename $app)-$platform.js"
done; done
# Licenses: from the archives that the build downloaded, and from the packages.
for archive in $build/downloads/*.tar.gz packages/react-native/ReactAndroid/build/downloads/*.tar.gz; do
  dir=$tmp/archive; mkdir "$dir"
  tar -tzf "$archive" | grep -E '^(\./)?([^/]+/)?(docs/)?(LICENSE|COPYING|FTL)[^/]*$' > "$tmp/list" || true
  tar -xzf "$archive" -C "$dir" -T "$tmp/list"
  find "$dir" -type f | while read -r file; do cp "$file" "$tmp/licenses/$(basename "$archive" .tar.gz)-$(basename "$file")"; done
  rm -rf "$dir" "$tmp/list"
done
cp packages/react-native/LICENSE "$tmp/licenses/react-native.txt"; cp packages/react-native/sdks/hermes/LICENSE "$tmp/licenses/hermes.txt"
cp mmkv-*/LICENSE.TXT "$tmp/licenses/mmkv.txt"; cp node_modules/dejavu-fonts-ttf/LICENSE "$tmp/licenses/dejavu-fonts.txt"
cp node_modules/@expo-google-fonts/noto-color-emoji/LICENSE_FONT "$tmp/licenses/noto-fonts.txt" 
echo "fonts/Roboto-Regular.ttf: Apache License 2.0, see folly-*-LICENSE. fonts/Noto*: SIL Open Font License 1.1, see noto-fonts.txt." > "$tmp/licenses/fonts.txt"
cp "$root/THIRD_PARTY_NOTICES.md" "$root/LICENSE" "$tmp/licenses/"
min_glibc=
if [ "$(uname)" != Darwin ]; then
  min_glibc=$(objdump -T "$to"/* "$tmp/$build/hermesc/hermesc" 2>/dev/null | grep -oE 'GLIBC_[0-9]+\.[0-9]+' | sed 's/GLIBC_//' | sort -V | tail -1 || true)
fi
node -e '
  const fs = require("fs"), path = require("path"), [name, app, licenses, out, rnCommit, minGlibc] = process.argv.slice(1);
  const appPkg = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
  const packages = {}, staticFeatureFlags = {};
  for (const id of Object.keys(appPkg.dependencies)) {
    const dir = `${app}/node_modules/${id}`; packages[id] = require(dir + "/package.json").version;
    const file = fs.readdirSync(dir).find(f => /^licen[cs]e/i.test(f));
    if (file) fs.copyFileSync(`${dir}/${file}`, `${licenses}/${id}.txt`);
  }
  for (const [id, lib] of [["react-native-worklets", "worklets"], ["react-native-reanimated", "reanimated"]]) {
    const flagsFile = `${app}/node_modules/${id}/src/featureFlags/staticFlags.json`;
    if (fs.existsSync(flagsFile)) {
      staticFeatureFlags[lib] = {...JSON.parse(fs.readFileSync(flagsFile, "utf8")), ...(appPkg[lib]?.staticFeatureFlags ?? {})};
    }
  }
  const manifest = {manifestVersion: 1, kind: "prebuilt", name, reactNativeCommit: rnCommit || null, ...(minGlibc && {minGlibc}), packages, staticFeatureFlags, capabilities: {deviceState: true}};
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");' "$name" "$root/prebuilt/$set" "$tmp/licenses" "$tmp/prebuilt.json" "$(git rev-parse HEAD 2>/dev/null || true)" "$min_glibc"
[ "$(ls "$tmp/licenses" | wc -l)" -ge 25 ] || { echo "package.sh: licenses are missing" >&2; exit 1; }
tar -C "$tmp" -czf "$out/$name.tar.gz" .
ls -lh "$out/$name.tar.gz"
