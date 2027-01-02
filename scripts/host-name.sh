#!/bin/bash
# Prints the name of a downloadable host for these sources and this computer: host-<hash of what goes into it>-<set>-<system>-<cpu>.
# A set is a directory in prebuilt/: the versions of the packages with C++. Without one, prints only the tag of the release.
# usage: scripts/host-name.sh [set]
set -euo pipefail
cd "$(dirname "$0")/.."; export LC_ALL=C
hash=$(find Dockerfile native prebuilt/*/package.json prebuilt/*/package-lock.json example/*.js example/flow.mjs src/bundle.js test/{assets,intl}-app.js \
  scripts/{build-host,patch-host,build-native,fonts,bundle,package}.sh scripts/fonts.sha256 -type f ! -name .DS_Store | sort | tr '\n' '\0' | xargs -0 shasum -a 256 | shasum -a 256 | cut -c1-12)
[ $# = 1 ] || { echo "host-$hash"; exit; }
echo "host-$hash-$1-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/aarch64/arm64/; s/x86_64/x64/')"
