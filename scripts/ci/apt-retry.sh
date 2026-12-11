#!/usr/bin/env bash
# `apt-get update` / `apt-get install` on a GitHub-hosted runner, with apt's own retries (Acquire::Retries) and the whole call tried three times with a
# pause (a mirror that refuses a connection for a minute killed jobs with exit 100: "Failed to fetch … Connection failed"). One line says
# when a retry happened. Usage: scripts/ci/apt-retry.sh update -qq | install -y -qq <packages…>
#
# An update on a hosted Ubuntu runner (not in a container) reads ONLY the Ubuntu archive sources: the image's own third-party sources (Microsoft's,
# Docker's, …) are not ours, and one of them answering 403 failed whole jobs. The sources are not moved or deleted: apt is pointed at a temporary
# folder that holds copies of the Ubuntu ones (scripts/ci/apt-ubuntu-sources.sh), so nothing on the runner changes and a later step sees the image as it was.
# A job that WANTS a third-party source does not use this script for its update. Off a hosted runner this script refuses (it uses sudo).
set -u
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "apt-retry: refused: this runs only on a GitHub-hosted runner (it uses sudo)"; exit 2
fi
verb="${1:?apt-retry: update or install}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "$(id -u)" = 0 ]; then SUDO=(); else SUDO=(sudo); fi
in_container() { [ -e /.dockerenv ] || [ -e /run/.containerenv ]; }

# The apt options that limit an update to the Ubuntu archive; empty in a container, off Ubuntu, or when no Ubuntu source is found (then apt is left as it is).
only=()
if ! in_container && [ -f /etc/os-release ] && grep -qx 'ID=ubuntu' /etc/os-release; then
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  if summary="$(bash "$here/apt-ubuntu-sources.sh" /etc/apt "$tmp")" && [ "${summary#kept 0,}" = "$summary" ]; then
    chmod -R a+rX "$tmp"
    only=(-o "Dir::Etc::sourcelist=$tmp/sources.list" -o "Dir::Etc::sourceparts=$tmp/sources.list.d")
    echo "apt-retry: updates read only the Ubuntu archive ($summary)"
  else
    echo "apt-retry: no Ubuntu archive source found in /etc/apt; apt is left as it is"
  fi
fi

apt() { "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 "$@"; }
status=0
for try in 1 2 3; do
  if [ "$verb" = update ]; then apt ${only[@]+"${only[@]}"} "$@"; else apt "$@"; fi && { [ "$try" -gt 1 ] && echo "apt-retry: apt-get $verb worked on try $try"; exit 0; }
  status=$?
  echo "apt-retry: apt-get $verb failed (exit $status) on try $try of 3"
  [ "$try" -lt 3 ] || break
  sleep $((try * 15))
  # A failed fetch may be a stale index: look again before installing again (never fatal here).
  [ "$verb" = install ] && apt ${only[@]+"${only[@]}"} update -qq >/dev/null 2>&1
done
exit "$status"
