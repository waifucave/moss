#!/usr/bin/env bash
# The login start's leg of the installer smoke (installer-smoke-linux.sh deb-login), on a GitHub-hosted Ubuntu runner where systemd is
# PID 1: a fresh user with lingering (its own systemd user manager), both debs, each app started headless on that user's DEFAULT home as
# a person starts it, so the app places the engine under the home and registers the login item itself. A login is simulated by
# restarting the user's manager (`systemctl restart user@<uid>.service`), which starts the login item as a login does.
#   1. MOSS Code removed: at the next login the engine starts, and the host's unit names MOSS's host.
#   2. MOSS removed too: at the next login the engine's login start retires its own unit and exits 0; nothing answers on the socket;
#      the unit files and the XDG entry are gone; the home and its engine copy are left; a later login starts nothing.
#   3. MOSS Code installed again and started: the engine runs again.
#
#   bash scripts/release/installer-smoke-login.sh <folder with the debs> <version>
#
# Refuses to run anywhere but a GitHub-hosted runner: it installs and removes packages and adds a user.
set -u
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "installer-smoke: refusing to run: this installs and removes packages, and runs only on a GitHub-hosted runner (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted)"
  exit 2
fi
dist="${1:-}"; version="${2:-}"
[ -d "$dist" ] && [ -n "$version" ] || { echo "usage: installer-smoke-login.sh <folder> <version>"; exit 2; }
dist="$(cd "$dist" && pwd)"
code="$dist/moss-code_${version}_amd64.deb"; moss="$dist/moss_${version}_amd64.deb"
[ -f "$code" ] && [ -f "$moss" ] || { echo "installer-smoke: the packages are not in $dist"; ls "$dist"; exit 1; }

