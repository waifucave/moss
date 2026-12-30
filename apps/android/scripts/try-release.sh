#!/bin/bash
# The Android release's own checks, on GitHub only (.github/workflows/android-release.yml).
#   try-release.sh look <unsigned>            what the two APKs say of themselves, and that no part of the sample build is in them
#   try-release.sh run <signed> <pictures>    both installed on the emulator that is up, opened, put away, updated; then the sample build's background work
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(cat ../../VERSION)"
TOOLS="$(ls -d "$ANDROID_HOME"/build-tools/*/ | sort -V | tail -1)"
fail() { echo "::error::$*"; exit 1; }

look() {
  local apk id want dir said so align
  for one in "moss-unsigned.apk com.waifucave.moss.android" "moss-code-unsigned.apk com.waifucave.moss.code.android"; do
    read -r apk id <<< "$one"
    said="$("$TOOLS/aapt2" dump badging "$1/$apk")"
    echo "$apk: $(stat -c %s "$1/$apk") bytes; $(head -1 <<< "$said")"
    for want in "package: name='$id'" "versionName='$VERSION'" "targetSdkVersion:'36'" "minSdkVersion:'26'"; do grep -qF -- "$want" <<< "$said" || fail "$apk has no $want"; done
    if grep -q application-debuggable <<< "$said"; then fail "$apk is debuggable"; fi
    grep "^uses-permission" <<< "$said" | sort
    dir="$(mktemp -d)"; unzip -qq "$1/$apk" -d "$dir"
    # Phones with 16 KB memory pages load only libraries laid out for them (64-bit ones; Google Play refuses others).
    while IFS= read -r so; do
      align="$(readelf -lW "$so" | awk '$1 == "LOAD" { print $NF }' | sort -u | tr '\n' ' ')"
      echo "  ${so#"$dir"/lib/}: pages of $align"
      for a in $align; do [ $((a)) -ge 16384 ] || fail "${so#"$dir"/} is laid out for pages of $a"; done
    done < <(find "$dir/lib/arm64-v8a" "$dir/lib/x86_64" -name '*.so')
    rm -f "$dir/assets/licences.json"
    for want in FakeEngineClient phone/client/SampleData FakeLaunch "moss-pair:sample" "Fix the flaky pairing test"; do
      if grep -rlaF -- "$want" "$dir" > /dev/null; then fail "$apk holds \"$want\""; fi
    done
    rm -rf "$dir"
  done
}

shot() { sleep "${2:-3}"; adb exec-out screencap -p > "$SEEN/android-16-$1.png"; }
front() { # front <package>: its own window is in front
  local i
  for i in $(seq 1 20); do adb shell dumpsys activity activities | grep -E "ResumedActivity" | grep -q "$1/" && return; sleep 1; done
  adb logcat -d -t 200 '*:E' | tail -60; fail "$1 isn't in front"
}
open() { adb shell am start -W -n "$1/.MainActivity" "${@:2}" > /dev/null; front "$1"; }
# press <words or a description>: the middle of what says exactly that, once it is there.
press() {
  local i at
  for i in $(seq 1 25); do
    adb shell uiautomator dump /sdcard/page.xml > /dev/null 2>&1 || true
    at="$(adb exec-out cat /sdcard/page.xml 2> /dev/null | python3 -I -c '
import re, sys, xml.etree.ElementTree as tree
try: page = tree.fromstring(sys.stdin.read())
except tree.ParseError: sys.exit()
for n in page.iter("node"):
    if sys.argv[1] in (n.get("text"), n.get("content-desc")):
        a, b, c, d = map(int, re.findall(r"\d+", n.get("bounds"))); print((a + c) // 2, (b + d) // 2); break
' "$1")" || true
    # shellcheck disable=SC2086
    if [ -n "$at" ]; then [ "${2:-press}" = look ] || adb shell input tap $at; return; fi
    sleep 1
  done
  adb exec-out screencap -p > "$SEEN/android-16-not-found.png"; fail "\"$1\" isn't on the page"
}
# demo <package> <short name>: the demo of the release app itself, from the small link and back.
demo() {
  press "Try a demo"; press "Demo. Everything here is made up." look; shot "$2-demo" 3
  if [ "$2" = moss ]; then
    press "Message Poppy"; sleep 1; adb shell input text "Plan%sa%squiet%sweekend%sby%sthe%ssea"; press Send; shot "$2-demo-answer" 6
    adb shell input keyevent 4; shot "$2-demo-answer-whole" 2
  else
    press "Open the side panel"; shot "$2-demo-sessions" 2
  fi
  press "Leave the demo"; press "Get started" look; front "$1"
}
alive() { if adb logcat -d -b crash | grep -E "FATAL|Fatal signal" -A 20; then fail "an app crashed"; fi; }

run() {
  SEEN="$2"; mkdir -p "$SEEN"
  adb logcat -c; adb logcat -b crash -c
  echo "Android $(adb shell getprop ro.build.version.release), API $(adb shell getprop ro.build.version.sdk), pages of $(adb shell getconf PAGE_SIZE)"
  local apk id
  for apk in "$1"/*.apk; do adb install "$apk"; done
  for id in com.waifucave.moss.android com.waifucave.moss.code.android; do
    open "$id"; shot "$id-first" 8
    # Back from the first page leaves the app, by the system's own way.
    adb shell input keyevent 4; sleep 2
    if adb shell dumpsys activity activities | grep ResumedActivity | grep -q "$id/"; then fail "Back stayed in $id"; fi
    open "$id"
    adb shell settings put system accelerometer_rotation 0; adb shell settings put system user_rotation 1; shot "$id-first-turned" 4
    adb shell settings put system user_rotation 0; sleep 2; front "$id"
    if [ "$id" = com.waifucave.moss.android ]; then demo "$id" moss; else demo "$id" code; fi
  done
  # The next version goes over this one, and nothing is lost: the same key signed it.
  for apk in "$1"/*.apk; do adb install -r "$apk"; done
  alive
  echo "both release apps: installed, opened, left with Back, turned, their demos tried, and updated"

  # What an app does in the background is only seen with something to keep: the sample build has bots and sessions.
  for app in moss code; do
    id=com.waifucave.moss.android; [ $app = moss ] || id=com.waifucave.moss.code.android
    adb uninstall "$id" > /dev/null
    adb install -g "$app/build/outputs/apk/fake/debug/$app-fake-debug.apk"
    if [ $app = moss ]; then open "$id" --es screen conversation; else open "$id" --es screen session --es scenario tabBarMany; fi
    shot "$app-sample" 8
    adb shell input keyevent 3; sleep 4
    adb shell dumpsys activity services "$id" > "$SEEN/services.txt"
    grep -q "KeepCurrentService" "$SEEN/services.txt" && grep -q "isForeground=true" "$SEEN/services.txt" || { cat "$SEEN/services.txt"; fail "$app keeps nothing current in the background"; }
    grep -E "isForeground|foregroundServiceType|types=" "$SEEN/services.txt" | head -3
    adb shell cmd statusbar expand-notifications; shot "$app-kept" 3; adb shell cmd statusbar collapse; sleep 1
    open "$id"; sleep 2
    if adb shell dumpsys activity services "$id" | grep -q "KeepCurrentService"; then fail "$app keeps its service in front"; fi
    # From a conversation Back goes to the list, not out of the app.
    adb shell input keyevent 4; sleep 2; front "$id"; shot "$app-back" 1
    adb shell input keyevent 3
  done
  rm -f "$SEEN/services.txt"
  alive
  echo "the sample apps: kept current in the background, let go in front, Back to the list"
}

"$@"
