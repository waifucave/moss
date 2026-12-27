#!/bin/bash
# The connector's page on both FAKE apps, opened and used by the person's touch (UITests/Shared/ConnectorPageUITests.swift), light and dark, on the
# iPhone it is given and on an iPad. usage: connector-page-pictures.sh <simulator udid> <derived data dir> <output dir>, from apps/ios with the apps
# built (pictures.sh calls it).
set -uo pipefail
PHONE="$1"; DD="$2"; OUT="$3"; failure=0
PAD="$(Scripts/pick-sim.sh "iPad Pro 11-inch (M5)" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")" || { echo "@@FAIL no iPad"; exit 1; }
for device in "$PHONE" "$PAD"; do
  # One at a time: a simulator that has just started takes all of this computer by itself (Scripts/simulator.md).
  pad=""; if [ "$device" = "$PAD" ]; then pad=pad-; xcrun simctl shutdown "$PHONE" || true; fi
  xcrun simctl boot "$device" 2>/dev/null || true
  xcrun simctl bootstatus "$device" -b >/dev/null
  xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  # The fake apps' `-dark` only turns dark on: light is the simulator's own.
  xcrun simctl ui "$device" appearance light
  for scheme in MOSS MOSSCode; do
    prefix=moss; bid=com.waifucave.moss.ios
    if [ "$scheme" = MOSSCode ]; then prefix=code; bid=com.waifucave.moss.code.ios; fi
    xcrun simctl terminate "$device" "$bid" 2>/dev/null || true
    log="$DD/connector-page-$pad$prefix.log"; red=0; began="$(date '+%Y-%m-%d %H:%M:%S')"
    echo "-- $pad$prefix, load $(sysctl -n vm.loadavg)"
    xcodebuild test -project MOSSPhone.xcodeproj -scheme "$scheme" -destination "id=$device" -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" \
      -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO "-only-testing:${scheme}UITests/ConnectorPageUITests" > "$log" 2>&1 || { failure=1; red=1; }
    echo "load after: $(sysctl -n vm.loadavg)"; grep -E "Test Case|error:|^PAGE " "$log" | cut -c1-400 | tail -16
    # How far each page came, and when, as the app says it (ConnectorPageView.swift).
    perl -e 'alarm 120; exec @ARGV' xcrun simctl spawn "$device" log show --style compact --start "$began" --predicate 'subsystem == "'"$bid"'" AND category == "page"' 2>&1 | cut -c1-200 | tail -60
    # What the web view did, and when, for a page that didn't come.
    [ "$red" = 0 ] || perl -e 'alarm 120; exec @ARGV' xcrun simctl spawn "$device" log show --style compact --info --start "$began" \
      --predicate 'subsystem == "com.apple.WebKit" AND (process == "MOSS" OR process == "MOSS Code") AND (category == "Loading" OR category == "Process" OR category == "ContentRuleLists" OR category == "ProcessSwapping")' 2>&1 | cut -c1-260 | head -160
    container="$(xcrun simctl get_app_container "$device" "$bid.uitests.xctrunner" data)" || { failure=1; continue; }
    for f in "$container"/tmp/connector-page-*.png; do [ -f "$f" ] && cp "$f" "$OUT/$pad$prefix-$(basename "$f")"; done
  done
done
# What a person waits for on a computer that isn't busy: the simulator is left alone until it is calm, then a conversation with a page is opened three times.
calm() { local i; for i in $(seq 1 40); do [ "$(sysctl -n vm.loadavg | awk '{ print ($2 < 6) }')" = 1 ] && return 0; sleep 15; done; return 1; }
calm && quiet=calm || quiet="still busy after 10 minutes"
echo "-- how long a page takes, $quiet, load $(sysctl -n vm.loadavg)"
for i in 1 2 3; do
  began="$(date '+%Y-%m-%d %H:%M:%S')"
  xcrun simctl terminate "$PAD" com.waifucave.moss.ios 2>/dev/null || true
  xcrun simctl launch "$PAD" com.waifucave.moss.ios -screen conversation -open alpha -scenario quiet -settingsTab connector-page -stillMotion > /dev/null || true
  sleep 25
  echo "opening $i, load $(sysctl -n vm.loadavg)"
  perl -e 'alarm 120; exec @ARGV' xcrun simctl spawn "$PAD" log show --style compact --start "$began" --predicate 'subsystem == "com.waifucave.moss.ios" AND category == "page"' 2>&1 | cut -c1-200 | grep "page\]" || true
done
exit "$failure"
