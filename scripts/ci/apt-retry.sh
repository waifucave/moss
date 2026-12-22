#!/usr/bin/env bash
# `apt-get update` / `apt-get install` on a GitHub-hosted runner, with apt's own retries (Acquire::Retries) and the whole call tried three times with a
# pause (a mirror that refuses a connection for a minute killed jobs with exit 100: "Failed to fetch … Connection failed"). One line says
# when a retry happened. Usage: scripts/ci/apt-retry.sh update -qq | install -y -qq <packages…>
#
# An update on a hosted Ubuntu runner (not in a container) first sets aside every apt source that is not the Ubuntu archive (see set_aside below; the
# filter is scripts/ci/apt-ubuntu-sources.sh), then runs the stock apt-get, so update and install see the same sources.
# A job that WANTS a third-party source does not use this script for its update. Off a hosted runner this script refuses (it uses sudo).
set -u
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "apt-retry: refused: this runs only on a GitHub-hosted runner (it uses sudo)"; exit 2
fi
verb="${1:?apt-retry: update or install}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "$(id -u)" = 0 ]; then SUDO=(); else SUDO=(sudo); fi
in_container() { [ -e /.dockerenv ] || [ -e /run/.containerenv ]; }

# Sets the sources that are not the Ubuntu archive aside, once, for the rest of the job (the runner is thrown away after it, so nothing is restored): the
# image's own third-party sources (Microsoft's, Docker's, …) are not ours, and one of them answering 403 or "no longer signed" failed whole jobs. A file with
# no Ubuntu entry is moved to a backup folder; a file with some is rewritten with only those. Update and install then read the same, stock sources.
# Nothing is touched in a container or off Ubuntu. A hosted Ubuntu machine with no Ubuntu source at all is broken (run 50957836140: the job went on
# without its packages and every sandbox test failed): the step ends there, with one line that says so.
entries() { grep -Evc '^[[:space:]]*(#|$)' "$1" || true; }
set_aside() {
  in_container && return 0
  [ -f /etc/os-release ] && grep -qx 'ID=ubuntu' /etc/os-release || return 0
  local tmp summary f name moved=""
  tmp="$(mktemp -d)"
  if ! summary="$(bash "$here/apt-ubuntu-sources.sh" /etc/apt "$tmp")" || [ "${summary#kept 0,}" != "$summary" ]; then
    rm -rf "$tmp"
    echo "::error::apt-retry: this machine came up with no Ubuntu package source in /etc/apt (its source files: $(ls /etc/apt/sources.list /etc/apt/sources.list.d 2>/dev/null | tr '\n' ' ')): nothing can be installed on it, run the job again"
    exit 1
  fi
  local backup=/var/tmp/apt-sources-set-aside
  "${SUDO[@]}" mkdir -p "$backup"
  for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
    [ -f "$f" ] || continue
    name="${f#/etc/apt/}"; name="${name//\//_}"
    local kept="$tmp/${f#/etc/apt/}"
    if [ "$f" != /etc/apt/sources.list ] && [ ! -s "$kept" ]; then
      "${SUDO[@]}" mv "$f" "$backup/$name"; moved="$moved ${f##*/}"
    elif [ "$(entries "$f")" != "$(entries "$kept")" ]; then
      "${SUDO[@]}" cp "$f" "$backup/$name"; "${SUDO[@]}" cp "$kept" "$f"; moved="$moved ${f##*/}(part)"
    fi
  done
  rm -rf "$tmp"
  [ -z "$moved" ] || echo "apt-retry: sources that are not the Ubuntu archive are set aside:$moved ($summary)"
}
# After an update on Ubuntu the Ubuntu indexes must be there; if not, say so plainly instead of an install's "no installation candidate". apt names a list file after
# its source: <host>_ubuntu_dists_<suite>_InRelease for archive.ubuntu.com or an azure mirror, ports.ubuntu.com_ubuntu-ports_dists_<suite>_InRelease on arm, and _etc_apt_apt-mirrors.txt_dists_<suite>_InRelease
# for the images' mirror list (mirror+file:/etc/apt/apt-mirrors.txt).
ubuntu_index_in() { # <lists folder>
  [ -n "$(find "$1" -maxdepth 1 -size +0 \( -name '*ubuntu_dists_*InRelease' -o -name '*ubuntu_dists_*_Release' -o -name '*ubuntu-ports_dists_*InRelease' -o -name '*ubuntu-ports_dists_*_Release' -o -name '_etc_apt_apt-mirrors.txt_dists_*InRelease' -o -name '_etc_apt_apt-mirrors.txt_dists_*_Release' \) 2>/dev/null | head -1)" ]
}
ubuntu_lists_ok() {
  in_container && return 0
  [ -f /etc/os-release ] && grep -qx 'ID=ubuntu' /etc/os-release || return 0
  ubuntu_index_in /var/lib/apt/lists
}
# The images give apt 600 s before it leaves a mirror that sends nothing (and one retry): 30 s here.
apt() { "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 "$@"; }
# What an install needs is fetched first, side by side and past a slow mirror (apt-fetch.sh); what that leaves, apt fetches as always.
prefetch() {
  in_container && return 0
  [ -f /etc/os-release ] && grep -qx 'ID=ubuntu' /etc/os-release || return 0
  apt -o Acquire::ForceHash=SHA256 --print-uris "$@" 2>/dev/null | bash "$here/apt-fetch.sh" /etc/apt/apt-mirrors.txt /var/cache/apt/archives || true
}
# apt's own output is kept and its last lines printed when a try fails (the retry's quiet flag hid the cause once).
run() { local log rc; log="$(mktemp)"; apt "$@" >"$log" 2>&1; rc=$?; cat "$log"; [ "$rc" = 0 ] || { echo "apt-retry: apt-get $verb output, last 20 lines:"; tail -20 "$log"; }; rm -f "$log"; return "$rc"; }
[ "$verb" = update ] && set_aside
[ "$verb" = install ] && prefetch "$@"
status=0
for try in 1 2 3; do
  run "$@" && { [ "$verb" = update ] && ! ubuntu_lists_ok && { echo "::error::apt-retry: apt update finished but no Ubuntu package index is in /var/lib/apt/lists"; exit 1; }; [ "$try" -gt 1 ] && echo "apt-retry: apt-get $verb worked on try $try"; exit 0; }
  status=$?
  echo "apt-retry: apt-get $verb failed (exit $status) on try $try of 3"
  [ "$try" -lt 3 ] || break
  sleep $((try * 15))
  # A failed fetch may be a stale index: look again before installing again (never fatal here).
  if [ "$verb" = install ]; then set_aside; apt update -qq >/dev/null 2>&1; fi
done
exit "$status"
