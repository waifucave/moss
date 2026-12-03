#!/bin/bash
# Local ports under the AppArmor label the INSTALLED app's engine has, on a stock Ubuntu with the deb installed (the restriction on).
#
# The app never starts the engine as its child: it asks the OS (`moss-core autostart start`: `systemctl --user start` of the login item, which runs `moss-core
# supervise`; packages/app-release/src/engine-launch.ts). So the engine's label is the one a `systemd --user` unit's process gets, not the app's profile's (the
# deb's three profiles, all `flags=(unconfined)` with `userns,`, attach to the app, its host and `moss-mount`, none to `moss-core`). This shows it:
#   1. a process systemd --user starts: its label (`systemd-run --user`), and the installed engine started the app's way, its label if it comes up (best effort: said
#      plainly when it does not);
#   2. the local-ports AppArmor row (holder, stage, bubblewrap, a listener and a client in one session, the labels of each piece) run AS that unit's process.
# Run on a GitHub-hosted runner only (sudo, loginctl). No window is drawn: nothing here starts the app.
#
#   bash scripts/release/local-ports-label.sh <repo-root>
set -u
repo="${1:?usage: local-ports-label.sh <repo-root>}"
core="${CORE:-/opt/moss/resources/daemon/moss-core}"
[ -x "$core" ] || core=/opt/moss-code/resources/daemon/moss-core
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "refusing to run off a GitHub-hosted runner (sudo, loginctl)"; exit 2; }
[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)" = 1 ] || { echo "::error::the restriction is not on"; exit 1; }
echo "kernel.apparmor_restrict_unprivileged_userns = $(sysctl -n kernel.apparmor_restrict_unprivileged_userns); the installed engine: $core"
sudo aa-status 2>/dev/null | grep -E 'moss|bwrap' || true

uid="$(id -u)"
sudo loginctl enable-linger "$(id -un)" 2>&1 || true
export XDG_RUNTIME_DIR="/run/user/$uid"
for _ in $(seq 1 40); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 1; done
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
echo "systemd --user: $(systemctl --user is-system-running 2>&1 | head -1)"

label() { sudo cat "/proc/$1/attr/current" 2>&1 | tr -d '\000'; }

unit_label="$(systemd-run --user --quiet --wait --pipe --collect /bin/cat /proc/self/attr/current 2>&1 | tail -1)"
echo "[label] a process a systemd --user unit starts: ${unit_label:-unreadable}"
echo "[label] this shell (a terminal's, the runner's): $(cat /proc/self/attr/current)"

