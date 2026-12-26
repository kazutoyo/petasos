#!/bin/bash
# Android 16 layoutlib fonts. Roboto (Apache 2.0), Noto Serif and Noto Sans CJK (OFL 1.1).
set -euo pipefail
cd "$(dirname "$0")/../.rn"
mkdir -p fonts
cd fonts
local_fonts=${ANDROID_STUDIO_FONTS:-/Applications/Android Studio.app/Contents/plugins/design-tools/resources/layoutlib/data/fonts}
remote=https://android.googlesource.com/platform/prebuilts/studio/layoutlib/+/android-16.0.0_r1/data/fonts
while read -r sha file; do
  if [ -f "$file" ] && echo "$sha  $file" | shasum -a 256 -cs; then continue; fi
  if [ -f "$local_fonts/$file" ] && echo "$sha  $local_fonts/$file" | shasum -a 256 -cs; then
    cp "$local_fonts/$file" "$file"
  else
    curl -fsSL "$remote/$file?format=TEXT" | openssl base64 -d -A >"$file.tmp"
    echo "$sha  $file.tmp" | shasum -a 256 -c
    mv "$file.tmp" "$file"
  fi
done <../../scripts/fonts.sha256
