#!/usr/bin/env bash
# Wayland ScreenCast rows: a headless Sway, xdg-desktop-portal-wlr in its chooser_type=none mode
# (no dialog by its own design), the portal frontend, PipeWire. Everything runs under a private
# XDG_RUNTIME_DIR and a private D-Bus session. Hosted runners only.
set -u
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2"; }
if [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ]; then
  echo "refusing: this script installs packages and runs only on a github-hosted runner" >&2
  exit 2
fi
here="$(cd "$(dirname "$0")" && pwd)"
sudo apt-get update -qq >/dev/null 2>&1
if sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sway xdg-desktop-portal xdg-desktop-portal-wlr \
    pipewire wireplumber dbus-daemon python3-gi gir1.2-glib-2.0 \
    wayland-utils gstreamer1.0-pipewire gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good >/dev/null 2>&1; then
  row wayland_apt true
else
  row portal_screencast "false (can't run: apt install failed)"
  exit 0
fi
base="${RUNNER_TEMP:-/tmp}/screen-wayland"
rm -rf "$base"
mkdir -p "$base/run" "$base/config/xdg-desktop-portal" "$base/config/sway" "$base/frames"
chmod 700 "$base/run"
export XDG_RUNTIME_DIR="$base/run"
export XDG_CONFIG_HOME="$base/config"
export XDG_CURRENT_DESKTOP=sway
export XDG_SESSION_TYPE=wayland
export SCREEN_BASE="$base"
printf '[preferred]\ndefault=wlr\n' > "$base/config/xdg-desktop-portal/portals.conf"
printf 'output HEADLESS-1 resolution 1280x720\nset $mod Mod4\n' > "$base/config/sway/config"
mkdir -p "$base/config/xdg-desktop-portal-wlr"
printf '[screencast]\nchooser_type=none\noutput_name=HEADLESS-1\nmax_fps=30\n' > "$base/config/xdg-desktop-portal-wlr/config"
printf '[screencast]\nchooser_type=none\noutput_name=HEADLESS-1\nmax_fps=30\n' > "$base/xdpw.conf"
exec dbus-run-session -- bash "$here/wayland-session.sh"
