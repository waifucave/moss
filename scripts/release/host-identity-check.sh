#!/usr/bin/env bash
# The shell twin of host-identity-check.ts, for a container with no bun (the Fedora rpm step): start each installed executable as the unit
# does (`<exe> --moss-program=host`) and compare its /proc/<pid>/exe with the file by device and inode. Prints one line per executable
# (`<label>: …: yes|no (…)`) and exits 1 on any no. The identity is the file's from the exec on, so it is polled fast and read before
# the exit is looked at (a host with no display ends a second later, which is not what is asked).
# Usage: host-identity-check.sh <label> <executable>...
set -u
label="$1"; shift
bad=0
for exe in "$@"; do
  "$exe" --moss-program=host --moss-headless --no-sandbox >/dev/null 2>&1 &
  pid=$!
  want=$(stat -c %d:%i "$exe")
  seen=none
  for _ in $(seq 1 200); do
    seen=$(stat -L -c %d:%i "/proc/$pid/exe" 2>/dev/null || echo none)
    [ "$seen" = "$want" ] && break
    sleep 0.05
  done
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  if [ "$seen" = "$want" ]; then
    echo "$label: the process started from the installed executable has the installed file identity: yes (exe -> $exe)"
  else
    echo "$label: the process started from the installed executable has the installed file identity: no ($exe: saw $seen, want $want)"
    bad=1
  fi
done
exit $bad
