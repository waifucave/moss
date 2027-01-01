#!/usr/bin/env bash
# The installers' smoke on a GitHub-hosted Linux runner, for the deb (the runner, Ubuntu) and for the rpm (a Fedora container on the
# runner; it has no bun, so this is bash). Both packages installed, each INSTALLED app started headless on a virtual display, the
# installed engine answering on its socket with its version read over it (`moss status`, the CLI's own door), the app quit, the
# engine stopped, both packages removed, and what is left PRINTED as facts (`leftover <what>: ...`). The packages job of ci.yml and
# build-packages.ts --check already cover the install, the files, the modes and the removal; this adds the start, the socket, the
# quit, the leftovers, an rpm on Fedora's own dnf and a throwaway HOME and MOSS_HOME.
#
# The engine is started by this script (`moss daemon run` on the throwaway MOSS_HOME): the apps' own start of the engine goes
# through the OS login item (a systemd --user unit of the real account, serving the default home), which a smoke does not register.
#
#   bash scripts/release/installer-smoke-linux.sh <deb|rpm> <folder with the packages> <version>
#   bash scripts/release/installer-smoke-linux.sh deb-login <folder with the packages> <version>
#
# `deb-login` is the login start's leg (Ubuntu, systemd as PID 1): a fresh user with lingering, both debs, each app started headless on
# that user's DEFAULT home as a person starts it (so the app registers the login item itself), then a login simulated by restarting the
# user's manager after each removal: with MOSS Code removed the engine starts and the host's unit names MOSS's host; with both removed
# the login start retires its own unit, exits 0, and nothing answers; MOSS Code installed again starts it again.
#
# Refuses to run anywhere but a GitHub-hosted runner (GITHUB_ACTIONS=true and RUNNER_ENVIRONMENT=github-hosted; a container is
# handed both with `docker run -e`): it installs and removes packages.
set -u
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "installer-smoke: refusing to run: this installs and removes packages, and runs only on a GitHub-hosted runner (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted)"
  exit 2
fi
kind="${1:-}"; dist="${2:-}"; version="${3:-}"
case "$kind" in deb|rpm|deb-login) ;; *) echo "usage: installer-smoke-linux.sh <deb|rpm|deb-login> <folder> <version>"; exit 2;; esac
[ -d "$dist" ] && [ -n "$version" ] || { echo "usage: installer-smoke-linux.sh <deb|rpm|deb-login> <folder> <version>"; exit 2; }
dist="$(cd "$dist" && pwd)"

