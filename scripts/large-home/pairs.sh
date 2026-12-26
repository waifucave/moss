#!/bin/bash
# One GitHub Mac, two builds, one set of measurement scripts, a fresh home per launch.
# compare-home isolates the original changes. compare-head measures the current work against those changes.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ "$(uname)" = Darwin ] || exit 2
if [ "$1" = prepare ]; then
  before=972c0d9220548ea52658bc022472a6096ee92fbf
  after=70465cf7dafad15c95610b4a3c0c80f117688e86
  if [ "$FULL_WINDOW_SCENES" = compare-head ]; then before=$after; after=$GITHUB_SHA; fi
  git fetch --depth 1 origin "$before" "$after"
  for side in before after; do
    at="$RUNNER_TEMP/compare-$side"
    ref=$before
    if [ "$side" = after ]; then ref=$after; fi
    git worktree add --detach "$at" "$ref"
    cp scripts/large-home/*.ts "$at/scripts/large-home/"
    cp scripts/acceptance/ui-probe.ts "$at/scripts/acceptance/"
    (cd "$at" && bun install --frozen-lockfile)
  done
  exit
fi
[ "$1" = measure ] || exit 2
for side in before after; do
  (
    cd "$RUNNER_TEMP/compare-$side/apps/desktop"
    bun run build --acceptance
    pkg="$(bun -e 'console.log(require("node:path").dirname(require.resolve("electron/package.json")))')"
    [ -f "$pkg/path.txt" ] || node "$pkg/install.js"
    cd ../moss
    bun run build --test-build
  )
done
failed=0
for round in 1 2 3 4 5; do
  for side in before after; do
    (
      cd "$RUNNER_TEMP/compare-$side"
      export MEASURE_HEAD="$(git rev-parse HEAD)" MEASURE_PAIR="$round-$side"
      echo "[pair] $MEASURE_PAIR $MEASURE_HEAD"
      bun scripts/acceptance/ui-probe.ts scripts/large-home/run.ts
    ) || failed=1
  done
done
exit "$failed"
