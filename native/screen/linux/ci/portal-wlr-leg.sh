#!/usr/bin/env bash
# CI only, optional (.github/workflows/spike-screen.yml, "screen helper wayland", continue-on-error): the helper against the real
# xdg-desktop-portal with portal-wlr on a headless Sway, all under a private XDG_RUNTIME_DIR and session bus. portal-wlr is configured
# with chooser_type=none, its own documented mode for a single output; nothing answers a dialog. The rows are printed, never counted.
# Renderer pixman first, then one try of gles2.
#   portal-wlr-leg.sh <target/release> session   (inside dbus-run-session; the outer call sets up)
#   portal-wlr-leg.sh <target/release>
set -u
if [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "refusing: this runs only on a github-hosted runner" >&2
  exit 2
fi
bin="$1"
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2 (portal-wlr on a headless Sway: printed, never counted)"; }
here="$(cd "$(dirname "$0")" && pwd)"

if [ "${2:-}" != session ]; then
  base="$RUNNER_TEMP/wlr-leg"
  rm -rf "$base"
  mkdir -p "$base/run" "$base/config/xdg-desktop-portal" "$base/config/sway" "$base/config/xdg-desktop-portal-wlr"
  chmod 700 "$base/run"
  printf '[preferred]\ndefault=wlr\n' > "$base/config/xdg-desktop-portal/portals.conf"
  printf 'output HEADLESS-1 resolution 1280x720\n' > "$base/config/sway/config"
  printf '[screencast]\nchooser_type=none\noutput_name=HEADLESS-1\nmax_fps=30\n' > "$base/config/xdg-desktop-portal-wlr/config"
  for renderer in pixman gles2; do
    rm -rf "$base/run"/*
    if XDG_RUNTIME_DIR="$base/run" XDG_CONFIG_HOME="$base/config" XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WLR_RENDERER="$renderer" WLR_BASE="$base" \
      timeout 240 dbus-run-session -- bash "$here/portal-wlr-leg.sh" "$bin" session; then
      row wlr_leg_renderer "$renderer"
      exit 0
    fi
    row "wlr_leg_${renderer}" "no picture"
  done
  exit 1
fi

base="$WLR_BASE"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done; }
trap cleanup EXIT
waitfor() { for _ in $(seq 1 $(($2 * 10))); do [ -e "$1" ] && return 0; sleep 0.1; done; return 1; }
pipewire >"$base/pipewire.log" 2>&1 & pids+=($!)
waitfor "$XDG_RUNTIME_DIR/pipewire-0" 10 || { row wlr_pipewire false; exit 1; }
wireplumber >"$base/wireplumber.log" 2>&1 & pids+=($!)
WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c "$base/config/sway/config" >"$base/sway.log" 2>&1 & pids+=($!)
waitfor "$XDG_RUNTIME_DIR/wayland-1" 15 || { row wlr_sway false; tail -n 20 "$base/sway.log"; exit 1; }
export WAYLAND_DISPLAY=wayland-1
sock="$(ls "$XDG_RUNTIME_DIR"/sway-ipc.*.sock 2>/dev/null | head -1)"
( i=0; while true; do i=$(( (i + 37) % 256 )); swaymsg -s "$sock" output HEADLESS-1 bg "$(printf '#%02x%02x%02x' $i 80 $(( 255 - i )))" solid_color >/dev/null 2>&1; sleep 0.3; done ) &
pids+=($!)
xdpw=/usr/libexec/xdg-desktop-portal-wlr
"$xdpw" -c "$base/config/xdg-desktop-portal-wlr/config" >"$base/xdpw.log" 2>&1 & pids+=($!)
sleep 1
/usr/libexec/xdg-desktop-portal -r >"$base/portal.log" 2>&1 & pids+=($!)
sleep 3
out="$("$bin/wayland-harness" "$bin/moss-screen" "$bin/standin-portal" /bin/false wlr 2>&1)"
echo "$out" | grep -E '^\[screen\]|moss-screen diag'
echo "$out" | grep -q 'wlr_started=true'
