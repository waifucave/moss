#!/usr/bin/env bash
# Runs inside dbus-run-session (see wayland.sh). Starts the stack, runs the portal client, stops what it started.
set -u
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2"; }
here="$(cd "$(dirname "$0")" && pwd)"
base="$SCREEN_BASE"
pids=()
start() { # name, command...
  local name="$1"; shift
  "$@" >"$base/$name.log" 2>&1 &
  pids+=($!)
}
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done; }
trap cleanup EXIT
waitfor() { # path, seconds
  for _ in $(seq 1 $(($2 * 10))); do [ -e "$1" ] && return 0; sleep 0.1; done
  return 1
}
diag() {
  echo '--- wayland globals'
  wayland-info 2>/dev/null | grep -E 'interface' | grep -E 'screencopy|image_copy|image_capture|wl_shm|dmabuf|wl_output' | cut -c1-120
  echo '--- outputs'
  swaymsg -s "$sock" -t get_outputs 2>/dev/null | grep -E '"name"|"active"|"dpms"|"power"|"width"|"height"|"make"' | head -12
  echo "--- XDG_CURRENT_DESKTOP=$XDG_CURRENT_DESKTOP"
  ls "$XDG_CONFIG_HOME/xdg-desktop-portal-wlr" "$XDG_CONFIG_HOME/xdg-desktop-portal" 2>&1 | head
  echo '--- sway log (screencopy, shm, errors)'
  grep -iE 'screencopy|shm|copy|ERROR' "$base/sway.log" | grep -v 'Found config' | sort | uniq -c | head -15 | cut -c1-200
}
tails() { for n in pipewire wireplumber xdpw portal; do echo "--- $n.log (last lines)"; tail -n 60 "$base/$n.log" 2>/dev/null | cut -c1-200; done; }

start pipewire pipewire
waitfor "$XDG_RUNTIME_DIR/pipewire-0" 10 && row pipewire_up true || row pipewire_up false
start wireplumber wireplumber

export WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman
start sway sway -d -c "$base/config/sway/config"
if waitfor "$XDG_RUNTIME_DIR/wayland-1" 15; then
  export WAYLAND_DISPLAY=wayland-1
  row sway_headless true
else
  row sway_headless "false (can't run: no wayland socket)"
  tails
  row portal_screencast "false (can't run: sway did not start)"
  exit 0
fi
sock="$(ls "$XDG_RUNTIME_DIR"/sway-ipc.*.sock 2>/dev/null | head -1)"

# Something changing on the output, so the compositor has damage to report.
(
  i=0
  while true; do
    i=$(( (i + 37) % 256 ))
    swaymsg -s "$sock" output HEADLESS-1 bg "$(printf '#%02x%02x%02x' $i $(( (i * 3) % 256 )) $(( 255 - i )))" solid_color >/dev/null 2>&1
    sleep 0.5
  done
) &
painter=$!
pids+=($painter)

if swaymsg -s "$sock" -t get_outputs 2>/dev/null | grep -q '"name": "HEADLESS-1"'; then row sway_output_headless1 true; else row sway_output_headless1 false; fi
swaymsg -s "$sock" output HEADLESS-1 bg '#223344' solid_color >/dev/null 2>&1 && row sway_ipc true || row sway_ipc false
swaymsg -s "$sock" output HEADLESS-1 enable >/dev/null 2>&1; swaymsg -s "$sock" output HEADLESS-1 dpms on >/dev/null 2>&1
sleep 3

xdpw=/usr/libexec/xdg-desktop-portal-wlr
[ -x "$xdpw" ] || xdpw="$(dpkg -L xdg-desktop-portal-wlr | grep -E 'xdg-desktop-portal-wlr$' | grep -v share | head -1)"
start xdpw "$xdpw" -l TRACE -c "$base/xdpw.conf"
sleep 1
portal=/usr/libexec/xdg-desktop-portal
[ -x "$portal" ] || portal="$(dpkg -L xdg-desktop-portal | grep -E 'bin/xdg-desktop-portal$|libexec/xdg-desktop-portal$' | head -1)"
start portal "$portal" -r -v
swaymsg -s "$sock" output HEADLESS-1 enable >/dev/null 2>&1; swaymsg -s "$sock" output HEADLESS-1 dpms on >/dev/null 2>&1
sleep 3

diag
timeout 120 python3 "$here/portal_probe.py" || row portal_screencast "false (can't run: client exited $?)"
diag
tails
