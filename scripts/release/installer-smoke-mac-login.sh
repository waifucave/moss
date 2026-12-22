#!/usr/bin/env bash
# The login start's macOS leg of the installer smoke, on a GitHub-hosted macOS runner. The smoke builds no Mac app (a real one is signed
# on the owner's Mac; an unsigned app's engine copy is refused under the home), so this proves the engine's own part with a compiled
# engine placed where an app's start puts it (`<home>/bin/daemon/moss-core`) and no app installed.
#
#   bash scripts/release/installer-smoke-mac-login.sh probe              prints `probe <name>: true|false` lines, and `ok=true|false` to
#                                                                        $GITHUB_OUTPUT when it is set
#   bash scripts/release/installer-smoke-mac-login.sh rows <moss-core>   the rows: the login item registered from the home's copy; with no
#                                                                        app the login start retires it (both plists gone, the job not
#                                                                        running again, exit 0, nothing answering); an app back: kept
#
# Refuses to run anywhere but a GitHub-hosted runner: it loads launchd jobs for the runner's user and writes under its home.
set -u
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "installer-smoke: refusing to run: this loads launchd jobs, and runs only on a GitHub-hosted runner (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted)"
  exit 2
fi
mode="${1:-}"
UIDN="$(id -u)"
LABEL=com.waifucave.moss.core
AGENTS="$HOME/Library/LaunchAgents"
tf() { if eval "$1"; then echo true; else echo false; fi; }

if [ "$mode" = probe ]; then
  gui="$(tf 'launchctl print "gui/$UIDN" >/dev/null 2>&1')"
  echo "probe launchctl print gui/<uid> works: $gui"
  # launchd's own rules the retire relies on, with a stand-in job: its plist deleted while it runs and a clean exit 0 leave it not
  # running and not started again (KeepAlive is crash-only, as the engine's item's is).
  probe_label=com.waifucave.moss.smoke-probe
  plist="$AGENTS/$probe_label.plist"
  mkdir -p "$AGENTS"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$probe_label</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>rm -f '$plist'; exit 0</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>1</integer>
</dict></plist>
PLIST
  domain="gui/$UIDN"; [ "$gui" = true ] || domain="user/$UIDN"
  boot="$(tf 'launchctl bootstrap "$domain" "$plist" 2>/dev/null')"
  sleep 6
  printed="$(launchctl print "$domain/$probe_label" 2>/dev/null)"
  gone="$(tf '[ ! -e "$plist" ]')"
  idle="$(tf 'printf "%s" "$printed" | grep -q "state = not running"')"
  once="$(tf 'printf "%s" "$printed" | grep -q "runs = 1"')"
  clean="$(tf 'printf "%s" "$printed" | grep -q "last exit code = 0"')"
  launchctl bootout "$domain/$probe_label" >/dev/null 2>&1; rm -f "$plist"
  echo "probe a stand-in job bootstraps: $boot"
  echo "probe its plist deleted by itself: $gone"
  echo "probe after its exit 0 it is not running: $idle"
  echo "probe it ran once (not started again): $once"
  echo "probe its last exit code is 0: $clean"
  tap="$(tf 'command -v brew >/dev/null && brew tap-new --no-git local/mosssmoke >/dev/null 2>&1')"
  echo "probe a local Homebrew tap can be made: $tap"
  [ "$tap" = true ] && brew untap local/mosssmoke >/dev/null 2>&1
  all=false; [ "$boot" = true ] && [ "$gone" = true ] && [ "$idle" = true ] && [ "$once" = true ] && all=true
  echo "probe the rows can run: $all"
  [ -n "${GITHUB_OUTPUT:-}" ] && echo "ok=$all" >> "$GITHUB_OUTPUT"
  exit 0
fi

[ "$mode" = rows ] && [ -f "${2:-}" ] || { echo "usage: installer-smoke-mac-login.sh probe | rows <moss-core>"; exit 2; }
fails=0
ok() { echo "installer-smoke: mac login: ok: $1"; }
bad() { echo "installer-smoke: mac login: FAILED: $1"; fails=$((fails+1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
home="$HOME/.moss"
bin="$home/bin/daemon/moss-core"
item="$AGENTS/$LABEL.plist"
parked="$home/login/$LABEL.plist"
domain="gui/$UIDN"; launchctl print "$domain" >/dev/null 2>&1 || domain="user/$UIDN"
check "no MOSS app is on this runner" '[ ! -e "/Applications/MOSS Code.app" ] && [ ! -e "/Applications/MOSS.app" ] && [ ! -e "$HOME/.moss" ]'
mkdir -p "$(dirname "$bin")"
cp "$2" "$bin"; chmod 755 "$bin"
answers() { python3 -c 'import socket,sys
s=socket.socket(socket.AF_UNIX)
s.settimeout(3)
try:
    s.connect(sys.argv[1]); print("true")
except Exception:
    print("false")' "$home/run/core.sock" 2>/dev/null; }
retire_lines() { cat "$home/logs/supervise.err.log" 2>/dev/null | grep -c 'no MOSS app is installed any more'; }

# The login item, registered from the home's copy as an app's start does; launchd starts it at once (RunAtLoad), as at a login.
env -u MOSS_HOME -u MOSS_PROFILE "$bin" autostart enable; rc=$?
check "autostart enable from the home's copy registers the login item" '[ "$rc" = 0 ] && [ -f "$item" ]'
gone=1; for _ in $(seq 1 90); do [ ! -e "$item" ] && { gone=0; break; }; sleep 1; done
sleep 3
printed="$(launchctl print "$domain/$LABEL" 2>/dev/null)"
echo "installer-smoke: mac login: the login start said:"; tail -5 "$home/logs/supervise.err.log" 2>/dev/null | sed 's/^/    /'
check "with no app, the login start retires the login item within 90 s" '[ "$gone" = 0 ]'
check "the parked copy is gone too" '[ ! -e "$parked" ]'
check "it said so, once" '[ "$(retire_lines)" = 1 ]'
check "the job is not running and was not started again" 'printf "%s" "$printed" | grep -q "state = not running" && printf "%s" "$printed" | grep -q "runs = 1"'
check "it exited 0" 'printf "%s" "$printed" | grep -q "last exit code = 0"'
check "nothing answers on the engine's socket" '[ "$(answers)" = false ]'
check "the home and its engine copy are left" '[ -x "$bin" ]'

# An app back (a stand-in at its install place): registered again, started, and kept.
mkdir -p "$HOME/Applications/MOSS Code.app/Contents"
printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>\n' > "$HOME/Applications/MOSS Code.app/Contents/Info.plist"
env -u MOSS_HOME -u MOSS_PROFILE "$bin" autostart enable; rc=$?
check "after a retire, autostart enable registers the login item again" '[ "$rc" = 0 ] && [ -f "$item" ]'
launchctl kickstart "$domain/$LABEL" >/dev/null 2>&1
sleep 45
check "with an app installed, the login start keeps the item (no second retire)" '[ -f "$item" ] && [ "$(retire_lines)" = 1 ]'
launchctl bootout "$domain/$LABEL" >/dev/null 2>&1
rm -f "$item"; rm -rf "$HOME/Applications/MOSS Code.app"

[ "$fails" = 0 ] && { echo "installer-smoke: mac login: all checks passed"; exit 0; }
echo "installer-smoke: mac login: $fails check(s) failed"
exit 1
