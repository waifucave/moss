#!/bin/bash
# One packaged acceptance run (scripts/acceptance/run.ts --app) of a test-marked MOSS Code.app, under a keychain-prompt
# watchdog. The app is copied (ditto) into the run's folder and run from there, headless, never through `open`. If a
# SecurityAgent process starts after the run began (the process list only; nothing is read from it), the run and
# everything it started are stopped at once and the script says so. The one the lock screen starts when the person
# unlocks the Mac is no prompt of the run's: launchd's own line in the system log names its service; without that line
# it counts as a prompt. It stops only what this run started, by pid: the
# run's process and its descendants (run.ts puts each child in its own process group, so they are found by parent,
# taken before the run is told to stop), never another run's on the same Mac. Then the copy is unregistered from Launch
# Services and deleted. The user's keychain search list is compared before and after (a hash; nothing printed).
#
# Usage: scripts/try/watch.sh <test-marked MOSS Code.app> <checkout> <run folder> [run.ts args, e.g. --cold-start 5]
# The run folder gets run.out (the script's output), logs/ (its kept logs) and the copy while it runs.
set -u
[ $# -ge 3 ] || { echo "usage: scripts/try/watch.sh <test MOSS Code.app> <checkout> <run folder> [run.ts args]"; exit 2; }
# One acceptance or try run on this machine at a time: a packaged run holds scripts/heavy's exclusive lock (inside a
# try's, it runs under that one).
[ -n "${MOSS_HEAVY_EXCLUSIVE:-}" ] || exec "$(cd "$(dirname "$0")/.." && pwd -P)/heavy" --exclusive --packaged "$0" "$@"
APP="$1"; W="$(cd "$2" && pwd -P)" || exit 2; OUT="$3"; shift 3; EXTRA=("$@")
LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
mkdir -p "$OUT/logs"; OUT="$(cd "$OUT" && pwd -P)"; COPY="$OUT/MOSS Code.app"; rm -rf "$COPY"; ditto "$APP" "$COPY"
agents() { pgrep -x SecurityAgent | sort; }
# Whether launchd started this one for the lock screen (its service com.apple.security.agent.login; a keychain prompt's is com.apple.security.agent).
lock_screen() {
  for _ in 1 2 3; do
    /usr/bin/log show --last 2m --style compact --predicate 'process == "launchd" AND eventMessage CONTAINS "spawned SecurityAgent['"$1"']"' 2>/dev/null | grep -qE '\[system/com\.apple\.security\.agent\.login\.[^]]*\['"$1"'\]:\]' && return 0
    sleep 1
  done
  return 1
}
# A running SecurityAgent would be reused by a new prompt (no new process to see): start only when none runs.
for _ in $(seq 1 120); do [ -z "$(agents)" ] && break; sleep 5; done
if [ -n "$(agents)" ]; then echo "not run: a SecurityAgent is already running (a prompt couldn't be told apart)"; $LSR -u "$COPY" 2>/dev/null; rm -rf "$COPY"; exit 3; fi
before_agents=$(agents); before_list=$(security list-keychains -d user | shasum)
( cd "$W" && exec scripts/pinned-bun scripts/acceptance/run.ts --app "$COPY" --verbose --keep-logs "$OUT/logs" ${EXTRA[@]+"${EXTRA[@]}"} ) > "$OUT/run.out" 2>&1 &
RUN=$!; prompt=false
# This run's processes: its own and every descendant, by parent pid (a detached child keeps its parent until that exits).
descendants() { local c; for c in $(pgrep -P "$1"); do echo "$c"; descendants "$c"; done; }
stop_run() {
  local tree; tree="$RUN $(descendants "$RUN")"
  # run.ts ends what it started on every way out: a TERM first, then whatever of the same tree is left, by pid.
  kill -TERM "$RUN" 2>/dev/null
  for _ in $(seq 1 20); do kill -0 "$RUN" 2>/dev/null || break; sleep 0.5; done
  for p in $tree; do kill -0 "$p" 2>/dev/null && kill -KILL "$p" 2>/dev/null; done
}
while kill -0 $RUN 2>/dev/null; do
  for a in $(comm -13 <(echo "$before_agents") <(agents) | grep -v '^$'); do
    if lock_screen "$a"; then echo "the Mac was unlocked during the run (the lock screen's SecurityAgent, no keychain prompt)"; before_agents=$(printf '%s\n%s\n' "$before_agents" "$a" | sort)
    else prompt=true; fi
  done
  if [ "$prompt" = true ]; then stop_run; break; fi
  sleep 0.5
done
wait $RUN 2>/dev/null; code=$?
echo "a keychain prompt (SecurityAgent) started during the run: $prompt"
[ "$before_list" = "$(security list-keychains -d user | shasum)" ] && echo "search list unchanged: true" || echo "search list unchanged: false"
$LSR -u "$COPY" 2>/dev/null; rm -rf "$COPY"
left=$($LSR -dump 2>/dev/null | grep -E '^path:' | grep -cF "$OUT/")
echo "the copy unregistered and deleted: $([ "$left" = 0 ] && [ ! -e "$COPY" ] && echo true || echo false)"
n=$(cat "$OUT"/logs/*.log 2>/dev/null | grep -c "screen: no add-on")
echo "the packaged app loaded its screen add-on: $([ "$n" = 0 ] && echo true || echo "false ($n)")"
shown=$(cat "$OUT"/logs/*.log* 2>/dev/null | grep -c "window: shown while headless")
echo "no window shown while headless: $([ "$shown" = 0 ] && echo true || echo "false ($shown)")"
echo "acceptance exit: $code"
[ "$prompt" = false ] || exit 4
exit "$code"
