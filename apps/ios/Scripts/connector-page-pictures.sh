#!/bin/bash
# The connector's page on both FAKE apps, opened and used by the person's touch (UITests/Shared/ConnectorPageUITests.swift), light and dark, on the
# iPhone it is given and on an iPad. usage: connector-page-pictures.sh <simulator udid> <derived data dir> <output dir>, from apps/ios with the apps
# built (pictures.sh calls it).
set -uo pipefail
PHONE="$1"; DD="$2"; OUT="$3"; failure=0
PAD="$(Scripts/pick-sim.sh "iPad Pro 11-inch (M5)" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")" || { echo "@@FAIL no iPad"; exit 1; }
for device in "$PHONE" "$PAD"; do
  pad=""; [ "$device" = "$PAD" ] && pad=pad-
  xcrun simctl boot "$device" 2>/dev/null || true
  xcrun simctl bootstatus "$device" -b >/dev/null
  xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  # The fake apps' `-dark` only turns dark on: light is the simulator's own.
  xcrun simctl ui "$device" appearance light
  for scheme in MOSS MOSSCode; do
    prefix=moss; bid=com.waifucave.moss.ios
    if [ "$scheme" = MOSSCode ]; then prefix=code; bid=com.waifucave.moss.code.ios; fi
    xcrun simctl terminate "$device" "$bid" 2>/dev/null || true
    log="$DD/connector-page-$pad$prefix.log"
    xcodebuild test -project MOSSPhone.xcodeproj -scheme "$scheme" -destination "id=$device" -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" \
      -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO "-only-testing:${scheme}UITests/ConnectorPageUITests" > "$log" 2>&1 || failure=1
    echo "-- $pad$prefix"; grep -E "Test Case|error:" "$log" | cut -c1-400 | tail -12
    container="$(xcrun simctl get_app_container "$device" "$bid.uitests.xctrunner" data)" || { failure=1; continue; }
    for f in "$container"/tmp/connector-page-*.png; do [ -f "$f" ] && cp "$f" "$OUT/$pad$prefix-$(basename "$f")"; done
  done
done
exit "$failure"
