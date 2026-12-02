#!/bin/bash
# CI only: every folder up a file's real path is root's and writable by no one else, as the agent runtime's
# requireRootOwnedStages demands of a sandbox stage (the installed mount launcher). Prints each folder.
#   root-path.sh <file>     exit 0: all root's alone; 1: the first that isn't is named
set -u
d=$(dirname "$(readlink -f "$1")")
while :; do
  s=$(stat -c '%U %a' "$d")
  echo "mount path: $d $s"
  { [ "${s%% *}" = root ] && [ $(( 0${s##* } & 022 )) = 0 ]; } || { echo "not root's alone: $d ($s)"; exit 1; }
  [ "$d" = / ] && break
  d=$(dirname "$d")
done
exit 0
