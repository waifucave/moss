#!/usr/bin/env bash
# X11 rows on an Xvfb this script starts: builds and runs probe-rs. Hosted runners only.
set -u
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2"; }
if [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ]; then
  echo "refusing: this script runs only on a github-hosted runner" >&2
  exit 2
fi
here="$(cd "$(dirname "$0")" && pwd)"
if ! command -v cargo >/dev/null 2>&1; then
  command -v rustup >/dev/null 2>&1 && rustup toolchain install stable --profile minimal >/dev/null 2>&1
fi
if ! (cd "$here/probe-rs" && cargo build --release 2>&1 | tail -n 40); then :; fi
bin="$here/probe-rs/target/release/x11probe"
if [ ! -x "$bin" ]; then row xshm_frame "false (can't run: cargo build failed)"; exit 0; fi
sudo apt-get update -qq >/dev/null 2>&1
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb >/dev/null 2>&1
export DISPLAY=:99
Xvfb :99 -screen 0 1920x1080x24 >/dev/null 2>&1 &
xvfb_pid=$!
sleep 2
if kill -0 "$xvfb_pid" 2>/dev/null; then
  timeout 60 "$bin" || row xshm_frame "false (can't run: probe exited $?)"
else
  row xshm_frame "false (can't run: Xvfb did not start)"
fi
kill "$xvfb_pid" 2>/dev/null
