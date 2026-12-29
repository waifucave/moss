#!/bin/bash
# Draws ShopPictures of both sample apps on the simulators named, and prints each picture into the job's log, a JPEG of its full size, in the pictures' format.
# usage: shop-pictures.sh <short name=simulator name[:test,test]>...   (GitHub only)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$RUNNER_TEMP/shots"; mkdir -p "$OUT"
Scripts/real-project.sh project.yml
built=0; bad=0
for one in "$@"; do
  NAME="${one#*=}"; TEST=""; case "$NAME" in *:*) TEST="${NAME#*:}"; NAME="${NAME%%:*}" ;; esac
  SIM="$(Scripts/pick-sim.sh "$NAME")"
  if [ $built = 0 ]; then
    for s in MOSS MOSSCode; do
      xcodebuild build-for-testing -project MOSSPhone.xcodeproj -scheme $s -destination "id=$SIM" -derivedDataPath "$RUNNER_TEMP/dd" -clonedSourcePackagesDirPath "$RUNNER_TEMP/spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$RUNNER_TEMP/build-$s.log" 2>&1 || { grep -E "error:" "$RUNNER_TEMP/build-$s.log" | sort -u | head -40; exit 1; }
    done
    built=1
  fi
  xcrun simctl boot "$SIM" 2>/dev/null || true
  xcrun simctl bootstatus "$SIM" -b > /dev/null
  xcrun simctl status_bar "$SIM" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
  xcrun simctl spawn "$SIM" defaults write com.apple.keyboard.preferences DidShowContinuousPathIntroduction -bool true || true
  for s in MOSS MOSSCode; do
    TEST_RUNNER_SHOTS="$OUT" TEST_RUNNER_SHOTS_DEVICE="${one%%=*}" xcodebuild test-without-building -xctestrun "$(ls "$RUNNER_TEMP"/dd/Build/Products/"$s"_*.xctestrun)" -destination "id=$SIM" \
      $(if [ -z "$TEST" ]; then echo "-only-testing:${s}UITests/ShopPictures"; else for t in ${TEST//,/ }; do echo "-only-testing:${s}UITests/ShopPictures/$t"; done; fi) 2>&1 | tee "$RUNNER_TEMP/$s.log" | grep -E "Test Case|error:|Executed|Failed to|^ +t = .*(Tap|Swipe|Press|Type|idle|notification|animation)" | cut -c1-200 || true
    grep -qE "Executed [1-9][0-9]* tests?, with 0 failures" "$RUNNER_TEMP/$s.log" || { echo "::error::$s on $NAME: not every row passed"; bad=1; }
  done
  # (Only to make room for the next one: a shutdown that never answered kept a job from printing its pictures.)
  [ $# = 1 ] || xcrun simctl shutdown "$SIM" || true
done
for png in "$OUT"/*.png; do
  [ -f "$png" ] || continue
  jpg="${png%.png}.jpg"; sips -s format jpeg -s formatOptions 88 "$png" --out "$jpg" > /dev/null
  echo "@@BEGIN after $(basename "$jpg") $(stat -f %z "$jpg") $(shasum -a 256 "$jpg" | cut -d' ' -f1)"
  base64 -b 76 -i "$jpg" | sed 's/^/@@D /'
  echo "@@END $(basename "$jpg")"
done
exit $bad
