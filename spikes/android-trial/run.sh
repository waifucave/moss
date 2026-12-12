#!/usr/bin/env bash
# Trial of two ways to show an Android emulator's screen and send it input. Refuses to run anywhere but a GitHub-hosted runner.
# Output: ROW lines in the job log (grep ROW). A failing step prints ROW ... FAIL and the script goes on.
set -u
[ "${GITHUB_ACTIONS:-}" = "true" ] && [ "${RUNNER_ENVIRONMENT:-}" = "github-hosted" ] || { echo "refusing: not a GitHub-hosted runner"; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
export WORK="${RUNNER_TEMP:-/tmp}/androidtrial"
mkdir -p "$WORK"
export T0="$(cat "${RUNNER_TEMP:-/tmp}/t0" 2>/dev/null || echo 0)"
bun spikes/android-trial/trial.ts env || echo "ROW step=env FAIL reason=\"trial.ts env exited $?\""
bun spikes/android-trial/trial.ts adb || echo "ROW path=adb step=all FAIL reason=\"trial.ts adb exited $?\""
bun spikes/android-trial/trial.ts grpc h2 || echo "ROW path=grpc step=all FAIL reason=\"trial.ts grpc h2 exited $?\""
if [ ! -f "$WORK/grpc_transport_ok" ]; then
  echo "--- node:http2 got no answer: trying a hand-written HTTP/2 client over node:net"
  bun spikes/android-trial/trial.ts grpc raw || echo "ROW path=grpc step=all FAIL reason=\"trial.ts grpc raw exited $?\""
fi
bun spikes/android-trial/trial.ts end || true
exit 0
