#!/bin/bash
# The connector's page on both FAKE apps, opened and used by the person's touch (UITests/Shared/ConnectorPageUITests.swift), light and dark.
# usage: connector-page-pictures.sh <simulator udid> <derived data dir> <output dir>, from apps/ios with the apps built (pictures.sh calls it).
set -uo pipefail
SIM="$1"; DD="$2"; OUT="$3"; failure=0
# The fake apps' `-dark` only turns dark on: light is the simulator's own.
xcrun simctl ui "$SIM" appearance light
for scheme in MOSS MOSSCode; do
  prefix=moss; bid=com.waifucave.moss.ios
  if [ "$scheme" = MOSSCode ]; then prefix=code; bid=com.waifucave.moss.code.ios; fi
  xcrun simctl terminate "$SIM" "$bid" 2>/dev/null || true
  xcodebuild test -project MOSSPhone.xcodeproj -scheme "$scheme" -destination "id=$SIM" -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" \
    -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO "-only-testing:${scheme}UITests/ConnectorPageUITests" > "$DD/connector-page-$prefix.log" 2>&1 || failure=1
  grep -E "Test Case|error:" "$DD/connector-page-$prefix.log" | tail -12
  container="$(xcrun simctl get_app_container "$SIM" "$bid.uitests.xctrunner" data)" || { failure=1; continue; }
  for f in "$container"/tmp/connector-page-*.png; do [ -f "$f" ] && cp "$f" "$OUT/$prefix-$(basename "$f")"; done
done
exit "$failure"