fails=0
ok() { echo "installer-smoke: login: ok: $1"; }
bad() { echo "installer-smoke: login: FAILED: $1"; fails=$((fails+1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

# ---- the user: its own manager, kept by lingering, its default home
# The user's session bus (a person's desktop has one; the runner's image may not carry the package).
sudo apt-get update -qq >/dev/null 2>&1
sudo apt-get install -y -qq --no-install-recommends dbus-user-session >/dev/null 2>&1
U=mosslogin
sudo useradd -m -s /bin/bash "$U"
UIDN="$(id -u "$U")"; UH="$(getent passwd "$U" | cut -d: -f6)"
sudo loginctl enable-linger "$U"
sudo systemctl start "user@$UIDN.service" >/dev/null 2>&1
for _ in $(seq 1 120); do sudo test -S "/run/user/$UIDN/systemd/private" && sudo test -S "/run/user/$UIDN/bus" && break; sleep 0.5; done
echo "installer-smoke: login: the user's runtime folder holds: $(sudo ls "/run/user/$UIDN" 2>/dev/null | tr '\n' ' ')"
check "the user's systemd manager runs (lingering), with its session bus" 'sudo test -S "/run/user/$UIDN/systemd/private" && sudo test -S "/run/user/$UIDN/bus"'
asu() { sudo -u "$U" env HOME="$UH" XDG_RUNTIME_DIR="/run/user/$UIDN" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$UIDN/bus" "$@"; }
unitdir="$UH/.config/systemd/user"
sock="$UH/.moss/run/core.sock"
# Whether anything accepts a connection on the engine's socket (true/false), as the user.
answers() { asu python3 -c 'import socket,sys
s=socket.socket(socket.AF_UNIX)
s.settimeout(3)
try:
    s.connect(sys.argv[1]); print("true")
except Exception:
    print("false")' "$sock" 2>/dev/null; }
wait_answers() { for _ in $(seq 1 "$1"); do [ "$(answers)" = true ] && return 0; sleep 1; done; return 1; }
active() { asu systemctl --user is-active moss-core.service 2>/dev/null; }
retire_lines() { sudo journalctl --no-pager -o cat _UID="$UIDN" 2>/dev/null | grep -c 'no MOSS app is installed any more'; }
login() { # a simulated login: the user's manager started again, which starts what is enabled at login
  sudo systemctl restart "user@$UIDN.service"
  for _ in $(seq 1 120); do sudo test -S "/run/user/$UIDN/bus" && asu systemctl --user show-environment >/dev/null 2>&1 && break; sleep 0.5; done
}
# What the user's manager says about the engine's unit, and the user's last journal lines: printed when a row about the engine fails.
diag() {
  echo "installer-smoke: login: systemctl --user status moss-core.service:"; asu systemctl --user status moss-core.service --no-pager 2>&1 | head -15 | sed 's/^/    /'
  echo "installer-smoke: login: the user's journal, last lines:"; sudo journalctl --no-pager -o cat _UID="$UIDN" 2>/dev/null | tail -25 | sed 's/^/    /'
}

# ---- both debs, a virtual display the user's manager knows
[ "$(stat -c '%a' /opt)" = 777 ] && sudo chmod 755 /opt
for try in 1 2 3; do sudo apt-get install -y -qq --download-only "$code" "$moss" >/tmp/login-fetch.log 2>&1 && break; sleep 5; done
sudo apt-get install -y -qq "$code" "$moss" >/tmp/login-install.log 2>&1; rc=$?
check "both debs install" '[ "$rc" = 0 ]'
sudo apt-get install -y -qq --no-install-recommends xvfb xauth procps >/dev/null 2>&1
sudo mkdir -p /tmp/.X11-unix; sudo chmod 1777 /tmp/.X11-unix
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp -ac >/tmp/login-xvfb.out 2>&1 &
xvfb=$!
for _ in $(seq 1 50); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.2; done
asu systemctl --user set-environment DISPLAY=:99

# Starts an app headless as the user, waits for the engine to answer, then quits it (its own --quit; the pid ended only if that fails).
run_app() { # exe
  local exe="$1" pidf; pidf="$(mktemp)"; chmod 666 "$pidf"
  asu env DISPLAY=:99 sh -c 'echo $$ > "$1"; shift; exec "$@"' sh "$pidf" "$exe" --moss-headless >"/tmp/login-$(basename "$exe").out" 2>&1 &
  wait_answers 120; local up=$?
  sleep 5
  asu env DISPLAY=:99 timeout 30 "$exe" --moss-headless --quit >/dev/null 2>&1
  local p; p="$(cat "$pidf" 2>/dev/null)"
  for _ in $(seq 1 20); do [ -n "$p" ] && kill -0 "$p" 2>/dev/null || break; sleep 1; done
  [ -n "$p" ] && kill -0 "$p" 2>/dev/null && sudo kill "$p" 2>/dev/null
  rm -f "$pidf"
  return $up
}

run_app /opt/moss-code/moss-code; up=$?
[ "$up" = 0 ] || { echo "installer-smoke: login: MOSS Code's output:"; tail -30 /tmp/login-moss-code.out; diag; }
check "MOSS Code started on the default home: the engine answers through its login item" '[ "$up" = 0 ]'
run_app /opt/moss/moss-app; up=$?
check "MOSS started: the engine answers" '[ "$up" = 0 ]'
check "the login item is enabled (moss-core.service)" '[ "$(asu systemctl --user is-enabled moss-core.service 2>/dev/null)" = enabled ]'
check "the login item runs the home's engine copy" 'sudo grep -q "ExecStart=\"$UH/.moss/bin/daemon/moss-core\" supervise" "$unitdir/moss-core.service"'
check "both apps are recorded under the home" 'sudo test -f "$UH/.moss/apps/code.json" && sudo test -f "$UH/.moss/apps/moss.json"'
echo "installer-smoke: login: the host's unit runs: $(sudo sed -n 's/^ExecStart=//p' "$unitdir/moss-host.service" 2>/dev/null)"

# ---- 1. MOSS Code removed; the next login
sudo apt-get remove -y -qq moss-code >/dev/null 2>&1
check "moss-code is removed" '[ ! -e /opt/moss-code/moss-code ]'
login
wait_answers 90; up=$?
[ "$up" = 0 ] || diag
check "the next login starts the engine (MOSS is still installed)" '[ "$up" = 0 ]'
check "the host's unit now names MOSS's host" 'sudo grep -q "^ExecStart=\"/opt/moss/resources/host/moss-host\" --moss-program=host" "$unitdir/moss-host.service"'
echo "installer-smoke: login: the host's unit runs: $(sudo sed -n 's/^ExecStart=//p' "$unitdir/moss-host.service" 2>/dev/null)"
check "no retire at that login" '[ "$(retire_lines)" = 0 ]'

# ---- 2. MOSS removed too; the next login retires the login item
sudo apt-get remove -y -qq moss >/dev/null 2>&1
check "moss is removed" '[ ! -e /opt/moss/moss-app ]'
login
gone=1; for _ in $(seq 1 90); do [ "$(active)" != active ] && [ "$(active)" != activating ] && { gone=0; break; }; sleep 1; done
check "the login item's unit ended by itself within 90 s of the login (it was $(active))" '[ "$gone" = 0 ]'
echo "installer-smoke: login: the login start said:"; sudo journalctl --no-pager -o cat _UID="$UIDN" 2>/dev/null | grep -E 'login start:|moss-core.service' | tail -8 | sed 's/^/    /'
check "the login start said it retired the login item, once" '[ "$(retire_lines)" = 1 ]'
check "the unit ended cleanly (exit 0, not a failure)" '! sudo journalctl --no-pager -o cat _UID="$UIDN" 2>/dev/null | grep -q "moss-core.service: Failed with result" && ! sudo journalctl --no-pager -o cat _SYSTEMD_UNIT="user@$UIDN.service" 2>/dev/null | grep -q "moss-core.service: Failed with result"'
check "nothing answers on the engine's socket" '[ "$(answers)" = false ]'
for f in moss-core.service moss-app.service moss-host.service; do check "$f is gone from the user's units" '! sudo test -e "$unitdir/$f"'; done
check "nothing of it is wanted at login any more" '! sudo test -e "$unitdir/default.target.wants/moss-core.service"'
check "the XDG autostart entry is gone" '! sudo test -e "$UH/.config/autostart/com.waifucave.moss.code.desktop"'
check "the home and its engine copy are left as they were" 'sudo test -d "$UH/.moss" && sudo test -x "$UH/.moss/bin/daemon/moss-core"'
login
sleep 20
check "a later login starts nothing (unit $(active)), and nothing answers" '[ "$(active)" != active ] && [ "$(answers)" = false ] && [ "$(retire_lines)" = 1 ]'

# ---- 3. MOSS Code installed again: its start registers the login item again
sudo apt-get install -y -qq "$code" >/tmp/login-reinstall.log 2>&1
run_app /opt/moss-code/moss-code; up=$?
[ "$up" = 0 ] || diag
check "MOSS Code installed again starts the engine again" '[ "$up" = 0 ]'
check "the login item is enabled again" '[ "$(asu systemctl --user is-enabled moss-core.service 2>/dev/null)" = enabled ]'

kill "$xvfb" 2>/dev/null
[ "$fails" = 0 ] && { echo "installer-smoke: login: all checks passed"; exit 0; }
echo "installer-smoke: login: $fails check(s) failed"
exit 1
