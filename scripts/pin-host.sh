#!/bin/bash
# Writes host.json: the published host that belongs to these sources, with the digests that GitHub computed. Run it after CI
# has published a new one, and commit the result.
set -euo pipefail
cd "$(dirname "$0")/.."; tag=$(scripts/host-name.sh | cut -d- -f1,2)
gh release view "$tag" -R kazutoyo/petasos --json assets | node -e '
  const fs = require("fs"), tag = process.argv[1], {assets} = JSON.parse(fs.readFileSync(0)), sha256 = {};
  for (const system of ["darwin-arm64", "linux-arm64", "linux-x64"]) {
    const asset = assets.find(a => a.name === `${tag}-${system}.tar.gz`);
    if (!asset?.digest?.startsWith("sha256:")) throw new Error(`${tag} has no ${system} yet`);
    sha256[system] = asset.digest.slice(7);
  }
  const {dependencies: packages} = JSON.parse(fs.readFileSync("prebuilt/package.json"));
  fs.writeFileSync("host.json", JSON.stringify({tag, packages, sha256}, null, 2) + "\n");' "$tag"
