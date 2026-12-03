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

# The installed engine, started the way the app starts it: the dist profile's login unit serves the DEFAULT home (autostart refuses another), which on this disposable runner is the
# runner's own. Best effort (the engine may want a keychain): said plainly when it does not come up.
"$core" autostart enable > "$RUNNER_TEMP/autostart-enable.txt" 2>&1; echo "[engine] autostart enable: exit $? ($(head -c 300 "$RUNNER_TEMP/autostart-enable.txt" | tr '\n' ' '))"
"$core" autostart start > "$RUNNER_TEMP/autostart-start.txt" 2>&1; echo "[engine] autostart start: exit $? ($(head -c 300 "$RUNNER_TEMP/autostart-start.txt" | tr '\n' ' '))"
pid=""
for _ in $(seq 1 40); do pid="$(pgrep -u "$uid" -f 'moss-core.* supervise' | head -1)"; [ -n "$pid" ] && break; sleep 1; done
if [ -n "$pid" ]; then
  # The engine process itself is supervise's child: print both.
  echo "[engine] the installed engine started the app's way: supervise pid $pid, label: $(label "$pid"), exe $(readlink "/proc/$pid/exe")"
  for c in $(pgrep -u "$uid" -P "$pid"); do echo "[engine] its child pid $c: label $(label "$c"), exe $(readlink "/proc/$c/exe")"; done
else
  echo "[engine] the installed engine did not come up under supervise here (systemd --user: $(systemctl --user is-system-running 2>&1 | head -1)); the unit label above is what it would have. units: $(systemctl --user list-units --all --no-legend 2>&1 | grep -i moss | head -3 | tr '\n' ';')"
fi
"$core" autostart disable > /dev/null 2>&1 || true
systemctl --user stop 'moss*' > /dev/null 2>&1 || true

# The row, run AS a systemd --user unit's process: its engine label, the holder, the stage, bubblewrap, the pair.
cd "$repo/packages/core" || exit 1
systemd-run --user --wait --pipe --collect --working-directory="$repo/packages/core" \
  --setenv=MOSS_APPARMOR_ROW=1 --setenv=PATH="$PATH" --setenv=HOME="$HOME" \
  "$(command -v bun)" test test/fence/local-ports.apparmor.test.ts
rc=$?
echo "[row] under the unit's label: exit $rc"
exit "$rc"
