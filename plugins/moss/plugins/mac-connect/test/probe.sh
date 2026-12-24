#!/bin/bash
# MOSS Connect on a hosted Mac where nobody allowed it anything, one `[connect] row=value` line each: that it runs with no window, says in words what
# isn't allowed instead of waiting, and by which name macOS asks once it is told to ask. Nothing here answers macOS's question, and there is no
# calendar, mail or message of anybody's on that Mac. Run on a runner only: it makes macOS ask.
set -u
cd "$(dirname "$0")/.."
T=$(mktemp -d)
say() { echo "[connect] $1"; }
say "macos=$(sw_vers -productVersion)"
bun scripts/build-helper.ts || exit 1
A="$PWD/helper/MOSS Connect.app"
bun -e 'const { entitlementsPlist } = await import("../../../../scripts/release/plugin-signing.ts"); const b = await Bun.file("moss.build.json").json(); process.stdout.write(entitlementsPlist(b.helper["darwin-arm64"].entitlements));' > "$T/keys.plist"
codesign --force --sign - --identifier com.waifucave.moss.connect --options runtime --entitlements "$T/keys.plist" "$A" 2>/dev/null
say "signature=$(codesign -dv "$A" 2>&1 | grep -E '^Identifier|flags' | tr '\n' ' ')"
say "entitlements=$(codesign -d --entitlements - --xml "$A" 2>/dev/null | plutil -convert json -o - - )"
mkdir -p "$T/data"
/usr/bin/open -g -n -a "$A" --args --socket "$T/h.sock" --data "$T/data"
for _ in $(seq 1 100); do [ -s "$T/helper.pid" ] && [ -S "$T/h.sock" ] && break; sleep 0.2; done
P=$(cat "$T/helper.pid")
say "runs=$(ps -o comm= -p "$P" | sed 's#.*/##')"
say "in_the_dock=$(lsappinfo info -only ApplicationType "$P" 2>/dev/null)"
cat > "$T/ask.ts" <<S
import { ask } from "$PWD/src/serve";
const [, , socket, q, ms] = process.argv;
const at = performance.now(), a = await ask(socket!, JSON.parse(q!), Number(ms ?? 60000));
console.log(JSON.stringify(a), Math.round(performance.now() - at) + "ms");
S
q() { bun "$T/ask.ts" "$T/h.sock" "$1" "${2:-60000}"; }
for s in calendar reminders contacts history; do say "status_$s=$(q "{\"op\":\"status\",\"service\":\"$s\"}")"; done
for c in calendar.events reminders.find contacts.find history.chats; do say "call_$c=$(q "{\"op\":\"call\",\"call\":\"$c\",\"args\":{\"words\":\"nobody\"}}")"; done
for s in mail notes messages; do say "status_$s=$(q "{\"op\":\"status\",\"service\":\"$s\"}")"; done
say "call_mail.find=$(q '{"op":"call","call":"mail.find","args":{}}')"
say "call_unknown=$(q '{"op":"call","call":"shell.run","args":{}}')"
say "asked_macos_before_the_press=$(log show --last 5m --style compact --predicate 'process == "tccd" AND eventMessage CONTAINS "Prompting"' 2>/dev/null | grep -c moss.connect)"
# Now it is told to ask, as the press on Connect does. The question stays: nobody answers it here.
q '{"op":"ask","service":"calendar"}' 15000 > "$T/asked.txt" &
sleep 12
say "asked_macos_after_the_press=$(log show --last 1m --style compact --predicate 'process == "tccd" AND eventMessage CONTAINS "moss.connect"' 2>/dev/null | grep -iE 'prompt|calendar' | head -3 | cut -c1-400 | tr '\n' '|')"
screencapture -x -t png "$T/asks.png" 2>/dev/null && sips -Z 1400 "$T/asks.png" --out "$T/small.png" >/dev/null 2>&1 && {
  echo "@@BEGIN probe connect-macos-asks.png $(stat -f %z "$T/small.png") $(shasum -a 256 "$T/small.png" | cut -d' ' -f1)"; base64 < "$T/small.png" | fold -w 4000 | sed 's/^/@@D /'; echo "@@END"; }
wait
say "the_press_unanswered=$(cat "$T/asked.txt")"
# The words of every script of its own, read against the apps' own dictionaries: compiled, never run.
bun -e '
const { readFileSync, writeFileSync } = await import("node:fs");
for (const f of ["Mail", "Notes", "Messages"]) { const s = readFileSync(`mac/${f}.swift`, "utf8"); writeFileSync(`'"$T"'/${f}.applescript`, /Script\("""\n([\s\S]*?)\n"""\)/.exec(s)[1]); }'
for f in Mail Notes Messages; do say "script_$f=$(osacompile -o "$T/$f.scpt" "$T/$f.applescript" 2>&1 && echo reads)"; done
kill -TERM "$P"; for _ in $(seq 1 25); do kill -0 "$P" 2>/dev/null || break; sleep 0.2; done
say "ended=$(kill -0 "$P" 2>/dev/null && echo no || echo yes)"
say done
