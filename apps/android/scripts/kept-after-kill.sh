#!/usr/bin/env bash
# The process really ended while the app is away, on the emulator that is up, with the fake MOSS Code: brought back, it is on the
# session that was open, and the picture attached to the unsent message is still there. (The rows on the JVM restore a screen
# within one process, which keeps what a real end does not.) Takes the installed app: `:code:installFakeDebug`.
set -euo pipefail
p=com.waifucave.moss.code.android
title="Fix the flaky pairing test"
here=$(mktemp -d)

# (The old dump goes first: a dump that fails would otherwise leave a screen of before to be read.)
screen() {
  adb shell rm -f /sdcard/kept.xml >/dev/null 2>&1 || true
  adb shell uiautomator dump /sdcard/kept.xml >/dev/null 2>&1 || true
  adb exec-out cat /sdcard/kept.xml 2>/dev/null || true
}
fail() {
  echo "kept after a kill: $1"
  screen | grep -oE '(text|content-desc)="[^"]+"' | head -40 || true
  adb logcat -d -b crash | tail -40 || true
  exit 1
}
# Where the middle of the node with these words is, if it is on the screen: its text or description is them, or begins with them
# and goes on after a full stop (a row of a list says its title, where it is and how it stands).
place() {
  screen | python3 -I -c 'import re, sys
for node in re.findall(r"<node [^>]*>", sys.stdin.read()):
    if re.search("(?:text|content-desc)=\"%s(?:\\. [^\"]*)?\"" % re.escape(sys.argv[1]), node):
        a, b, c, d = map(int, re.search(r"bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"", node).groups())
        print((a + c) // 2, (b + d) // 2)
        break' "$1"
}
waits() { local i; for i in $(seq 30); do [ -n "$(place "$1")" ] && return 0; sleep 1; done; fail "not on the screen: $1"; }
tap() { waits "$1"; adb shell input tap $(place "$1"); sleep 1; }
pid() { adb shell pidof "$p" | tr -d '\r' || true; }
ended() {
  local was now
  adb shell input keyevent HOME; sleep 3
  was=$(pid)
  [ -n "$was" ] || fail "the app was not running"
  # (As memory running short does it: a signal, from the emulator image's root. `am kill` leaves a process with a running
  # service alone. Only this command is root's: a shell that is all root can hand no other app the leave to read a picture.)
  adb shell su 0 kill -9 $was; sleep 2
  now=$(pid)
  [ "$now" != "$was" ] || fail "the process was not ended"
  adb shell monkey -p "$p" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  sleep 4
}

# A picture of another app's to share.
python3 -I -c 'import struct, sys, zlib
w, h = 90, 60
rows = b"".join(b"\0" + b"\xf0\x69\x4c" * w for _ in range(h))
chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
open(sys.argv[1], "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))' "$here/kept.png"
# (Just booted, the emulator's storage may not take a file yet.)
pushed=""
for i in $(seq 30); do
  adb shell mkdir -p /sdcard/Pictures >/dev/null 2>&1 && adb push "$here/kept.png" /sdcard/Pictures/kept.png >/dev/null 2>&1 && { pushed=1; break; }
  sleep 2
done
[ -n "$pushed" ] || fail "the picture could not be put on the emulator"
id=""
for i in $(seq 60); do
  # (Asked again each time: the scanner of a just-booted or a busy emulator may miss one.)
  adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/kept.png >/dev/null 2>&1 || true
  id=$(adb shell content query --uri content://media/external/images/media --projection _id:_display_name | grep 'kept.png' | sed -E 's/.*_id=([0-9]+).*/\1/' | head -1 | tr -d '\r') || true
  [ -n "$id" ] && break
  sleep 1
done
[ -n "$id" ] || fail "the picture was not taken into the media store"

adb logcat -b crash -c
adb shell pm clear "$p" >/dev/null
adb shell pm grant "$p" android.permission.POST_NOTIFICATIONS >/dev/null 2>&1 || true
adb shell am start -W -n "$p/.MainActivity" --es screen home --es scenario quiet >/dev/null
# (MOSS Code's sessions are in its side panel.)
tap "Open the side panel"
tap "$title"
waits "Session actions"
ended
waits "Session actions"
echo "kept after a kill: the session is open again"

# (The leave to read goes with the intent's data: the shell gives none with an extra alone.)
picture="content://media/external/images/media/$id"
adb shell am start -W -a android.intent.action.SEND -d "$picture" -t image/png --eu android.intent.extra.STREAM "$picture" \
  --grant-read-uri-permission -n "$p/com.waifucave.moss.phone.ui.DoorActivity" >/dev/null
# (The fake app keeps no "session chosen last", so it asks where the picture goes.)
if [ -z "$(sleep 3; place "Remove picture")" ]; then tap "$title"; fi
waits "Remove picture"
ended
waits "Remove picture"
waits "Session actions"
echo "kept after a kill: the attached picture is still there"
adb logcat -d -b crash | grep -q "com.waifucave" && fail "the app crashed on the way"
exit 0