fails=0
ok() { echo "installer-smoke: ok: $1"; }
bad() { echo "installer-smoke: FAILED: $1"; fails=$((fails+1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
leftover() { # what, then the lines
  local what="$1"; shift
  local text; text="$(printf '%s\n' "$@" | sed '/^$/d')"
  if [ -z "$text" ]; then echo "installer-smoke: leftover $what: (none)"; else echo "installer-smoke: leftover $what:"; printf '%s\n' "$text" | head -40 | sed 's/^/    /'; fi
}

# root in a container (then the apps run as an ordinary user); sudo on the runner (where the runner's own user runs them)
if [ "$(id -u)" = 0 ]; then
  as_root() { "$@"; }
  if ! id smoke >/dev/null 2>&1; then useradd -m smoke; fi
  as_user() { runuser -u smoke -- "$@"; }
else
  as_root() { sudo "$@"; }
  as_user() { "$@"; }
fi
SANDBOX=(); [ "${SMOKE_NO_SANDBOX:-}" = 1 ] && SANDBOX=(--no-sandbox)

if [ "$kind" = deb-login ]; then
  exec bash "$(dirname "$0")/installer-smoke-login.sh" "$dist" "$version"
fi

if [ "$kind" = deb ]; then
  arch=amd64; [ "$(uname -m)" = aarch64 ] && arch=arm64
  code="$dist/moss-code_${version}_${arch}.deb"; moss="$dist/moss_${version}_${arch}.deb"
else
  arch="$(uname -m)"
  code="$dist/moss-code-${version}.${arch}.rpm"; moss="$dist/moss-${version}.${arch}.rpm"
fi
[ -f "$code" ] && [ -f "$moss" ] || { echo "installer-smoke: the packages are not in $dist"; ls "$dist"; exit 1; }

# ---- the machine, before: what is on it that is ours (a disposable runner; nothing should be)
before="$( { find /opt /usr/bin /usr/share /etc -xdev -iname '*moss*' 2>/dev/null; } | sort)"
[ -z "$before" ] && ok "nothing of ours is on this machine before the install" || { echo "installer-smoke: before the install (unexpected):"; echo "$before" | head -20; }

# ---- the install: both packages, as a person's package manager does it
if [ "$kind" = deb ]; then
  # GitHub's runner leaves /opt writable by everyone (777), which no packaged system has: the launcher's path check refuses it.
  [ "$(stat -c '%a' /opt)" = 777 ] && as_root chmod 755 /opt
  # On the hosted runner the update reads only the Ubuntu archive (the helper asks for sudo itself and leaves a container as it is).
  bash "$(cd "$(dirname "$0")" && pwd)/../ci/apt-retry.sh" update -qq >/dev/null 2>&1
  # The dependencies are fetched with a retry, then the packages are installed exactly once (a postinst that fails once and passes on a second try is the defect this exists to catch).
  for try in 1 2 3; do as_root apt-get install -y -qq --download-only "$code" "$moss" >/tmp/smoke-fetch.log 2>&1 && break; sleep 5; done
  as_root apt-get install -y -qq "$code" "$moss" >/tmp/smoke-install.log 2>&1; rc=$?
  tail -3 /tmp/smoke-install.log
  as_root apt-get install -y -qq --no-install-recommends xvfb xauth procps >/dev/null 2>&1
else
  as_root dnf install -y -q "$code" "$moss" >/tmp/smoke-install.log 2>&1; rc=$?
  tail -5 /tmp/smoke-install.log
  as_root dnf install -y -q xorg-x11-server-Xvfb xauth procps-ng findutils >/dev/null 2>&1
fi
[ "$rc" = 0 ] && ok "$kind: both packages install (${code##*/}, ${moss##*/})" || { bad "$kind: the install failed (exit $rc)"; exit 1; }
check "MOSS Code's app and MOSS's app are installed" '[ -x /opt/moss-code/moss-code ] && [ -x /opt/moss/moss-app ]'

# ---- the screen helper, installed (x64 packages carry it; the arm64 ones do not yet)
if [ "$(uname -m)" = x86_64 ]; then
  for app in moss-code moss; do
    d="/opt/$app/resources/daemon"
    check "$app: moss-screen is installed, executable and root's, with its notices beside it" '[ -x "$d/moss-screen" ] && [ "$(stat -c %U "$d/moss-screen")" = root ] && [ -f "$d/moss-screen-THIRD-PARTY-NOTICES.txt" ]'
    echo "installer-smoke: [screen] installed $d/moss-screen: $(stat -c '%a %U %G' "$d/moss-screen" 2>&1), notices $(stat -c '%a %U %G' "$d/moss-screen-THIRD-PARTY-NOTICES.txt" 2>&1)"
    # The desktop entry the Wayland portal names MOSS Screen from (one file for both apps, written by the packages' scripts): hidden, named, and its Exec is an installed helper.
    e=/usr/share/applications/com.waifucave.moss.screen.desktop
    check "$app: the desktop entry $e is NoDisplay=true, named MOSS Screen, and runs an installed moss-screen" 'grep -qx "NoDisplay=true" "$e" && grep -qx "Name=MOSS Screen" "$e" && [ -x "$(sed -n "s/^Exec=//p" "$e")" ] && [ "$(basename "$(sed -n "s/^Exec=//p" "$e")")" = moss-screen ]'
    echo "installer-smoke: [screen] desktop entry $e ($app installed): $(grep -x 'Exec=.*' "$e" 2>&1), $(grep -x 'NoDisplay=.*' "$e" 2>&1), $(stat -c '%a %U %G' "$e" 2>&1)"
  done
else
  echo "installer-smoke: [screen] not asked for on $(uname -m): the arm64 packages carry no screen helper yet"
fi

# ---- the throwaway HOME and MOSS_HOME
H="$(mktemp -d)"; chmod 755 "$H"; [ "$(id -u)" = 0 ] && chown smoke "$H"
export_env=(HOME="$H" MOSS_HOME="$H/.moss" MOSS_NO_AUTOLAUNCH=1 DISPLAY=:99 XDG_RUNTIME_DIR="$H/run")
# A container has no running systemd, so `systemd-creds` (Fedora's is new enough to be tried) cannot seal the secrets file's key there and the CLI
# finds no token. In the container only, the command is absent from the engine's and the CLI's PATH, as on a computer without it: the key file is used.
if [ "${SMOKE_NO_SANDBOX:-}" = 1 ]; then
  mkdir -p "$H/bin"; printf '#!/bin/sh\nexit 1\n' > "$H/bin/systemd-creds"; chmod 755 "$H/bin/systemd-creds"; [ "$(id -u)" = 0 ] && chown -R smoke "$H/bin"
  export_env+=(PATH="$H/bin:$PATH")
  echo "installer-smoke: the container has no systemd running: systemd-creds answers 'no' for the engine and the CLI (the key file is used)"
fi
as_user mkdir -p "$H/run"; chmod 700 "$H/run"
echo "installer-smoke: the throwaway home is $H"
# A process of the smoke's own, its pid written by itself before it execs, so only that pid is ever signalled.
spawn() { # name command...
  local name="$1"; shift
  as_user env "${export_env[@]}" sh -c 'echo $$ > "$1"; shift; exec "$@"' sh "$H/$name.pid" "$@" >"$H/$name.out" 2>&1 &
  for _ in $(seq 1 50); do [ -s "$H/$name.pid" ] && break; sleep 0.1; done
}
pid_of() { cat "$H/$1.pid" 2>/dev/null; }
alive() { local p; p="$(pid_of "$1")"; [ -n "$p" ] && kill -0 "$p" 2>/dev/null; }
end() { # name: ends the process, politely first
  local p; p="$(pid_of "$1")"; [ -n "$p" ] || return 0
  kill "$p" 2>/dev/null; for _ in $(seq 1 30); do kill -0 "$p" 2>/dev/null || return 0; sleep 0.5; done
  kill -9 "$p" 2>/dev/null; sleep 1
}
status_line() { as_user env "${export_env[@]}" moss status >"$H/status.last" 2>&1; sed 's/\x1b\[[0-9;]*m//g' "$H/status.last" | grep -m1 'moss-core v'; }

as_root mkdir -p /tmp/.X11-unix; as_root chmod 1777 /tmp/.X11-unix
spawn xvfb Xvfb :99 -screen 0 1280x800x24 -nolisten tcp
for _ in $(seq 1 50); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.2; done
check "the virtual display is up" '[ -S /tmp/.X11-unix/X99 ]'

# ---- the engine of the install, and its answer over its socket
# A fresh home: no settings, no default model. `moss status` has to answer on it.
spawn engine moss daemon run
said=""; for _ in $(seq 1 90); do said="$(status_line)"; [ -n "$said" ] && break; alive engine || break; sleep 1; done
[ -n "$said" ] || { echo "installer-smoke: the last \`moss status\` said: $(head -c 600 "$H/status.last")"; echo "installer-smoke: \`moss autostart status --json\`: $(as_user env "${export_env[@]}" moss autostart status --json 2>&1 | head -c 300)"; echo "installer-smoke: the engine's output:"; tail -30 "$H/engine.out"; }
check "the installed engine answers on its socket ($said)" '[ -n "$said" ]'
got="$(printf '%s' "$said" | sed -n 's/.*moss-core v\([^ ]*\) up.*/\1/p')"
check "the version read over the socket is $version (read: ${got:-none})" '[ "$got" = "$version" ]'
check "the socket is in the throwaway home" '[ -S "$H/.moss/run/core.sock" ]'

# ---- each installed app, started headless, alive with the engine up, then quit
for app in moss-code:/opt/moss-code/moss-code moss:/opt/moss/moss-app; do
  name="${app%%:*}"; exe="${app#*:}"
  spawn "$name" "$exe" --moss-headless "${SANDBOX[@]}"
  sleep 15
  alive "$name" || { echo "installer-smoke: $name's output:"; tail -30 "$H/$name.out"; }
  check "$name started headless is still running after 15 s" "alive $name"
  again="$(status_line | sed -n 's/.*moss-core v\([^ ]*\) up.*/\1/p')"
  check "the engine still answers with $name up (version ${again:-none})" '[ "$again" = "$version" ]'
  for log in app.log moss-app.log; do [ -f "$H/.moss/logs/$log" ] && { echo "installer-smoke: $name's $log, last lines:"; tail -12 "$H/.moss/logs/$log" | sed 's/^/    /'; }; done
  as_user env "${export_env[@]}" timeout 30 "$exe" --moss-headless "${SANDBOX[@]}" --quit >/dev/null 2>&1
  for _ in $(seq 1 20); do alive "$name" || break; sleep 1; done
  if alive "$name"; then end "$name"; check "$name quit (ended after --quit did not end it)" '! alive '"$name"; else ok "$name quit (by --quit)"; fi
done

# ---- the engine and the display stopped; both packages removed one at a time (MOSS first: MOSS Code stays working)
# The screen helper's desktop entry through the removals (x64): with MOSS gone it names MOSS Code's helper, with both gone it is gone.
screen_entry=/usr/share/applications/com.waifucave.moss.screen.desktop
entry_after_moss() { [ "$(uname -m)" = x86_64 ] || return 0; check "the desktop entry names MOSS Code's moss-screen once MOSS is removed" '[ "$(sed -n "s/^Exec=//p" "$screen_entry")" = /opt/moss-code/resources/daemon/moss-screen ]'; echo "installer-smoke: [screen] desktop entry $screen_entry (MOSS removed): $(grep -x 'Exec=.*' "$screen_entry" 2>&1)"; }
entry_after_all() { [ "$(uname -m)" = x86_64 ] || return 0; check "the desktop entry is removed with the last package" '[ ! -e "$screen_entry" ]'; echo "installer-smoke: [screen] desktop entry $screen_entry (both removed): $([ -e "$screen_entry" ] && echo present || echo gone)"; }
end engine; check "the engine is stopped" '! alive engine'
end xvfb
if [ "$kind" = deb ]; then
  as_root apt-get remove -y -qq moss >/dev/null 2>&1; rc1=$?
  check "moss (MOSS) is removed" '[ "$rc1" = 0 ] && ! dpkg -l moss 2>/dev/null | grep -q "^ii" && [ ! -e /opt/moss/moss-app ]'
  check "moss-code's engine still answers --version after MOSS is gone" '[ "$(as_user env HOME="$H" MOSS_HOME="$(mktemp -d)" moss --version)" = "moss $version" ]'
  entry_after_moss
  as_root apt-get remove -y -qq moss-code >/dev/null 2>&1; rc2=$?
  check "moss-code is removed" '[ "$rc2" = 0 ] && ! dpkg -l moss-code 2>/dev/null | grep -q "^ii" && [ ! -e /opt/moss-code/moss-code ]'
  entry_after_all
else
  as_root rpm -e moss; rc1=$?
  check "moss (MOSS) is removed" '[ "$rc1" = 0 ] && ! rpm -q moss >/dev/null 2>&1 && [ ! -e /opt/moss/moss-app ]'
  check "moss-code's engine still answers --version after MOSS is gone" '[ "$(as_user env HOME="$H" MOSS_HOME="$(mktemp -d)" moss --version)" = "moss $version" ]'
  entry_after_moss
  as_root rpm -e moss-code; rc2=$?
  check "moss-code is removed" '[ "$rc2" = 0 ] && ! rpm -q moss-code >/dev/null 2>&1 && [ ! -e /opt/moss-code/moss-code ]'
  entry_after_all
fi
check "neither app's folder is left in /opt" '[ ! -e /opt/moss ] && [ ! -e /opt/moss-code ]'

# ---- what is left (facts; a disposable runner, and nothing here fails the smoke)
leftover "files named for us under /opt, /usr, /etc, /var, /lib" "$(find /opt /usr /etc /var /lib -xdev -iname '*moss*' 2>/dev/null | sort)"
if [ "$kind" = deb ]; then leftover "dpkg's records" "$(dpkg -l 2>/dev/null | awk '$2 ~ /moss/ {print $1, $2, $3}')"; else leftover "rpm's records" "$(rpm -qa 2>/dev/null | grep -i moss)"; fi
leftover "AppArmor profiles loaded" "$(as_root aa-status 2>/dev/null | grep -i moss)"
leftover "autostart entries (/etc/xdg/autostart)" "$(find /etc/xdg/autostart -iname '*moss*' 2>/dev/null)"
leftover "systemd units (system)" "$(find /etc/systemd /usr/lib/systemd /lib/systemd -iname '*moss*' 2>/dev/null)"
leftover "systemd units (this user's)" "$(as_user env "${export_env[@]}" systemctl --user list-unit-files 2>/dev/null | grep -i moss)"
leftover "cron entries" "$(as_root sh -c 'ls /etc/cron* 2>/dev/null | grep -i moss; crontab -l 2>/dev/null | grep -i moss')"
leftover "mounts" "$(grep -i moss /proc/mounts 2>/dev/null)"
leftover "processes still running" "$(ps -eo pid,comm 2>/dev/null | awk '$2 ~ /moss/')"
leftover "the throwaway home's top level (what the apps and the engine wrote outside nothing else)" "$(find "$H" -maxdepth 2 ! -name '*.pid' ! -name '*.out' 2>/dev/null | sed "s|^$H|\$HOME|" | sort)"

[ "$fails" = 0 ] && { echo "installer-smoke: $kind: all checks passed"; exit 0; }
echo "installer-smoke: $kind: $fails check(s) failed"
exit 1
