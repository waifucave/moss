#!/usr/bin/env bash
# The walk: both fake apps on the emulator that is up, from many starts, with what a person and the system do to them: dark and light, the
# largest text, a turned device, leaving and coming back, the process ended while away, and random touches. It prints every crash and every
# "isn't responding" it met. Arguments: the folder for pictures, and `moss` or `code` (both when absent).
set -uo pipefail
out="${1:?a folder for the pictures}"; only="${2:-}"; mkdir -p "$out"
events="${WALK_EVENTS:-500}"
findings="$out/findings.txt"; : > "$findings"
moss=com.waifucave.moss.android; code=com.waifucave.moss.code.android

check() { # <label>: 1 when the app crashed or hung since the last check
  local log
  log=$( { adb logcat -b crash -d; adb logcat -d -s ActivityManager:E | grep -A12 "ANR in com.waifucave"; } 2>/dev/null )
  # (The crash buffer also holds what the emulator's own programs die of, its screen capture for one.)
  if grep -qE "(Process: |ANR in |>>> )com\.waifucave\.moss" <<<"$log"; then
    { echo "FOUND [$1]"; grep -m1 -B3 -A60 -E "(Process: |ANR in |>>> )com\.waifucave\.moss" <<<"$log"; } | tee -a "$findings"
    adb logcat -b crash -c; adb logcat -c
    return 1
  fi
  return 0
}
# (Taken from the emulator's side: on Android 17 its own `screencap` often dies and leaves an empty file.)
shot() {
  local taken="$out/.shot"
  rm -rf "$taken"; mkdir -p "$taken"
  adb emu screenrecord screenshot "$taken" >/dev/null 2>&1
  mv "$taken"/*.png "$out/$1.png" 2>/dev/null || adb exec-out screencap -p > "$out/$1.png" 2>/dev/null
}
resume() { adb shell monkey -p "$1" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 2; }
look() { adb shell cmd uimode night "$1" >/dev/null 2>&1; sleep 1; }
text() { adb shell settings put system font_scale "$1"; sleep 1; }
turn() { adb shell settings put system user_rotation "$1"; sleep 1; }

walk() { # <package> <screen> <scenario> <seed>
  local p=$1 name="moss-$2-$3"; [ "$p" = "$code" ] && name="code-$2-$3"
  adb shell am force-stop "$p"; adb logcat -c; adb logcat -b crash -c
  adb shell am start -W -n "$p/.MainActivity" --es screen "$2" --es scenario "$3" >/dev/null 2>&1; sleep 2
  check "$name: opening" || return
  shot "$name-light"
  look yes; check "$name: dark while open" || return; shot "$name-dark"
  look no; check "$name: light again" || return
  text 2.0; check "$name: largest text while open" || { text 1.0; return; }; shot "$name-large"
  turn 1; check "$name: turned, largest text" || { turn 0; text 1.0; return; }; shot "$name-large-turned"
  turn 0; text 1.0; check "$name: turned back" || return
  adb shell input keyevent HOME; sleep 1; resume "$p"; check "$name: left and came back" || return
  adb shell input keyevent HOME; sleep 1; adb shell am kill "$p"; sleep 1; resume "$p"; check "$name: process ended while away" || return
  adb shell input keyevent BACK; sleep 1; check "$name: back after return" || return
  adb shell am force-stop "$p"
  adb shell am start -W -n "$p/.MainActivity" --es screen "$2" --es scenario "$3" >/dev/null 2>&1; sleep 1
  timeout 240 adb shell monkey -p "$p" -s "$4" --throttle 25 --pct-syskeys 0 --pct-appswitch 3 --pct-anyevent 0 --pct-trackball 0 --pct-nav 4 \
    --pct-majornav 12 --pct-touch 55 --pct-motion 20 --pct-flip 1 -v "$events" > "$out/monkey.log" 2>&1
  local met=""
  grep -qE "// (CRASH|NOT RESPONDING): com\.waifucave" "$out/monkey.log" && met=1
  check "$name: random touches, seed $4" || met=1
  if [ -n "$met" ]; then { echo "FOUND [$name: random touches, seed $4]"; grep -A25 "// CRASH\|NOT RESPONDING" "$out/monkey.log" | head -60; } | tee -a "$findings"; return; fi
  # Turned and dark again in whatever place the touches led to, then left, ended and resumed there.
  look yes; turn 1; text 2.0; check "$name: dark, turned, large where the touches led" || { look no; turn 0; text 1.0; return; }; shot "$name-after"
  look no; turn 0; text 1.0
  adb shell input keyevent HOME; sleep 1; adb shell am kill "$p"; sleep 1; resume "$p"; check "$name: process ended where the touches led" || return
  echo "walked $name"
}

adb shell settings put system accelerometer_rotation 0
adb shell settings put global window_animation_scale 0; adb shell settings put global transition_animation_scale 0

seed=100
if [ -z "$only" ] || [ "$only" = moss ]; then
  for s in home:idle home:unpaired home:empty home:loading home:unreachable home:multiHost home:longNames \
    conversation:idle conversation:midTurn conversation:delivery conversation:visualReply conversation:quietLines conversation:connectToken \
    conversation:claudeOnGoogle conversation:composerControls conversation:unreachable conversation:sendFails conversation:approvals \
    conversation:warnings conversation:tallQuestion conversation:severalQuestions conversation:connectorPage conversation:keptFiles conversation:questionEnds \
    cards:idle cards:inventedCard cards:tallCard cards:unlockScreen cards:pluginOk cards:appAccessAll cards:editBot cards:connectAll cards:cardStates \
    settings:idle settings:multiHost settings:olderSettings settings:joinedHosts search:idle newBot:idle newBot:botLimit browser:browserTab \
    screenWatch:screenShare notices:notices pairScan:idle pairWords:idle pairLink:idle pairLinkOther:idle; do
    seed=$((seed+1)); walk $moss "${s%%:*}" "${s##*:}" $seed
  done
fi
if [ -z "$only" ] || [ "$only" = code ]; then
  for s in home:idle home:unpaired home:empty home:loading home:unreachable home:multiHost home:longNames home:tabBar home:tabBarMany home:projects \
    home:nested home:chats home:chatVersions home:branches home:heldCard home:newReplies home:noLevel \
    session:idle session:work session:sideChats session:messageBox session:codePlan session:thinking session:quietLines \
    session:composerControls session:codeWords session:codeQuestionsOver session:visualReply session:delivery session:sendFails \
    cards:idle cards:proposal cards:wantedBy settings:idle settings:multiHost newSession:idle newSession:unreachable search:idle notices:notices \
    barEdit:tabBarMany barIcons:tabBar screenWatch:screenShare browser:browserTab pairScan:idle pairWords:idle; do
    seed=$((seed+1)); walk $code "${s%%:*}" "${s##*:}" $seed
  done
fi

adb shell settings put system font_scale 1.0; adb shell cmd uimode night no >/dev/null 2>&1; turn 0
echo "=== walk: $(grep -c '^FOUND' "$findings") findings"
grep '^FOUND' "$findings" || true
