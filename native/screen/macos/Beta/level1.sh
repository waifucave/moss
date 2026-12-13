#!/bin/bash
# Beta level 1 for MOSS Screen: a real Mac, run from an ssh shell under ~/moss-dev/ (macOS 26, Apple silicon, bun installed).
#
#   native/screen/macos/Beta/level1.sh "<signing identity>" [work folder]
#
# It does NOT run on the machine that wrote it. What it proves is the one thing a runner cannot: that the helper, started the way the
# engine starts it (the spawn trampoline, on a Bun), is judged by macOS as MOSS Screen, its own responsible process, and holds the grants
# itself. Rows print as ordinary `name=true|false` lines. It never asks for a grant: `permissions` is read only, `ask` is never sent.
#
# Steps, in order:
#   1. build `moss-screen` and `screen-harness` (arm64, release);
#   2. lay out the check's own copy of the app (lay_out_check_app, below) and sign it with the identity given;
#   3. write the trampoline's file from the engine's own source (SPAWN_TRAMPOLINE_SOURCE);
#   4. run the harness's `app` mode in the person's logged-in GUI session, through that trampoline;
#   5. print the rows, and the exact app path the person must grant.
#
# WHY A LAUNCH AGENT IN `gui/<uid>`. An ssh shell is not in the person's GUI (Aqua) session: a window it opened would not be on the
# person's desktop, and what it starts is a descendant of sshd. A user launch agent loaded into the `gui/<uid>` domain by
# `launchctl bootstrap` runs in that Aqua session, can draw the harness's window and inject input there, and is a child of launchd, not
# of this shell. (`launchctl asuser` needs root; `open` is for apps and cannot hand the harness its arguments. Another helper on this Mac is
# started through Launch Services `open`: it is not touched, and this one uses its own identifier and its own copy.) The job prints
# the session it ran in (`launchctl managername`, expected Aqua) next to the ssh shell's own.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../../.." && pwd)"
PACKAGE="$REPO/native/screen/macos"
WORK="${2:-$HOME/moss-dev/moss-screen-beta}"
APP="$WORK/MOSS Screen Dev.app"
LABEL="com.waifucave.moss.screen.beta-check"
UID_NOW="$(id -u)"
MIN_MACOS="${MOSS_MIN_MACOS:-26.0}"
row() { printf '[screen] beta %s=%s\n' "$1" "$2"; }

# THE CHECK'S OWN COPY of the app's agreed shape, not a release path: the release lays the real app out in `scripts/build-daemon.ts`
# (lead L1's). It is one small function so this runner can switch to that when it lands.
lay_out_check_app() { # <app folder> <moss-screen binary> <identity>
  local app="$1" exe="$2" identity="$3" version
  version="$(tr -d '[:space:]' < "$REPO/VERSION")"
  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS"
  cp "$exe" "$app/Contents/MacOS/moss-screen"
  cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.waifucave.moss.screen.dev</string>
  <key>CFBundleName</key><string>MOSS Screen Dev</string>
  <key>CFBundleDisplayName</key><string>MOSS Screen Dev</string>
  <key>CFBundleExecutable</key><string>moss-screen</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>$MIN_MACOS</string>
</dict>
</plist>
PLIST
  # Hardened runtime and a timestamp, under the app's identifier, no entitlements; the whole bundle signed once. With no identity (`-`, a runner's
  # ad hoc signature) there is no timestamp.
  if [ "$identity" = "-" ]; then
    codesign --force --options runtime --identifier com.waifucave.moss.screen.dev --sign - "$app"
  else
    codesign --force --options runtime --timestamp --identifier com.waifucave.moss.screen.dev --sign "$identity" "$app"
  fi
}
# Sourced (the CI step that wraps the app the same way), only the function above is defined: nothing below runs.
if [ "${BASH_SOURCE[0]}" != "$0" ]; then return 0; fi

IDENTITY="${1:-}"
[ -n "$IDENTITY" ] || { echo "usage: $0 \"<signing identity>\" [work folder]" >&2; exit 2; }
# The work folder holds the launch agent's plist and the check's app: it is always under ~/moss-dev/ (no `..`, no relative path).
case "$WORK" in
  "$HOME/moss-dev/"*) ;;
  *) echo "the work folder must be under $HOME/moss-dev/" >&2; exit 2 ;;
