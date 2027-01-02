#!/usr/bin/env bash
# The keyboard pulled about many times over on the emulator that is up (changesTest/KeyboardPullTest.kt), in both fake apps.
# Run with the instrumentation itself and not Gradle's test task, which would throw away the pictures of the rows before it.
#   scripts/keyboard-pulls.sh [turns]
set -euo pipefail
adb logcat -G 16M
cd "$(dirname "$0")/.."
turns=${1:-60}
adb shell settings put secure show_ime_with_hard_keyboard 1
# shellcheck disable=SC2086
gradle --no-daemon ${VERIFY_ARGS:-} :moss:installFakeDebug :moss:installFakeDebugAndroidTest :code:installFakeDebug :code:installFakeDebugAndroidTest
for app in com.waifucave.moss.android com.waifucave.moss.code.android; do for row in aTapOnTheBoxBringsTheKeyboardUp pullingTheKeyboardAboutDoesNotEndTheApp; do
  # (A limit of its own: an emulator or an app that has stopped answering would otherwise hold the job to its end without a word.)
  said=$(timeout 420 adb shell am instrument -w -e class "com.waifucave.moss.phone.changes.KeyboardPullTest#$row" -e keyboardPulls "$turns" "$app.test/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r') || true
  echo "$said" | tail -40
  timeout 60 adb logcat -d -s KeyboardPull:I | cut -c1-1500 | tail -900 || true
  adb logcat -c
  if ! grep -q '^OK (1 test)' <<<"$said"; then
    echo "keyboard pulls: $app did not pass $row ($turns turns)"
    timeout 20 adb shell echo "the emulator still answers" || echo "the emulator no longer answers"
    timeout 30 adb logcat -d -s KeyboardPull:I | tail -5 || true
    # (What the app asked of the keyboard and what the system made of it, where it stopped coming up.)
    timeout 30 adb logcat -d -s InsetsController:V ImeTracker:V InputMethodManager:V KeyboardPull:V | tail -120 || true
    timeout 30 adb logcat -d -b crash | tail -40 || true
    timeout 30 adb logcat -d -s ActivityManager:E | grep -A30 "ANR in" | head -60 || true
    bad=1
  fi
  echo "keyboard pulls: $app passed $row"
done; done
exit ${bad:-0}
