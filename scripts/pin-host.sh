#!/bin/bash
# Writes host.json: the published host that belongs to these sources, with the digests that GitHub computed. Run it after CI
# has published a new one, and commit the result.
set -euo pipefail
cd "$(dirname "$0")/.."; tag=$(scripts/host-name.sh )
gh release view "$tag" -R kazutoyo/petasos --json assets | node -e '
  const fs = require("fs"), tag = process.argv[1], {assets} = JSON.parse(fs.readFileSync(0)), sets = {};
  for (const set of fs.readdirSync("prebuilt").filter(d => fs.existsSync(`prebuilt/${d}/package.json`)).sort()) {
    const {dependencies: packages} = JSON.parse(fs.readFileSync(`prebuilt/${set}/package.json`)), sha256 = {};
    for (const system of ["darwin-arm64", "linux-arm64", "linux-x64"]) {
      const asset = assets.find(a => a.name === `${tag}-${set}-${system}.tar.gz`);
      if (!asset?.digest?.startsWith("sha256:")) throw new Error(`${tag} has no ${set} for ${system} yet`);
      sha256[system] = asset.digest.slice(7);
    }
    sets[set] = {packages, sha256};
  }
  fs.writeFileSync("host.json", JSON.stringify({tag, sets}, null, 2) + "\n");' "$tag"
