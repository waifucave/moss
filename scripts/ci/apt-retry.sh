#!/usr/bin/env bash
# `apt-get update` / `apt-get install` on a runner, with apt's own retries (Acquire::Retries) and the whole call tried three times with a
# pause (a mirror that refuses a connection for a minute killed jobs with exit 100: "Failed to fetch … Connection failed"). One line says
# when a retry happened. Usage: scripts/ci/apt-retry.sh update -qq | install -y -qq <packages…>
set -u
verb="${1:?apt-retry: update or install}"
status=0
for try in 1 2 3; do
  sudo env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 "$@" && { [ "$try" -gt 1 ] && echo "apt-retry: apt-get $verb worked on try $try"; exit 0; }
  status=$?
  echo "apt-retry: apt-get $verb failed (exit $status) on try $try of 3"
  [ "$try" -lt 3 ] || break
  sleep $((try * 15))
  # A failed fetch may be a stale index: look again before installing again (never fatal here).
  [ "$verb" = install ] && sudo apt-get -o Acquire::Retries=3 update -qq >/dev/null 2>&1
done
exit "$status"
