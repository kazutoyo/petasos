#!/bin/bash
# The README's steps on a small, plain computer: Ubuntu with Node, 1 CPU and 2 GB of memory, no JDK and no Android SDK. The app
# and its tests run without a network. Needs Docker, and the host that host.json names. usage: test/clean.sh
set -euo pipefail
cd "$(dirname "$0")/.."; dir=$(mktemp -d); name=petasos-clean-$$
trap 'docker rm -f "$name" >/dev/null 2>&1; rm -rf "$dir"' EXIT
npm pack --silent --pack-destination "$dir" >/dev/null; mv "$dir"/petasos-*.tgz "$dir/petasos.tgz"
docker build -q -t petasos-clean - >/dev/null <<'IMAGE'
FROM ubuntu:24.04
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends curl ca-certificates xz-utils >/dev/null
RUN curl -fsSL "https://nodejs.org/dist/v24.11.1/node-v24.11.1-linux-$([ "$(uname -m)" = aarch64 ] && echo arm64 || echo x64).tar.xz" | tar -xJ -C /usr/local --strip-components=1
RUN useradd -m dev
USER dev
WORKDIR /home/dev
RUN npx --yes @react-native-community/cli init Bare --version 0.88.2 --skip-install --skip-git-init </dev/null >/dev/null && cd Bare && npm install --silent --no-audit --no-fund </dev/null
WORKDIR /home/dev/Bare
IMAGE
docker run -d --name "$name" --cpus 1 --memory 2g --memory-swap 2g -e E2E_TELEMETRY_DISABLED=1 -e CI=1 -e NO_COLOR=1 petasos-clean sleep 1800 >/dev/null
docker cp -q "$dir/petasos.tgz" "$name:/tmp/petasos.tgz"
step() { # name, expected exit code (0 or 1 for any failure), command
  local start=$SECONDS code=0; docker exec "$name" bash -c "$3" >"$dir/log" 2>&1 || code=1
  echo "== $1: $((SECONDS - start)) s"; grep -E 'bundled in|^ +Tests |Duration' "$dir/log" || true
  [ "$code" = "$2" ] || { cat "$dir/log"; echo "FAIL  $1"; exit 1; }
}
step 'install' 0 'npm install -D --no-audit --no-fund /tmp/petasos.tgz'
step 'init, with the download of the host' 0 'npx petasos init'
docker network disconnect bridge "$name"
step 'open' 0 'npx petasos open'
docker network connect bridge "$name"
step 'install e2e, which is optional' 0 'npm install -D --no-audit --no-fund e2e@0.26.1 @e2e-dev/core@0.26.1 && mkdir e2e'
docker network disconnect bridge "$name"
docker exec -i "$name" bash -c 'cat > e2e.config.ts' <<'TS'
import { petasos } from 'petasos/e2e'
export default { tests: 'e2e/*.e2e.ts', targets: [{ name: 'petasos', engine: petasos() }] }
TS
docker exec -i "$name" bash -c 'cat > e2e/opens.e2e.ts' <<'TS'
import { expect, test } from 'e2e'
test('the app opens', async ({ app, screen }) => {
  await app.open()
  await expect(screen.getByText('Welcome to React Native').first()).toBeVisible()
})
TS
step 'e2e' 0 'npx e2e run --target petasos'
step 'e2e after a change that breaks the test' 1 "sed -i \"s/<NewAppScreen/<NewAppScreen style={{display: 'none'}}/; s/<View style={styles.container}>/<View style={{display: 'none'}}>/\" App.tsx && npx e2e run --target petasos"
grep -q 'toBeVisible failed' "$dir/log" || { cat "$dir/log"; exit 1; }
echo "most memory used: $(docker exec "$name" cat /sys/fs/cgroup/memory.peak | awk '{printf "%.1f GB", $1 / 1e9}')"
echo PASS
