#!/bin/bash
# Draws every screen and state of both FAKE apps on one simulator, light and dark, and prints each PNG into the job log
# (@@BEGIN <label> <name> <size> <sha256>, "@@D " base64 lines, @@END <name>, then @@DONE). Run from CI by hand only.
# usage: pictures.sh <label> <apps/ios dir to build> <simulator udid> <derived data dir> <output dir>
set -uo pipefail
LABEL="$1"; IOS="$2"; SIM="$3"; DD="$4"; OUT="$5"
mkdir -p "$OUT"
cd "$IOS"
xcodegen generate || exit 1
for S in MOSS MOSSCode; do
  xcodebuild -project MOSSPhone.xcodeproj -scheme "$S" -sdk iphonesimulator -destination "id=$SIM" -derivedDataPath "$DD" -skipMacroValidation CODE_SIGNING_ALLOWED=NO build 2>&1 | grep -E "error:|BUILD (SUCCEEDED|FAILED)"
  [ "${PIPESTATUS[0]}" -eq 0 ] || exit 1
done
xcrun simctl boot "$SIM" 2>/dev/null || true
xcrun simctl bootstatus "$SIM" -b >/dev/null
xcrun simctl status_bar "$SIM" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
PROD="$DD/Build/Products/Debug-iphonesimulator"
xcrun simctl install "$SIM" "$PROD/MOSS.app" || exit 1
xcrun simctl install "$SIM" "$PROD/MOSS Code.app" || exit 1
MOSS=com.waifucave.moss.ios
CODE=com.waifucave.moss.code.ios
for B in $MOSS $CODE; do xcrun simctl privacy "$SIM" grant camera "$B" || true; done
LONG="Could you also write up what changed this week, with the numbers from the sheet, and send it to the whole team before Friday so nobody is surprised on Monday morning when the new schedule starts?"

shoot() { # appearance, prefix, bundle, name, args...
  local ap="$1" pre="$2" bid="$3" name="$4"; shift 4
  xcrun simctl terminate "$SIM" "$bid" 2>/dev/null || true
  if ! xcrun simctl launch "$SIM" "$bid" -stillMotion "$@" >/dev/null; then echo "@@FAIL launch $pre-$name"; return; fi
  sleep 6
  xcrun simctl io "$SIM" screenshot --type=png "$OUT/$pre-$name-$ap.png" >/dev/null 2>&1 || echo "@@FAIL shot $pre-$name-$ap"
}

for AP in light dark; do
  xcrun simctl ui "$SIM" appearance "$AP"
  # MOSS
  shoot $AP moss $MOSS home -screen home
  shoot $AP moss $MOSS home-unreachable -screen home -scenario unreachable
  shoot $AP moss $MOSS home-empty -screen home -scenario empty
  shoot $AP moss $MOSS conversation-resting -screen conversation
  shoot $AP moss $MOSS conversation-top -screen conversation -scrollTop
  shoot $AP moss $MOSS conversation-midturn -screen conversation -scenario midTurn
  shoot $AP moss $MOSS conversation-question -screen conversation -scenario questionSwitch
  shoot $AP moss $MOSS conversation-card-inline -screen conversation -scenario longCardChat
  shoot $AP moss $MOSS composer-expanded -screen conversation -draft "$LONG" -focus
  shoot $AP moss $MOSS composer-picker -screen conversation -picker
  shoot $AP moss $MOSS needs-you -screen cards
  shoot $AP moss $MOSS needs-you-states -screen cards -scenario cardStates
  shoot $AP moss $MOSS needs-you-provider -screen cards -scenario providerConsent
  shoot $AP moss $MOSS pair-scan -screen pairScan
  shoot $AP moss $MOSS pair-words -screen pairWords
  shoot $AP moss $MOSS settings -screen settings
  shoot $AP moss $MOSS new-bot -screen home -newBot
  shoot $AP moss $MOSS new-bot-try -screen home -newBotTry
  # MOSS Code
  shoot $AP code $CODE sessions -screen sessions
  shoot $AP code $CODE sessions-unreachable -screen sessions -scenario unreachable
  shoot $AP code $CODE sessions-empty -screen sessions -scenario empty
  shoot $AP code $CODE session-resting -screen session -open c3
  shoot $AP code $CODE session-waiting -screen session
  shoot $AP code $CODE session-running -screen session -open c1
  shoot $AP code $CODE session-question -screen session -open c4
  shoot $AP code $CODE session-long-question -screen session -open c5
  shoot $AP code $CODE composer-expanded -screen session -open c3 -draft "$LONG" -focus
  shoot $AP code $CODE composer-picker -screen session -open c3 -picker
  shoot $AP code $CODE needs-you -screen cards
  shoot $AP code $CODE pair-scan -screen pairScan
  shoot $AP code $CODE pair-words -screen pairWords
  shoot $AP code $CODE settings -screen settings
  shoot $AP code $CODE new-session -screen newSession
done

# Print every PNG in the log, in the format decode-pictures.py reads.
N=0
for F in "$OUT"/*.png; do
  [ -f "$F" ] || continue
  NAME="$(basename "$F")"
  echo "@@BEGIN $LABEL $NAME $(stat -f%z "$F") $(shasum -a 256 "$F" | cut -d' ' -f1)"
  base64 -i "$F" | fold -w 200 | sed 's/^/@@D /'
  echo "@@END $NAME"
  N=$((N+1))
done
echo "@@MANIFEST $LABEL $N pictures"
echo "@@DONE"
