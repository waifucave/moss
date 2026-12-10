#!/usr/bin/env bash
# `bun install <args>` on a runner, tried up to three times with a pause (20 s, then 40 s) when, and only when, bun's own output shows the package
# registry failing: a download that answered 404, a 5xx, or a timeout / reset / name-lookup failure (GitHub Packages answered 404 for packages that exist,
# under load: "error: failed to download @waifucave/clover-agent-sdk@0.0.107: 404 Not Found"). Any other failure (a frozen-lockfile mismatch, a script
# that failed) ends at once with bun's own exit code. One line says when a retry happened. Bun's output is shown as it comes; nothing else is printed:
# never the environment, never a token.
# Usage: bash scripts/ci/bun-install-retry.sh --frozen-lockfile [more bun install args]
# Seams for the test: BUN_INSTALL_RETRY_CMD (the command run instead of `bun install`, word-split) and BUN_INSTALL_RETRY_PAUSE (seconds per try; default 20).
set -u
cmd="${BUN_INSTALL_RETRY_CMD:-bun install}"
pause="${BUN_INSTALL_RETRY_PAUSE:-20}"
out="$(mktemp "${TMPDIR:-/tmp}/bun-install-retry.XXXXXX")" || exit 1
trap 'rm -f "$out"' EXIT
# A registry failure as bun words it: an `error:` line about a failed download / fetch / resolve that carries a 404, a 5xx or a network error.
registry_failure() {
  grep -E -i '^error: .*failed to (download|fetch|resolve|extract).*(: (404|429|5[0-9][0-9]) [a-z]|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket|connection (closed|reset|refused))' "$out" >/dev/null 2>&1
}
status=0
for try in 1 2 3; do
  # shellcheck disable=SC2086
  $cmd "$@" 2>&1 | tee "$out"
  status=${PIPESTATUS[0]}
  if [ "$status" -eq 0 ]; then
    [ "$try" -gt 1 ] && echo "bun-install-retry: worked on try $try"
    exit 0
  fi
  if ! registry_failure; then
    exit "$status"
  fi
  echo "bun-install-retry: failed (exit $status) on try $try of 3: the package registry answered with an error"
  [ "$try" -lt 3 ] || break
  sleep $((try * pause))
done
exit "$status"
