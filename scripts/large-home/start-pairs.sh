#!/bin/bash
# A single application build and fixture. Only the engine sources below
# change between samples. Each run gets a new home, then reopens it.
set -euo pipefail
[[ "$GITHUB_ACTIONS" = true && "$RUNNER_ENVIRONMENT" = github-hosted ]] || exit 2
files=(packages/core/src/bundled-plugins-dir.ts packages/core/src/daemon.ts packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts)
echo "[start-pair] before $(git -C before-start rev-parse HEAD) after $(git rev-parse HEAD)"
restore() { for f in "${files[@]}"; do git show "HEAD:$f" > "$f"; done; }
trap restore EXIT
logs=$PROBE_LOGS
case "$WALK_PART" in
  start-times-[123]) n=${WALK_PART##*-}; pairs=("$n" "$((n + 3))") ;;
  *) exit 2 ;;
esac
for pair in "${pairs[@]}"; do
  case "$pair" in
    1) sides=(base a ab b) ;;
    2) sides=(a b base ab) ;;
    3) sides=(b ab a base) ;;
    4) sides=(b ab a base) ;;
    5) sides=(ab base b a) ;;
    6) sides=(base a ab b) ;;
  esac
  if [[ $RUNNER_OS = Linux ]]; then
    sides=(base a)
    if ((pair % 2 == 0)); then sides=(a base); fi
  fi
  for side in "${sides[@]}"; do
    echo "[start-pair] $pair $side"
    restore
    if [[ $side = base || $side = b ]]; then cp "before-start/${files[0]}" "${files[0]}"; fi
    if [[ $side = base || $side = a ]]; then
      for f in "${files[@]:1}"; do cp "before-start/$f" "$f"; done
    fi
    export PROBE_LOGS="$logs/$pair-$side"
    PROBE_REAL_WINDOW=1 bun scripts/acceptance/ui-probe.ts scripts/large-home/start-times.ts
    grep -E "the start's named steps|stage evidence|moss-code start took|first turn took|worker load [0-9]|named step totals" "$PROBE_LOGS/daemon.log"
    grep -E 'start-time:|layers: [0-9]+ plugin\(s\) with UI' "$PROBE_LOGS/app.log" || true
  done
done
