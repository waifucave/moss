#!/usr/bin/env bash
# Measuring only: both keyboard rows in both fake apps, with one way of following the finger. $1: ours | compose | none, $2: a seed.
set -uo pipefail
cd "$(dirname "$0")/.."
adb logcat -G 16M
adb shell settings put secure show_ime_with_hard_keyboard 1
gradle --no-daemon :moss:installFakeDebug :moss:installFakeDebugAndroidTest :code:installFakeDebug :code:installFakeDebugAndroidTest || exit 1
adb shell dumpsys input_method | grep -E "mCurMethodId|mCurId" | head -3
for app in com.waifucave.moss.android com.waifucave.moss.code.android; do
  for row in aTapOnTheBoxBringsTheKeyboardUp pullingTheKeyboardAboutDoesNotEndTheApp; do
    adb logcat -c
    echo "=== $app $row by $1"
    timeout 600 adb shell am instrument -w -e class "com.waifucave.moss.phone.changes.KeyboardPullTest#$row" -e keyboardPulls 60 -e by "$1" -e seed "$2" "$app.test/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r' | tail -12
    adb logcat -d -s KeyboardPull:I '*:F' | cut -c1-1500
    adb logcat -d -b crash | tail -30
  done
done
