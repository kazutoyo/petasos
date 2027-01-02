#!/bin/bash
# Runs every check against the built host. Needs `npm install` once. usage: scripts/check.sh
set -uo pipefail
cd "$(dirname "$0")/.."; log=$(mktemp -d); trap 'rm -rf "$log"' EXIT; failed=0
cache=${PETASOS_RN:-.rn}/private/react-native-fantom/build/tester-opt/CMakeCache.txt
has() { [ ! -e "${PETASOS_RN:-.rn}/prebuilt.json" ] || return 0; for name; do grep -q "^PETASOS_$name:UNINITIALIZED=." "$cache" || return 1; done; } # linked by scripts/build-native.sh
export E2E_TELEMETRY_DISABLED=1 # sending it takes longer than the tests
run() { local name=$1 start=$SECONDS; shift; "$@" > "$log/$name" 2>&1; echo $? > "$log/$name.status"; echo $((SECONDS - start)) > "$log/$name.time"; }
report() { for name; do if [ "$(cat "$log/$name.status")" = 0 ]; then echo "ok    $name ($(cat "$log/$name.time") s)"; else echo "FAIL  $name"; tail -40 "$log/$name"; failed=1; fi; done; }
run ios scripts/test.sh ios & run android scripts/test.sh android & wait
report ios android
run lottie node test/lottie.mjs & run input-echo node test/input-echo.mjs & run scroll-responder node test/scroll-responder.mjs & run e2e-adapter node test/e2e-adapter.mjs & wait
report lottie input-echo scroll-responder e2e-adapter
texts=; [ "$(uname)" = Darwin ] || texts=android # the fonts of iOS only come with macOS
for suite in clock diagnostics flows lifecycle mcp; do
  run "session-$suite" node "test/session-$suite.mjs" &
done
for platform in ios android; do
  run "inspect-$platform" node test/session-inspect.mjs "$platform" &
  run "integration-$platform" node test/session-integration.mjs "$platform" &
done
wait
report session-clock session-diagnostics session-flows session-lifecycle session-mcp inspect-ios inspect-android integration-ios integration-android
run session-ios node test/session.mjs ios & run session-android node test/session.mjs android --diff & run verify-config node test/verify-config.mjs & run verify node test/verify.mjs & wait
report session-ios session-android verify-config verify
run verify-reachability node test/verify-reachability.mjs & run verify-runner node test/verify-runner.mjs & run verify-fixture node test/verify-fixture-smoke.mjs & wait
report verify-reachability verify-runner verify-fixture
# Run timing-sensitive host restart and watchdog checks before the CPU-heavy parallel suites.
run host-lifecycle node test/host-lifecycle.mjs
run regression npm run test:regression & run gestures-native-view node test/gestures-native-view.mjs & run open-actions node test/open-actions.mjs & run screenshot-labels node test/screenshot-labels.mjs &
run typecheck npm run typecheck & run compat node scripts/check-compat.mjs & run cli-ux node test/cli-ux.mjs & run contracts node test/contracts.mjs & run rn-contracts node test/rn-contracts.mjs & run source-map node test/source-map.mjs & run plugin-registry node test/plugin-registry.mjs & run module-isolation node test/module-isolation.mjs & run app-fonts node test/app-fonts.mjs & run modal node test/modal.mjs & run expo-ui node test/expo-ui.mjs & run keyboard node test/keyboard.mjs & run expo node test/expo.mjs & run expo-go node test/expo-go.mjs & run permissions node test/permissions.mjs & run dialogs node test/dialogs.mjs & run unsupported node test/unsupported.mjs & run stage1 node test/stage1.mjs & run stage2 node test/stage2.mjs & run stage3 node test/stage3.mjs & run draft node test/draft.mjs & run package node test/package.mjs & native=
if has NITRO MMKV; then native=nitro; run nitro node test/nitro.mjs & else echo "skip  nitro (needs scripts/build-native.sh with an app that has MMKV)"; fi
if has NITRO UNISTYLES GESTURES; then native="$native modules"; run modules node test/modules.mjs & else echo "skip  modules (needs scripts/build-native.sh with an app that has Unistyles and Gesture Handler)"; fi
run assets node test/assets.mjs & run svg node test/svg.mjs & run image-loader node test/image-loader.mjs & run intl node test/intl.mjs & run engine npm test & run e2e sh -c 'cd adapters/e2e/example && ../../../node_modules/.bin/e2e run' &
canary=
host_tag=$(scripts/host-name.sh)
if [ ! -e "${PETASOS_RN:-.rn}/prebuilt.json" ] || grep -q "\"name\": \"$host_tag-" "${PETASOS_RN:-.rn}/prebuilt.json" || grep -qE "registerComponent\\(['\"]canary['\"]" "${PETASOS_RN:-.rn}/bundles/index-ios.js"; then
  canary=e2e-canary
  run e2e-canary sh -c 'cd adapters/e2e/example && ../../../node_modules/.bin/e2e run --config canary.config.ts --output .e2e-canary' &
else
  echo "skip  e2e-canary (needs a host built with example/Canary.js)"
fi
run network node test/network.mjs & run text node test/text.mjs $texts & run e2e-network sh -c 'cd adapters/e2e/example && ../../../node_modules/.bin/e2e run --config network.config.ts --output .e2e-network' & wait
report regression gestures-native-view open-actions screenshot-labels typecheck compat cli-ux contracts host-lifecycle rn-contracts source-map plugin-registry module-isolation app-fonts modal assets svg image-loader intl keyboard expo expo-go expo-ui permissions dialogs unsupported stage1 stage2 stage3 draft package $native network text engine e2e e2e-network $canary
exit $failed
