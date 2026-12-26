#!/bin/bash
# Runs every check against the built host. Needs `npm install` in engine/ once. usage: scripts/check.sh
set -uo pipefail
cd "$(dirname "$0")/.."; log=$(mktemp -d); trap 'rm -rf "$log"' EXIT; failed=0
run() { local name=$1; shift; "$@" > "$log/$name" 2>&1; echo $? > "$log/$name.status"; }
report() { for name; do if [ "$(cat "$log/$name.status")" = 0 ]; then echo "ok    $name"; else echo "FAIL  $name"; tail -40 "$log/$name"; failed=1; fi; done; }
run ios scripts/test.sh ios & run android scripts/test.sh android & wait
report ios android
texts=; [ "$(uname)" = Darwin ] || texts=android # the fonts of iOS only come with macOS
run keyboard node test/keyboard.mjs & run expo node test/expo.mjs & run nitro node test/nitro.mjs & run modules node test/modules.mjs &
run assets node test/assets.mjs & run intl node test/intl.mjs & run engine npm test --prefix engine & run e2e sh -c 'cd engine/example && ../node_modules/.bin/e2e run' &
run network node test/network.mjs & run text node test/text.mjs $texts & run e2e-network sh -c 'cd engine/example && ../node_modules/.bin/e2e run --config network.config.ts --output .e2e-network' & wait
report assets intl keyboard expo nitro modules network text engine e2e e2e-network
exit $failed
