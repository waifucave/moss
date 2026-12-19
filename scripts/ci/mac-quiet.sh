#!/usr/bin/env bash
# The first step of a macOS job on GitHub: stop the runner's own boot-time work, then (when a wait is asked for) wait until the runner is
# actually quiet. A fresh macOS runner (macos-26-arm64) starts at a load of 100+ on 3 CPUs: simdiskimaged/diskimagesiod mount and walk the
# simulator runtime images, mds/mds_stores index, and the first-boot daemons (dasd, siriactionsd, BackgroundShortcutRunner, ...) burst for
# minutes. A row that runs in that storm loses its deadline or sees its engine's main thread held seconds at a time with almost no CPU of
# its own (acceptance run 50414208850: eight units failed only on that line, every row passing).
#
# What stops here, in order:
#   1. With MOSS_QUIET_MDUTIL=1, Spotlight's indexing is turned off (`sudo mdutil -a -i off`: the runner is thrown away after the job). That
#      stops new indexing; mds still drains the queue it already has, which the wait below watches.
#   2. When a wait is asked for, one `xcrun simctl runtime list` runs to completion (bounded at 180 s). The first simctl call is the one
#      that waits while simdiskimaged mounts and walks the simulator runtimes (actions/runner-images issue 15247, macos-15 and macos-26:
#      up to about 2.5 minutes); running it to completion here puts that walk inside this step instead of under the rows. There is no
#      documented way to stop simdiskimaged/diskimagesiod short of letting the walk finish, so finishing it is the point. A listing that
#      does not finish in 180 s is left to the wait below, which watches those services by name.
#   3. The wait: until the one-minute load is under its bound AND the named background services (simdiskimaged, diskimagesiod, mds,
#      mds_stores, mdworker, mdworker_shared, corespotlightd, mdbulkimport, Spotlight) sum to under their bound, three samples (10 s
#      apart) running, at most the limit.
#      The load alone is a lagging decay and an idle instant alone is a gap between bursts, so quiet needs both. When the limit runs out it
#      says so loudly and the job goes on (the unit then fails honestly on its own checks if the machine is still starved).
#
# With MOSS_QUIET_MAX_S=0 there is no wait and no completion listing (a bounded 5 s read-only one, as before: the other jobs that run this
# step want only the print and the Spotlight action). This script prints process NAMES and CPU only, never a command line or an environment.
# It is a runner's script: it refuses unless CI=true, GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted and the system is macOS, and it
# calls `sudo -n` (a forged environment fails at once, never at a password prompt). Usage: scripts/ci/mac-quiet.sh   (env:
# MOSS_QUIET_LOAD, the load bound, default 2 per CPU — 6 on the 3-CPU runner; MOSS_QUIET_NAMED_CPU, the named services' summed %CPU bound,
# default 10; MOSS_QUIET_MAX_S, the wait limit, default 600)
set -u
# CI and GITHUB_ACTIONS are plain environment values (a pasted shell or `act` has both); RUNNER_ENVIRONMENT=github-hosted is set by the runner
# itself, and a self-hosted runner is someone's own machine (as scripts/verify-sealed-core.ts `hostedRunner`). Nothing runs before this check.
if [ "${CI:-}" != "true" ] || [ "${GITHUB_ACTIONS:-}" != "true" ] || [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ] || [ "$(uname -s)" != "Darwin" ]; then
  echo "mac-quiet: refused: this runs on a GitHub-hosted macOS runner only (CI=true, GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted, Darwin)" >&2
  exit 2
