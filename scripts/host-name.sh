#!/bin/bash
# Prints the name of the downloadable host for these sources and this computer: host-<hash of what goes into it>-<system>-<cpu>
set -euo pipefail
cd "$(dirname "$0")/.."; export LC_ALL=C
hash=$(find Dockerfile native prebuilt/package.json prebuilt/package-lock.json example src/bundle.js test/{assets,intl}-app.js \
  scripts/{build-host,patch-host,build-native,fonts,bundle,package}.sh scripts/fonts.sha256 -type f ! -name .DS_Store | sort | tr '\n' '\0' | xargs -0 shasum -a 256 | shasum -a 256 | cut -c1-12)
echo "host-$hash-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/aarch64/arm64/; s/x86_64/x64/')"
