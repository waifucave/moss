#!/usr/bin/env bash
# The first step of a macOS job on GitHub: wait until the runner has stopped its own boot-time work. A fresh macOS runner spends its first minutes
# with `simdiskimaged` / `diskimagesiod` at 70 to 100% CPU (the image mounting its simulator runtimes), the load at 30 to 50 on 3 CPUs; a row that
# runs in that storm loses its deadline (acceptance steps 54, 59, 61, 92) or is refused by the disk-image service (`hdiutil attach: Resource
# temporarily unavailable`, the name scan's real-dmg row). This script prints what runs (process NAMES and CPU only: never a command line or an
# environment), then waits until the one-minute load is under a bound for three samples in a row, up to a limit, and prints it again with the
# seconds it waited.
#
# By default it changes nothing on the machine (it only waits and reads); with MOSS_QUIET_MDUTIL=1 it first turns Spotlight's indexing off
# (`sudo mdutil -a -i off`: the runner is thrown away after the job). It is a runner's script: it refuses unless CI=true, GITHUB_ACTIONS=true,
# RUNNER_ENVIRONMENT=github-hosted and the system is macOS, and it calls `sudo -n` (a forged environment fails at once, never at a password prompt). Usage: scripts/ci/mac-quiet.sh   (env: MOSS_QUIET_LOAD, the bound, default 3; MOSS_QUIET_MAX_S, the limit, default 300)
set -u
# CI and GITHUB_ACTIONS are plain environment values (a pasted shell or `act` has both); RUNNER_ENVIRONMENT=github-hosted is set by the runner
# itself, and a self-hosted runner is someone's own machine (as scripts/verify-sealed-core.ts `hostedRunner`). Nothing runs before this check.
if [ "${CI:-}" != "true" ] || [ "${GITHUB_ACTIONS:-}" != "true" ] || [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ] || [ "$(uname -s)" != "Darwin" ]; then
  echo "mac-quiet: refused: this runs on a GitHub-hosted macOS runner only (CI=true, GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted, Darwin)" >&2
  exit 2
fi
bound="${MOSS_QUIET_LOAD:-3}"
max="${MOSS_QUIET_MAX_S:-300}"
ncpu="$(sysctl -n hw.ncpu 2>/dev/null || echo '?')"

# Runs a read-only listing for at most $1 seconds (a runner at load 100 gives some of them no answer: the step is never the slow part); prints its
# output, or "listing skipped" when it ran out. macOS has no `timeout`: the command runs in the background and is stopped when its time is up.
bounded() {
  local secs="$1" out pid i; shift
  out="$(mktemp)"
  "$@" >"$out" 2>/dev/null &
  pid=$!
  for ((i = 0; i < secs * 10; i++)); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
  if kill -0 "$pid" 2>/dev/null; then kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; echo "listing skipped"; else wait "$pid" 2>/dev/null; cat "$out"; fi
  rm -f "$out"
}

# One-minute load, as a number.
load1() { sysctl -n vm.loadavg | tr -d '{}' | awk '{print $1}'; }
# The five busiest processes by NAME (-c: the executable's name, never its arguments) and CPU share.
top5() { ps -Acro pcpu,comm 2>/dev/null | sed -n '2,6p' | awk '{c=$1; $1=""; sub(/^ /,""); printf "%s %s%%; ", $0, c}'; echo; }
state() { echo "mac-quiet: $1: load $(sysctl -n vm.loadavg | tr -d '{}' | xargs) on $ncpu CPUs; busiest: $(top5)"; }

state "at the start"
# What the disk-image side holds, read only: the services' labels and the simulator runtimes' names (a listing, nothing is changed).
echo "mac-quiet: disk-image services loaded: $(bounded 5 launchctl list | awk '{print $3}' | grep -i -E 'simdisk|diskimage|coresimulator|listing' | sort -u | head -8 | tr '\n' ' ')"
rt="$(bounded 5 xcrun simctl runtime list)"
if [ "$rt" = "listing skipped" ]; then echo "mac-quiet: simulator runtimes: listing skipped (no answer in 5 s)"; else echo "mac-quiet: simulator runtimes: $(printf '%s\n' "$rt" | grep -c -i -E 'ready|mounted|unusable|ios|watchos|tvos|xros') line(s) of 'xcrun simctl runtime list'"; fi
echo "mac-quiet: mounted disk images: $(mount | grep -c -i -E 'CoreSimulator|diskimages') (CoreSimulator or diskimages mounts)"

if [ "${MOSS_QUIET_MDUTIL:-}" = "1" ]; then
  echo "mac-quiet: Spotlight indexing turned off: $(sudo -n mdutil -a -i off 2>&1 | tr '\n' ' ' | cut -c1-300)"
fi

started="$(date +%s)"
calm=0
# MOSS_QUIET_MAX_S=0: no wait (the acceptance job's step: the harness waits on measured CPU itself before its first row; only the print and the Spotlight action are wanted).
[ "$max" -gt 0 ] || { echo "mac-quiet: no wait asked for"; state "at the end"; exit 0; }
while :; do
  waited=$(( $(date +%s) - started ))
  l="$(load1)"
  if awk -v l="$l" -v b="$bound" 'BEGIN{exit !(l < b)}'; then calm=$((calm + 1)); else calm=0; fi
  [ "$calm" -ge 3 ] && break
  [ "$waited" -ge "$max" ] && { echo "mac-quiet: still busy after ${waited} s (load $l, bound $bound): the job goes on"; break; }
  [ $((waited % 15)) -lt 5 ] && state "waiting, ${waited} s"
  sleep 5
done
echo "mac-quiet: waited $(( $(date +%s) - started )) s"
state "at the end"