fi
ncpu="$(sysctl -n hw.ncpu 2>/dev/null || echo '?')"
case "$ncpu" in ''|*[!0-9]*) ncpuForBound=3 ;; (*) ncpuForBound="$ncpu" ;; esac
bound="${MOSS_QUIET_LOAD:-$((2 * ncpuForBound))}"
namedBound="${MOSS_QUIET_NAMED_CPU:-10}"
max="${MOSS_QUIET_MAX_S:-600}"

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
# The summed %CPU of the runner's own background services the logs name — the disk-image pair that mounts and walks the simulator runtimes,
# and Spotlight's own processes (mds and its stores/importer, corespotlightd). Names only, from `comm` basenames.
named_cpu() {
  ps -Ao pcpu=,comm= 2>/dev/null | awk '
    {
      name = $NF; sub(/.*\//, "", name)
      if (name == "simdiskimaged" || name == "diskimagesiod" || name == "mds" || name == "mds_stores" || name == "mdworker" || name == "mdworker_shared" || name == "corespotlightd" || name == "mdbulkimport" || name == "Spotlight") sum += $1
    }
    END { printf "%.1f", sum + 0 }
  '
}
state() { echo "mac-quiet: $1: load $(sysctl -n vm.loadavg | tr -d '{}' | xargs) on $ncpu CPUs; named services $(named_cpu)% CPU; busiest: $(top5)"; }

state "at the start"

if [ "${MOSS_QUIET_MDUTIL:-}" = "1" ]; then
  echo "mac-quiet: Spotlight indexing turned off: $(sudo -n mdutil -a -i off 2>&1 | tr '\n' ' ' | cut -c1-300)"
fi

# What the disk-image side holds, read only: the services' labels and the simulator runtimes' names (a listing, nothing is changed).
echo "mac-quiet: disk-image services loaded: $(bounded 5 launchctl list | awk '{print $3}' | grep -i -E 'simdisk|diskimage|coresimulator|listing' | sort -u | head -8 | tr '\n' ' ')"
if [ "$max" -gt 0 ]; then
  # The completion listing: the first simctl call waits out simdiskimaged's mount-and-walk, so run it to completion here (bounded at 180 s).
  rt="$(bounded 180 xcrun simctl runtime list)"
  if [ "$rt" = "listing skipped" ]; then
    echo "mac-quiet: simulator runtimes: the first listing did not finish in 180 s (killed; the disk-image walk goes on and the wait below watches those services)"
  else
    echo "mac-quiet: simulator runtimes: the first listing finished: $(printf '%s\n' "$rt" | grep -c -i -E 'ready|mounted|unusable|ios|watchos|tvos|xros') line(s) of 'xcrun simctl runtime list'"
  fi
else
  rt="$(bounded 5 xcrun simctl runtime list)"
  if [ "$rt" = "listing skipped" ]; then echo "mac-quiet: simulator runtimes: listing skipped (no answer in 5 s)"; else echo "mac-quiet: simulator runtimes: $(printf '%s\n' "$rt" | grep -c -i -E 'ready|mounted|unusable|ios|watchos|tvos|xros') line(s) of 'xcrun simctl runtime list'"; fi
fi
echo "mac-quiet: mounted disk images: $(mount | grep -c -i -E 'CoreSimulator|diskimages') (CoreSimulator or diskimages mounts)"

# MOSS_QUIET_MAX_S=0: no wait (only the print and the Spotlight action are wanted); the completion listing above is skipped the same way.
[ "$max" -gt 0 ] || { echo "mac-quiet: no wait asked for"; state "at the end"; exit 0; }
started="$(date +%s)"
calm=0
lastPrint=0
while :; do
  waited=$(( $(date +%s) - started ))
  l="$(load1)"
  named="$(named_cpu)"
  # Quiet needs both halves: the one-minute load under its bound, and the named services under theirs. Three samples running.
  if [ -n "$l" ] && awk -v l="$l" -v b="$bound" 'BEGIN{exit !(l < b)}' && awk -v n="$named" -v b="$namedBound" 'BEGIN{exit !(n <= b)}'; then calm=$((calm + 1)); else calm=0; fi
  [ "$calm" -ge 3 ] && break
  if [ "$waited" -ge "$max" ]; then
    echo "mac-quiet: WARNING: still busy after ${waited} s (load $l, bound $bound; named services ${named}% CPU, bound ${namedBound}%): the job goes on anyway"
    break
  fi
  if [ $((waited - lastPrint)) -ge 30 ]; then lastPrint="$waited"; state "waiting, ${waited} s"; fi
  sleep 10
done
echo "mac-quiet: waited $(( $(date +%s) - started )) s"
state "at the end"
