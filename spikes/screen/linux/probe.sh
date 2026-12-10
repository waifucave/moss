#!/usr/bin/env bash
# Screen probe for a Linux runner: capture one frame under Xvfb, move the pointer and read
# it back, look for a VA-API device. Installs its tools with apt, so it refuses anywhere
# but a GitHub-hosted runner.
set -u
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2"; }

if [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ]; then
  echo "refusing: this script installs packages and runs only on a github-hosted runner" >&2
  exit 2
fi

sudo apt-get update -qq >/dev/null 2>&1
if sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb xdotool x11-utils x11-xserver-utils imagemagick ffmpeg vainfo >/dev/null 2>&1; then
  row apt_install true
else
  row apt_install "false (can't run: apt install failed)"
fi

export DISPLAY=:99
Xvfb :99 -screen 0 1920x1080x24 >/dev/null 2>&1 &
xvfb_pid=$!
sleep 2
if kill -0 "$xvfb_pid" 2>/dev/null; then row display "xvfb 1920x1080"; else row display "false (can't run: Xvfb did not start)"; fi

# A bare Xvfb root window is black; paint it one colour so a capture has something to see.
timeout 10 xsetroot -solid '#336699' 2>/dev/null && row paint_root true || row paint_root false

work="$(mktemp -d)"
frame="$work/frame.png"
if timeout 10 ffmpeg -loglevel error -f x11grab -video_size 1920x1080 -i :99 -frames:v 1 -y "$frame" 2>/dev/null; then
  row capture true
  max="$(timeout 10 convert "$frame" -format '%[fx:maxima]' info: 2>/dev/null || echo err)"
  size="$(timeout 10 identify -format '%wx%h' "$frame" 2>/dev/null || echo unknown)"
  row capture_size "$size"
  case "$max" in 0|0.0|err|"") row capture_nonblack false ;; *) row capture_nonblack true ;; esac
else
  row capture "false (can't run: ffmpeg x11grab failed)"
fi
if timeout 10 import -window root "$work/import.png" 2>/dev/null; then row capture_import true; else row capture_import false; fi

if mv_err="$(timeout 10 xdotool mousemove 321 234 2>&1)"; then
  sleep 0.3
  [ -n "$mv_err" ] && row input_stderr "$(echo "$mv_err" | head -1 | cut -c1-120)"
  loc="$(timeout 10 xdotool getmouselocation 2>/dev/null | cut -d' ' -f1,2)"
  row input_xdotool_version "$(xdotool version 2>&1 | head -1)"
  row input_xtest "$(xdpyinfo 2>/dev/null | grep -c XTEST)"
  row input_location "$loc"
  [ "$loc" = "x:321 y:234" ] && row input true || row input false
  # Other ways to move it, for comparison.
  timeout 10 xdotool mousemove --screen 0 400 300 2>/dev/null; sleep 0.3
  row input_screen0 "$(timeout 10 xdotool getmouselocation 2>/dev/null | cut -d' ' -f1,2)"
  timeout 10 xdotool mousemove_relative -- 20 20 2>/dev/null; sleep 0.3
  row input_relative "$(timeout 10 xdotool getmouselocation 2>/dev/null | cut -d' ' -f1,2)"
  chained="$(timeout 10 xdotool mousemove 500 350 getmouselocation 2>&1 | cut -d' ' -f1,2)"
  row input_chained "$chained"
  # Under Xvfb a separate xdotool process does not see the earlier move (the pointer is back at
  # the centre), so the read-back that counts is the one in the same process.
  [ "$chained" = "x:500 y:350" ] && row input_same_process true || row input_same_process false
else
  row input "false (can't run: xdotool failed)"
fi

dri="$(ls /dev/dri 2>/dev/null | tr '\n' ' ')"
row dev_dri "${dri:-none}"
va_out="$(timeout 10 vainfo 2>&1 || true)"
if echo "$va_out" | grep -q 'VAProfile'; then
  row vaapi true
  row vaapi_h264_encode "$(echo "$va_out" | grep -c 'VAProfileH264.*VAEntrypointEncSlice')"
else
  row vaapi "false ($(echo "$va_out" | grep -iE 'error|failed|no such' | head -1 | cut -c1-120))"
fi

kill "$xvfb_pid" 2>/dev/null
rm -rf "$work"
