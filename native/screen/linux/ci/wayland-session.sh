#!/usr/bin/env bash
# CI only (.github/workflows/spike-screen.yml, "screen helper wayland"): runs inside `dbus-run-session`, so the session bus is private to
# this job. Starts a private PipeWire and WirePlumber under the job's own XDG_RUNTIME_DIR, then the Wayland harness (portal rows, then
# PipeWire rows) and the engine's row, each against the stand-in portal. Stops only what it started.
#   wayland-session.sh <target/release> <pw-producer> <the engine row>
set -u
if [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "refusing: this runs only on a github-hosted runner" >&2
  exit 2
fi
bin="$1"; producer="$2"; engine_row="$3"
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2 (against a stand-in portal)"; }
logs="$RUNNER_TEMP/wayland-logs"
mkdir -p "$logs"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done; }
trap cleanup EXIT
waitfor() { for _ in $(seq 1 $(($2 * 10))); do [ -e "$1" ] && return 0; sleep 0.1; done; return 1; }

pipewire >"$logs/pipewire.log" 2>&1 &
pids+=($!)
if waitfor "$XDG_RUNTIME_DIR/pipewire-0" 10; then row pipewire_private_daemon true; else row pipewire_private_daemon false; tail -n 40 "$logs/pipewire.log"; exit 1; fi
wireplumber >"$logs/wireplumber.log" 2>&1 &
pids+=($!)
sleep 2
kill -0 "${pids[1]}" 2>/dev/null && row wireplumber_up true || { row wireplumber_up false; tail -n 40 "$logs/wireplumber.log"; }

fail=0
echo "::group::the helper against the stand-in portal"
timeout 400 "$bin/wayland-harness" "$bin/moss-screen" "$bin/standin-portal" "$producer" portal || fail=1
echo "::endgroup::"
echo "::group::frames from the private PipeWire"
timeout 300 "$bin/wayland-harness" "$bin/moss-screen" "$bin/standin-portal" "$producer" pipewire || fail=1
echo "::endgroup::"

echo "::group::the engine keeps the restore token"
node_file="$logs/engine-node"
"$producer" BGRx "$node_file" >"$logs/engine-producer.log" 2>&1 &
pids+=($!)
waitfor "$node_file" 10
sleep 0.5
STANDIN_SCRIPT=grant STANDIN_LOG="$logs/engine-standin.log" STANDIN_NODE="$(cat "$node_file" 2>/dev/null)" STANDIN_PW_SOCKET="$XDG_RUNTIME_DIR/pipewire-0" \
  "$bin/standin-portal" >"$logs/engine-standin.out" 2>&1 &
pids+=($!)
sleep 1
(cd "$GITHUB_WORKSPACE" && XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-moss-ci timeout 200 bun "$engine_row" "$bin/moss-screen" "$logs/engine-standin.log") || fail=1
echo "::endgroup::"

if [ "$fail" != 0 ]; then
  for n in pipewire wireplumber; do echo "--- $n.log (last lines)"; tail -n 40 "$logs/$n.log" | cut -c1-200; done
fi
exit $fail
