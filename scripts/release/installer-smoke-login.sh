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
# A row the later rows stand on: when it fails, why is printed and the leg stops (no row after it could prove anything).
need() { if eval "$2"; then ok "$1"; else bad "$1"; diag_full; echo "installer-smoke: login: stopped at a failed set-up row; $fails check(s) failed"; exit 1; fi; }

# ---- the user: its own manager, kept by lingering, its default home
# The user's session bus and keyring (a person's desktop has both; the runner's image may not carry the packages).
repo="$(cd "$(dirname "$0")/../.." && pwd)"
bash "$repo/scripts/ci/apt-retry.sh" update -qq >/dev/null 2>&1
bash "$repo/scripts/ci/apt-retry.sh" install -y -qq --no-install-recommends dbus-user-session gnome-keyring >/dev/null 2>&1 || echo "installer-smoke: login: could not install dbus-user-session and gnome-keyring"
# GitHub's /etc/environment names the RUNNER's own XDG_CONFIG_HOME and XDG_RUNTIME_DIR, and pam_env hands them to every session it
# opens (sudo's, and user@<uid>.service's): the smoke user's app and manager would then look for their units in the runner's folders,
# which no person's computer does. Those two lines are dropped on this disposable runner before the user's session first starts.
sudo sed -i -E '/^[[:space:]]*(export[[:space:]]+)?XDG_(CONFIG_HOME|RUNTIME_DIR)=/d' /etc/environment
U=mosslogin
sudo useradd -m -s /bin/bash "$U"
UIDN="$(id -u "$U")"; UH="$(getent passwd "$U" | cut -d: -f6)"
sudo loginctl enable-linger "$U"
sudo systemctl start "user@$UIDN.service" >/dev/null 2>&1
for _ in $(seq 1 120); do sudo test -S "/run/user/$UIDN/systemd/private" && sudo test -S "/run/user/$UIDN/bus" && break; sleep 0.5; done
echo "installer-smoke: login: the user's runtime folder holds: $(sudo ls "/run/user/$UIDN" 2>/dev/null | tr '\n' ' ')"
need "the user's systemd manager runs (lingering), with its session bus" 'sudo test -S "/run/user/$UIDN/systemd/private" && sudo test -S "/run/user/$UIDN/bus"'
asu() { sudo -u "$U" env -u XDG_CONFIG_HOME HOME="$UH" XDG_RUNTIME_DIR="/run/user/$UIDN" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$UIDN/bus" "$@"; }
echo "installer-smoke: login: /etc/environment's XDG_ lines (names): $(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?(XDG_[A-Z_]+)=.*/\2/p' /etc/environment | tr '\n' ' ')"
mgr_env="$(asu systemctl --user show-environment 2>/dev/null)"
need "the user's manager has no XDG_CONFIG_HOME of another user's, and its own runtime folder" '! printf "%s\n" "$mgr_env" | grep -q "^XDG_CONFIG_HOME=" && ! printf "%s\n" "$mgr_env" | grep "^XDG_RUNTIME_DIR=" | grep -qv "=/run/user/$UIDN\$"'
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
# The user's login keyring, as a desktop login leaves it: unlocked with the login's password. The password is a throwaway made here (never
# printed, a file only the user can read, gone with the runner); the keyring is started on the user's own session bus, made with it the
# first time and unlocked with it after each simulated login (a login restarts the manager, and its bus, without a PAM step to unlock it).
# Without it nothing in the session answers the keyring's own prompt, and the engine's first look at the Secret Service waits on it.
kpw="$(mktemp)"; chmod 600 "$kpw"; od -An -N16 -tx1 /dev/urandom | tr -d ' \n' > "$kpw"; sudo chown "$U" "$kpw"
# Every keyring_unlock reads it, so it goes when the script ends, not after the first use.
trap 'sudo rm -f -- "$kpw"' EXIT
keyring_locked() { asu busctl --user get-property org.freedesktop.secrets /org/freedesktop/secrets/collection/login org.freedesktop.Secret.Collection Locked 2>/dev/null | head -1; }
keyring_unlock() {
  asu sh -c 'gnome-keyring-daemon --replace --daemonize --unlock --components=secrets < "$1" >/dev/null 2>&1' sh "$kpw"
  for _ in $(seq 1 40); do [ "$(keyring_locked)" = "b false" ] && break; sleep 0.5; done
  need "the Secret Service answers on the user's bus, its login keyring unlocked" 'asu busctl --user list 2>/dev/null | grep -q "org\.freedesktop\.secrets" && [ "$(keyring_locked)" = "b false" ]'
}
login() { # a simulated login: the user's manager started again, which starts what is enabled at login (default.target's wants)
  sudo timeout 120 systemctl restart "user@$UIDN.service"; local rc=$?
  need "the simulated login restarted the user's manager (exit $rc)" '[ "$rc" = 0 ]'
  for _ in $(seq 1 120); do sudo test -S "/run/user/$UIDN/bus" && asu systemctl --user show-environment >/dev/null 2>&1 && break; sleep 0.5; done
  keyring_unlock
}
# Everything that says why the app's start registered no login item, as the user sees it (names and paths; no secret's value).
diag_full() {
  diag
  echo "installer-smoke: login: the session as the user's processes get it:"
  asu sh -c 'for v in XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS DISPLAY HOME; do eval "x=\${$v-}"; if [ -n "$x" ]; then echo "    $v=$x"; else echo "    $v unset"; fi; done'
  echo "installer-smoke: login: the user's manager's environment (names, and the three the start needs):"
  asu systemctl --user show-environment 2>&1 | awk -F= '$1=="XDG_RUNTIME_DIR" || $1=="DISPLAY" || $1=="WAYLAND_DISPLAY" { print; next } { print $1 }' | sort -u | tr '\n' ' ' | sed 's/^/    /'; echo
  echo "installer-smoke: login: systemctl --user as the user: $(asu systemctl --user is-system-running 2>&1 | head -1)"
  echo "installer-smoke: login: the Secret Service on the user's bus: $(asu busctl --user list 2>/dev/null | grep -c 'org\.freedesktop\.secrets'); its login keyring's Locked: $(keyring_locked)"
  echo "installer-smoke: login: the user's units folder: $(sudo ls "$unitdir" 2>&1 | tr '\n' ' ')"
  echo "installer-smoke: login: the home's logs: $(sudo ls "$UH/.moss/logs" 2>&1 | tr '\n' ' ')"
  for f in app.log moss-app.log; do
    sudo test -f "$UH/.moss/logs/$f" && { echo "installer-smoke: login: $f, its prepare, autostart and login lines:"; sudo grep -E 'prepare|autostart|login item|engine|release:|pair:' "$UH/.moss/logs/$f" | tail -25 | cut -c1-300 | sed 's/^/    /'; }
  done
  sudo test -f "$UH/.moss/logs/daemon.log" && { echo "installer-smoke: login: daemon.log, last lines:"; sudo tail -15 "$UH/.moss/logs/daemon.log" | cut -c1-300 | sed 's/^/    /'; }
  if sudo test -x "$UH/.moss/bin/daemon/moss-core"; then
    echo "installer-smoke: login: diagnosis: \`autostart status --json\` from the home's copy, as the user: $(asu "$UH/.moss/bin/daemon/moss-core" autostart status --json 2>&1 | tail -2 | cut -c1-300)"
    echo "installer-smoke: login: diagnosis: \`autostart enable\` run by hand from the home's copy, as the user, said:"
    asu "$UH/.moss/bin/daemon/moss-core" autostart enable 2>&1 | head -12 | cut -c1-300 | sed 's/^/    /'
    echo "installer-smoke: login: diagnosis: after it, moss-core.service is $(asu systemctl --user is-enabled moss-core.service 2>&1)"
  else
    echo "installer-smoke: login: diagnosis: no engine copy under the home ($UH/.moss/bin/daemon/moss-core)"
  fi
}
# What the user's manager says about the engine's unit, and the user's last journal lines.
diag() {
  echo "installer-smoke: login: systemctl --user status moss-core.service:"; asu systemctl --user status moss-core.service --no-pager 2>&1 | head -15 | sed 's/^/    /'
  echo "installer-smoke: login: the user's journal, last lines:"; sudo journalctl --no-pager -o cat _UID="$UIDN" 2>/dev/null | tail -25 | sed 's/^/    /'
}

# ---- both debs, a virtual display the user's manager knows
[ "$(stat -c '%a' /opt)" = 777 ] && sudo chmod 755 /opt
for try in 1 2 3; do sudo apt-get install -y -qq --download-only "$code" "$moss" >/tmp/login-fetch.log 2>&1 && break; sleep 5; done
sudo apt-get install -y -qq "$code" "$moss" >/tmp/login-install.log 2>&1; rc=$?
need "both debs install" '[ "$rc" = 0 ]'
sudo apt-get install -y -qq --no-install-recommends xvfb xauth procps >/dev/null 2>&1
sudo mkdir -p /tmp/.X11-unix; sudo chmod 1777 /tmp/.X11-unix
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp -ac >/tmp/login-xvfb.out 2>&1 &
xvfb=$!
for _ in $(seq 1 50); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.2; done
asu systemctl --user set-environment DISPLAY=:99
# The image's GnuPG and GCR agent sockets fail to start and time out the manager's stop at a simulated login: masked for this user only.
asu systemctl --user mask gpg-agent-ssh.socket gcr-ssh-agent.socket gpg-agent.socket gpg-agent-extra.socket gpg-agent-browser.socket dirmngr.socket keyboxd.socket >/dev/null 2>&1
need "systemctl --user answers as the user" 'asu systemctl --user show-environment >/dev/null 2>&1'
keyring_unlock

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
[ "$up" = 0 ] || { echo "installer-smoke: login: MOSS Code's output:"; tail -30 /tmp/login-moss-code.out; }
need "MOSS Code started on the default home: the engine answers through its login item" '[ "$up" = 0 ]'
run_app /opt/moss/moss-app; up=$?
need "MOSS started: the engine answers" '[ "$up" = 0 ]'
need "the login item is enabled (moss-core.service)" '[ "$(asu systemctl --user is-enabled moss-core.service 2>/dev/null)" = enabled ]'
need "the login item runs the home's engine copy" 'sudo grep -q "ExecStart=\"$UH/.moss/bin/daemon/moss-core\" supervise" "$unitdir/moss-core.service"'
need "both apps are recorded under the home" 'sudo test -f "$UH/.moss/apps/code.json" && sudo test -f "$UH/.moss/apps/moss.json"'
echo "installer-smoke: login: the host's unit runs: $(sudo sed -n 's/^ExecStart=//p' "$unitdir/moss-host.service" 2>/dev/null)"

# ---- 1. MOSS Code removed; the next login
sudo apt-get remove -y -qq moss-code >/dev/null 2>&1
check "moss-code is removed" '[ ! -e /opt/moss-code/moss-code ]'
login
wait_answers 90; up=$?
need "the next login starts the engine (MOSS is still installed)" '[ "$up" = 0 ]'
check "the host's unit now names MOSS's host" 'sudo grep -q "^ExecStart=\"/opt/moss/resources/host/moss-host\" --moss-program=host" "$unitdir/moss-host.service"'
echo "installer-smoke: login: the host's unit runs: $(sudo sed -n 's/^ExecStart=//p' "$unitdir/moss-host.service" 2>/dev/null)"
check "no retire at that login" '[ "$(retire_lines)" = 0 ]'

# ---- 2. MOSS removed too; the next login retires the login item
need "before it, the login item is enabled and its unit file is there" '[ "$(asu systemctl --user is-enabled moss-core.service 2>/dev/null)" = enabled ] && sudo test -f "$unitdir/moss-core.service"'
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
