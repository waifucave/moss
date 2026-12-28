#!/bin/bash
set -euo pipefail
[[ "$GITHUB_ACTIONS" = true && "$RUNNER_ENVIRONMENT" = github-hosted ]] || exit 2
base=0d0895f7b501c97c7c4de6cda791d18e4aa65389
files=(packages/core/src/daemon.ts packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts packages/core/src/plugin-host/core-host.ts)
export PROBE_HOME_IN_USER=1 PROBE_REAL_WINDOW=1
logs=$RUNNER_TEMP/tool-logs
mkdir -p "$RUNNER_TEMP/walk-out" "$logs"
failed=0
for pair in 1 2 3 4 5; do
  sides=(before after)
  if ((pair % 2 == 0)); then sides=(after before); fi
  for side in "${sides[@]}"; do
    at=$base
    if [[ $side = after ]]; then at=$GITHUB_SHA; fi
    echo "[tools] $pair $side $at"
    for f in "${files[@]}"; do git show "$at:$f" > "$f"; done
    bun scripts/large-home/tool-marks.mjs
    export PROBE_LOGS="$logs/$pair-$side"
    bun scripts/acceptance/ui-probe.ts scripts/large-home/tool-probe.ts || failed=1
  done
done
exit "$failed"
