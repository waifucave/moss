#!/usr/bin/env bash
# A person's first day on Linux, on a GitHub-hosted Ubuntu runner only (installer-smoke.yml's `first-day-linux`): a new user whose home is
# named in other letters, Japanese language, Tokyo time, fish as their shell; both debs installed; then first-day-walk.ts as that user.
# The debs removed and installed again (the person's data is still there), and once more with git taken off the computer.
#
#   bash scripts/release/first-day-linux.sh <folder with the debs> <version>
set -u
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "first-day: refusing to run: this installs packages and adds a user, and runs only on a GitHub-hosted runner"; exit 2
fi
dist="$(cd "${1:?folder}" && pwd)"; version="${2:?version}"
code="$dist/moss-code_${version}_amd64.deb"; moss="$dist/moss_${version}_amd64.deb"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
fails=0
ok() { echo "first-day: ok: $1"; }
bad() { echo "first-day: FAILED: $1"; fails=$((fails+1)); }

bash "$repo/scripts/ci/apt-retry.sh" update -qq >/dev/null 2>&1
bash "$repo/scripts/ci/apt-retry.sh" install -y -qq --no-install-recommends zsh fish locales dbus-user-session gnome-keyring xvfb xauth >/dev/null 2>&1
sudo locale-gen ja_JP.UTF-8 >/dev/null
[ "$(stat -c '%a' /opt)" = 777 ] && sudo chmod 755 /opt
install_both() { if sudo apt-get install -y -qq "$code" "$moss" >/tmp/first-day-install.log 2>&1; then ok "both debs install"; else bad "the debs don't install"; tail -20 /tmp/first-day-install.log; fi; }
install_both

# The walk and Bun where the new user can read them (the runner's own home is closed to other users).
sudo mkdir -p /srv/first-day && sudo cp -a "$repo/." /srv/first-day/repo && sudo cp "$(command -v bun)" /srv/first-day/bun && sudo chmod -R a+rX /srv/first-day

U=firstday; UH="/home/юлия-健太"
sudo useradd -m -d "$UH" -s /usr/bin/fish "$U"
UIDN="$(id -u "$U")"
sudo sed -i -E '/^[[:space:]]*(export[[:space:]]+)?XDG_(CONFIG_HOME|RUNTIME_DIR)=/d' /etc/environment
sudo loginctl enable-linger "$U"; sudo systemctl start "user@$UIDN.service"
for _ in $(seq 1 120); do sudo test -S "/run/user/$UIDN/bus" && break; sleep 0.5; done
asu() { sudo -u "$U" env -i HOME="$UH" USER="$U" LOGNAME="$U" SHELL=/usr/bin/fish PATH=/usr/local/bin:/usr/bin:/bin LANG=ja_JP.UTF-8 TZ=Asia/Tokyo \
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted XDG_RUNTIME_DIR="/run/user/$UIDN" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$UIDN/bus" DISPLAY=:99 "$@"; }
sudo mkdir -p /tmp/.X11-unix; sudo chmod 1777 /tmp/.X11-unix
sudo -u "$U" sh -c 'Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/dev/null 2>&1 &'
# The login keyring a desktop login leaves, unlocked with a throwaway password (never printed; a file only this user reads).
kpw="$(mktemp)"; chmod 600 "$kpw"; od -An -N16 -tx1 /dev/urandom | tr -d ' \n' > "$kpw"; sudo chown "$U" "$kpw"
trap 'sudo rm -f -- "$kpw"' EXIT
asu sh -c 'gnome-keyring-daemon --replace --daemonize --unlock --components=secrets < "$1" >/dev/null 2>&1' sh "$kpw"
sleep 2

stage() { # name
  echo "---- stage $1"
  ( cd /srv/first-day/repo && asu timeout 900 /srv/first-day/bun scripts/release/first-day-walk.ts --engine /opt/moss-code/resources/daemon/moss-core --stage "$1" --app /opt/moss-code/moss-code --app /opt/moss/moss-app ) || bad "the stage $1 failed"
}
stage first
if sudo apt-get remove -y -qq moss moss-code >/tmp/first-day-remove.log 2>&1; then ok "both debs are removed"; else bad "the debs don't remove"; tail -20 /tmp/first-day-remove.log; fi
sudo test -f "$UH/.moss/settings.json" && ok "the person's home stays after uninstalling" || bad "the person's home is gone after uninstalling"
install_both
stage again
# Git off this computer (this runner is thrown away).
for g in $(which -a git 2>/dev/null) /usr/bin/git /usr/local/bin/git; do [ -x "$g" ] && sudo mv "$g" "$g.off"; done
stage nogit

[ "$fails" = 0 ] && { echo "first-day: every stage passed"; exit 0; }
echo "first-day: $fails failure(s)"; exit 1
