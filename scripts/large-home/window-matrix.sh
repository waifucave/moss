#!/bin/bash
# A six-treatment Williams design. Each treatment occupies each position
# once and follows every other treatment once. No failed sample is retried.
set -euo pipefail
[[ "$GITHUB_ACTIONS" = true && "$RUNNER_ENVIRONMENT" = github-hosted && "$RUNNER_OS" = macOS ]] || exit 2
reader=packages/core/src/bundled-plugins-dir.ts
tools=(packages/core/src/daemon.ts packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts)
desktop=apps/desktop/src/main/index.ts
logs=$PROBE_LOGS
echo "[matrix] reference $(git -C before-start rev-parse HEAD) candidate $(git rev-parse HEAD)"
restore() { for f in "$reader" "${tools[@]}" "$desktop"; do git show "HEAD:$f" > "$f"; done; }
trap restore EXIT
main=apps/desktop/out/main/index.js
cp "$main" "$logs/original.js"
bun scripts/large-home/window-marks.mjs desktop
(cd apps/desktop && bun run build --acceptance)
cp "$main" "$logs/overlap.js"
restore
failed=0
arms=(base a b ab window overlap)
for round in 0 1 2 3 4 5; do
  for step in 0 1 5 2 4 3; do
    side=${arms[$(((round + step) % 6))]}
    echo "[matrix] $((round + 1)) $side"
    restore
    if [[ $side != a && $side != ab && $side != window ]]; then cp "before-start/$reader" "$reader"; fi
    if [[ $side != b && $side != ab ]]; then
      for f in "${tools[@]}"; do cp "before-start/$f" "$f"; done
    fi
    if [[ $side = overlap ]]; then cp "$logs/overlap.js" "$main"; else cp "$logs/original.js" "$main"; fi
    bun scripts/large-home/window-marks.mjs "$side"
    export PROBE_LOGS="$logs/$round-$side"
    PROBE_REAL_WINDOW=1 bun scripts/acceptance/ui-probe.ts scripts/large-home/start-times.ts || failed=1
    grep -E "boot-ms|the start's named steps|stage evidence|moss-code start took|first turn took|worker load [0-9]|named step totals" "$PROBE_LOGS/daemon.log" || failed=1
    grep -E 'start-time:|layers: [0-9]+ plugin\(s\) with UI' "$PROBE_LOGS/app.log" || true
  done
done
cp "$logs/original.js" "$main"
exit "$failed"