# The installed engine, started the way the app starts it: the dist profile's login unit serves the DEFAULT home (autostart refuses another), which on this disposable
# runner is the runner's own (nothing of a person's). Two attempts: the runner as it is, then with the piece a desktop session has and the runner lacks (a Secret Service:
# an unlocked gnome-keyring on the user's session bus), if the first did not answer. Nothing in the engine is weakened to make it answer.
unit=moss-core.service
home_dir="${MOSS_HOME:-$HOME/.moss}"
answers() { "$core" autostart status --json 2>/dev/null | grep -q '"running":true'; }
wait_answer() { local t0=$SECONDS; while [ $((SECONDS - t0)) -lt "$1" ]; do answers && { echo "[engine] it answered after $((SECONDS - t0)) s"; return 0; }; sleep 1; done; echo "[engine] it did not answer within $1 s"; return 1; }
diagnose() {
  echo "[engine:$1] systemctl --user status:"; systemctl --user status "$unit" --no-pager -l 2>&1 | head -25 | sed 's/^/    /'
  echo "[engine:$1] journalctl --user -u $unit -n 60:"; journalctl --user -u "$unit" -n 60 --no-pager 2>&1 | cut -c1-300 | sed 's/^/    /'
  echo "[engine:$1] its own log (tail of $home_dir/logs/*):"; ls -la "$home_dir/logs" 2>&1 | head -8 | sed 's/^/    /'
  for f in "$home_dir"/logs/*.log; do [ -f "$f" ] && { echo "    -- $f"; tail -n 40 "$f" | cut -c1-300 | sed 's/^/    /'; }; done
  echo "[engine:$1] the pieces: secret service on the user bus: $(busctl --user list 2>/dev/null | grep -c 'org.freedesktop.secrets') | DISPLAY/WAYLAND in the user manager: $(systemctl --user show-environment | grep -cE '^(DISPLAY|WAYLAND_DISPLAY)=') | DBUS address in the user manager: $(systemctl --user show-environment | grep -c '^DBUS_SESSION_BUS_ADDRESS=') | $(systemctl --version | head -1) (the engine seals its key with \`systemd-creds --user\` only from systemd 256) | keyring daemons running: $(pgrep -u "$uid" -c gnome-keyring-d) | keyrings on disk: $(ls "$HOME/.local/share/keyrings" 2>/dev/null | tr '\n' ' ')"
}
labels_of_engine() {
  local pid c; pid="$(pgrep -u "$uid" -f 'moss-core.* supervise' | head -1)"
  if [ -n "$pid" ]; then
    echo "[engine:$1] supervise pid $pid: label $(label "$pid"), exe $(readlink "/proc/$pid/exe")"
    for c in $(pgrep -u "$uid" -P "$pid"); do echo "[engine:$1] its child pid $c: label $(label "$c"), exe $(readlink "/proc/$c/exe"), cmd: $(tr '\0' ' ' < "/proc/$c/cmdline" | cut -c1-120)"; done
  else echo "[engine:$1] no supervise process"; fi
}
"$core" autostart enable > "$RUNNER_TEMP/autostart-enable.txt" 2>&1; echo "[engine] autostart enable: exit $? ($(head -c 300 "$RUNNER_TEMP/autostart-enable.txt" | tr '\n' ' '))"
if wait_answer 20; then answered=yes; else answered=no; fi
diagnose "as the runner is"; labels_of_engine "as the runner is"
if [ "$answered" = no ]; then
  echo "[engine] second attempt: a Secret Service as a desktop session has one (gnome-keyring, unlocked with a random throwaway password, on the user's session bus; a stand-in for the desktop's login keyring, nothing weakened in the engine)"
  # A desktop's keyring starts at login with the login password, BEFORE anything asks it for a secret: so stop the engine, end any keyring the first attempt's bus activation started (it
  # started locked, with no login keyring), and start one that is unlocked from the first moment, then start the engine.
  systemctl --user stop "$unit" > /dev/null 2>&1 || true
  bash "$repo/scripts/ci/apt-retry.sh" update -qq >/dev/null 2>&1; bash "$repo/scripts/ci/apt-retry.sh" install -y -qq --no-install-recommends gnome-keyring libsecret-tools >/dev/null 2>&1 || echo "[engine] could not install gnome-keyring"
  pkill -u "$uid" gnome-keyring-d 2>/dev/null; sleep 1; rm -rf "$HOME/.local/share/keyrings"
  od -An -N16 -tx1 /dev/urandom | tr -d ' \n' | gnome-keyring-daemon --unlock --components=secrets > "$RUNNER_TEMP/keyring.txt" 2>&1; echo "[engine] gnome-keyring-daemon --unlock: exit $? (secret service on the bus now: $(busctl --user list 2>/dev/null | grep -c 'org.freedesktop.secrets'))"
  systemctl --user start "$unit" 2>&1 | head -3
  if wait_answer 30; then answered=yes; else answered=no; fi
  diagnose "with a secret service"; labels_of_engine "with a secret service"
fi
echo "[engine] answered: $answered"
if [ "$answered" = yes ]; then
  echo "[engine] the pair through the installed engine: no model-free way to run two Bash commands of one session in a release engine (its commands come from a model; \`sandbox status\` runs one command per process), and its production gate is the 0.0.105 runtime: not run"
fi
"$core" autostart disable > /dev/null 2>&1 || true
systemctl --user stop "$unit" > /dev/null 2>&1 || true
pkill -u "$uid" gnome-keyring-daemon 2>/dev/null || true

# The row, run AS a systemd --user unit's process: its engine label, the holder, the stage, bubblewrap, the pair.
cd "$repo/packages/core" || exit 1
systemd-run --user --wait --pipe --collect --working-directory="$repo/packages/core" \
  --setenv=MOSS_APPARMOR_ROW=1 --setenv=PATH="$PATH" --setenv=HOME="$HOME" \
  "$(command -v bun)" test test/fence/local-ports.apparmor.test.ts
rc=$?
echo "[row] under the unit's label: exit $rc"
exit "$rc"
