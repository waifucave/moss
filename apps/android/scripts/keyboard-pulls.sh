#!/usr/bin/env bash
# The keyboard pulled about many times over on the emulator that is up (changesTest/KeyboardPullTest.kt), in both fake apps.
# Run with the instrumentation itself and not Gradle's test task, which would throw away the pictures of the rows before it.
#   scripts/keyboard-pulls.sh [turns]
set -euo pipefail
cd "$(dirname "$0")/.."
turns=${1:-60}
adb shell settings put secure show_ime_with_hard_keyboard 1
# shellcheck disable=SC2086
gradle --no-daemon ${VERIFY_ARGS:-} :moss:installFakeDebug :moss:installFakeDebugAndroidTest :code:installFakeDebug :code:installFakeDebugAndroidTest
for app in com.waifucave.moss.android com.waifucave.moss.code.android; do
  said=$(adb shell am instrument -w -e class com.waifucave.moss.phone.changes.KeyboardPullTest -e keyboardPulls "$turns" "$app.test/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r')
  echo "$said" | tail -20
  grep -q '^OK (1 test)' <<<"$said" || { adb logcat -d -b crash | tail -60; exit 1; }
  echo "keyboard pulls: $app stood $turns turns"
done
