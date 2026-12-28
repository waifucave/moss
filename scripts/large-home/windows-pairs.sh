#!/bin/bash
# Same Electron build, dependencies, installed sandbox and measurement code.
# Alternate order. Each invocation gets its own fresh home and a restart on it.
set -euo pipefail
[[ "$GITHUB_ACTIONS" = true && "$RUNNER_ENVIRONMENT" = github-hosted && "$RUNNER_OS" = Windows ]] || exit 2
files=(packages/core/src/daemon.ts packages/core/src/plugin-host/start-line.ts)
before=$(git -C before-session rev-parse HEAD)
after=$(git rev-parse HEAD)
echo "[sessions] before $before after $after"
restore() { for f in "${files[@]}"; do git show "HEAD:$f" > "$f"; done; }
trap restore EXIT
logs=$PROBE_LOGS
for pair in 1 2 3 4; do
  sides=(before after)
  if ((pair % 2 == 0)); then sides=(after before); fi
  for side in "${sides[@]}"; do
    echo "[sessions] $pair $side"
    if [[ $side = before ]]; then
      for f in "${files[@]}"; do cp "before-session/$f" "$f"; done
    else
      restore
    fi
    export PROBE_LOGS="$logs/$pair-$side"
    PROBE_REAL_WINDOW=1 bun scripts/acceptance/ui-probe.ts scripts/large-home/new-session.ts
    grep -E 'moss-code start took|first turn took|plugin MCP moss/opensky-browser/opensky: listed' "$PROBE_LOGS/daemon.log" | cut -c1-300
    if grep -q 'agents aren.t running on this environment yet' "$PROBE_LOGS/app.log"; then echo '[sessions] early agent refusal'; fi
  done
done