esac
case "/$WORK/" in
  */../*) echo "the work folder must be under $HOME/moss-dev/ (no ..)" >&2; exit 2 ;;
esac

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || { echo "this runs on a Mac with Apple silicon" >&2; exit 2; }
command -v bun >/dev/null || { echo "bun isn't installed here" >&2; exit 2; }
BUN="$(command -v bun)"
# A logged-in GUI session for this user must exist (someone at the Mac, or auto-login): the job below runs in it.
if ! launchctl print "gui/$UID_NOW" >/dev/null 2>&1 || [ "$(stat -f %Su /dev/console)" != "$(id -un)" ]; then
  echo "no GUI session of this user is logged in at the console: log in at the Mac first" >&2
  exit 2
fi
mkdir -p "$WORK"

# ---- 1. build ------------------------------------------------------------------------------------------------------------------
swift build -c release --arch arm64 --package-path "$PACKAGE" --product moss-screen
swift build -c release --arch arm64 --package-path "$PACKAGE" --product screen-harness
BIN="$(swift build -c release --arch arm64 --package-path "$PACKAGE" --show-bin-path)"

lay_out_check_app "$APP" "$BIN/moss-screen" "$IDENTITY"
codesign --verify --strict "$APP"
HELPER="$APP/Contents/MacOS/moss-screen"

# ---- 3. the trampoline, from the engine's own source -----------------------------------------------------------------------------
TRAMPOLINE="$WORK/spawn.mjs"
(cd "$REPO" && bun -e 'import { SPAWN_TRAMPOLINE_SOURCE } from "./packages/core/src/registry/plugin-fence"; await Bun.write(process.argv[1], SPAWN_TRAMPOLINE_SOURCE);' "$TRAMPOLINE")
[ -s "$TRAMPOLINE" ] || { echo "the trampoline's source wasn't written" >&2; exit 1; }

# ---- 4. in the person's GUI session ---------------------------------------------------------------------------------------------
OUT="$WORK/rows.log"
ERR="$WORK/rows.err"
SCRIPT="$WORK/in-session.sh"
rm -f "$OUT" "$ERR"
{
  echo '#!/bin/bash'
  printf 'echo "[screen] beta session=$(launchctl managername)"\n'
  printf 'export SCREEN_RUNNER=beta\n'
  printf 'exec %q app %q %q %q\n' "$BIN/screen-harness" "$BUN" "$TRAMPOLINE" "$HELPER"
} > "$SCRIPT"
chmod 700 "$SCRIPT"
PLIST="$WORK/job.plist"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$SCRIPT</string></array>
  <key>StandardOutPath</key><string>$OUT</string>
  <key>StandardErrorPath</key><string>$ERR</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
</dict>
</plist>
PLIST
launchctl bootout "gui/$UID_NOW/$LABEL" 2>/dev/null || true
row ssh_shell_session "$(launchctl managername)"
launchctl bootstrap "gui/$UID_NOW" "$PLIST"
trap 'launchctl bootout "gui/$UID_NOW/$LABEL" 2>/dev/null || true' EXIT

# ---- 5. the rows ---------------------------------------------------------------------------------------------------------------
for _ in $(seq 1 180); do
  grep -q 'done=true' "$OUT" 2>/dev/null && break
  sleep 1
done
echo "---- the job ran in ----"
cat "$OUT" 2>/dev/null || echo "(no rows: see $ERR)"
echo "---- summary ----"
for name in session responsible screenRecording accessibility; do
  grep -m1 " $name=" "$OUT" 2>/dev/null || echo "[screen] beta $name=(not printed)"
done
if ! grep -q 'responsible=true' "$OUT" 2>/dev/null; then
  echo "[screen] beta stopped_at=responsible: the helper is not its own responsible process, so the rest was not run (see above)"
fi
echo "---- grant these, by hand, in System Settings > Privacy & Security (Screen & System Audio Recording, and Accessibility) ----"
echo "$APP"
echo "(this run asked for nothing; add the app above to both lists, then run this again for the rows that need them)"
