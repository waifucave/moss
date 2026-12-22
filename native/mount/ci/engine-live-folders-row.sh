#!/bin/bash
# CI only, inside a VM, as an ordinary user with no sudo (changes nothing outside its own throwaway home): the engine of
# the installed package, placed under a home as the app places it at each start (`moss-core engine install --app`), then
# started from that copy, says this computer can give a bot the folders of the person's other computers: it found the
# launcher the package installed and accepted it. Prints "[engine] key=value" lines and ends with result=ok or FAILED.
#   engine-live-folders-row.sh <installed app folder, e.g. /opt/moss-code>
set -u
APP="$1"
say() { printf '[engine] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-600)"; }
bad=0; fail() { say failed "$1"; bad=1; }
# On the disk, where a home is: /tmp is memory on Fedora, and the engine with its plugins is over 1 GB.
mh="$(mktemp -d -p "$HOME" .moss-row.XXXXXX)"; trap 'rm -rf "$mh"' EXIT
say whoami "$(id -un) uid=$(id -u) app=$APP real=$(readlink -f "$APP")"
say version "$(HOME="$mh" MOSS_HOME="$mh/h" "$APP/resources/daemon/moss-core" --version 2>&1 | head -1)"
placed="$(HOME="$mh" MOSS_HOME="$mh/h" "$APP/resources/daemon/moss-core" engine install --app "$APP" 2>&1 | tail -1)"
say homeEngine "$placed"
say room "home copy $(du -sm "$mh" | cut -f1) MB on $(df -hP "$mh" | awk 'NR==2 {print $1", "$4" left of "$2}'); /tmp $(df -hP /tmp | awk 'NR==2 {print $1", "$4" left of "$2}')"
bin="$(printf '%s' "$placed" | sed -n 's/.*"binary":"\([^"]*\)".*/\1/p')"
[ "$bin" = "$mh/h/bin/daemon/moss-core" ] || fail "the engine wasn't placed under the home: $placed"
st="$(HOME="$mh" MOSS_HOME="$mh/h" "$bin" sandbox status 2>&1)"
say liveFolders "$(printf '%s\n' "$st" | grep '^sandbox: liveFolders:' | head -1)"
printf '%s\n' "$st" | grep -qx 'sandbox: liveFolders: available' || fail "the engine started from its copy under the home can't give live folders: $(printf '%s\n' "$st" | tail -4)"
say result "$([ "$bad" = 0 ] && echo ok || echo FAILED)"
exit "$bad"
