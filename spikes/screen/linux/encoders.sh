#!/usr/bin/env bash
# Encoder rows: the system libopenh264 (120 frames at 1280x720, per-frame time) and VA-API.
set -u
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2"; }
if [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ]; then
  echo "refusing: this script installs packages and runs only on a github-hosted runner" >&2
  exit 2
fi
here="$(cd "$(dirname "$0")" && pwd)"
sudo apt-get update -qq >/dev/null 2>&1
if sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libopenh264-dev libva-utils gcc >/dev/null 2>&1; then
  row encoders_apt true
else
  row encoders_apt "false (can't run: apt install failed)"
fi
row openh264_package "$(dpkg-query -W -f='${Package} ${Version}' 'libopenh264-[0-9]*' 2>/dev/null | head -1 | cut -c1-60)"
work="$(mktemp -d)"
if gcc -O2 -o "$work/openh264-probe" "$here/openh264.c" -lopenh264 -lm 2>"$work/cc.err"; then
  timeout 120 "$work/openh264-probe" || row openh264_encode "false (can't run: probe exited $?)"
else
  row openh264_encode "false (can't run: compile failed: $(head -c 160 "$work/cc.err" | tr '\n' ' '))"
fi
rm -rf "$work"

va_out="$(timeout 10 vainfo 2>&1 || true)"
if echo "$va_out" | grep -q 'VAProfileH264.*VAEntrypointEncSlice'; then
  row vaapi_h264_encode true
else
  row vaapi_h264_encode "false ($(echo "$va_out" | grep -iE 'error|failed|no such|cannot' | head -1 | cut -c1-100))"
fi
