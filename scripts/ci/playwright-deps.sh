#!/usr/bin/env bash
# The system packages Playwright's Chromium needs, installed through apt-retry.sh (its retries, and apt-fetch.sh's way round a slow mirror) before a
# gallery's own install of the browser, which then finds them there. The list is Playwright's: it is asked for it.
# Usage: scripts/ci/playwright-deps.sh <a package folder that has playwright>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${1:?playwright-deps: the package folder that has playwright}"
# "Missing system dependencies (N):" and one package a line (exit 1), or "All system dependencies are installed.".
said="$(node node_modules/playwright/cli.js install-deps --dry-run chromium 2>&1)" || true
list="$(printf '%s\n' "$said" | sed -nE 's/^  ([a-z0-9][a-z0-9.+:-]*)$/\1/p')"
# Mesa's software graphics, which the shell's gallery reads the top bar with (shoot.mjs, MESA).
bash "$here/apt-retry.sh" install -y -qq --no-install-recommends libegl1 libgl1-mesa-dri libegl-mesa0 libgles2
# Nothing to do, or another Playwright's words: its own install then does what it did before.
[ -n "$list" ] || { echo "playwright-deps: nothing to install ahead: $(printf '%s' "$said" | head -1)"; exit 0; }
# shellcheck disable=SC2086
bash "$here/apt-retry.sh" install -y -qq --no-install-recommends $list
