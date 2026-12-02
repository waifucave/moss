#!/bin/bash
# packages · linux, stock Ubuntu (the restriction on): the INSTALLED mount launcher, as the runner's own ordinary user.
#   installed-check.sh <installed moss-mount>
# 1. From its installed path it makes its namespace and mounts (a command inside bubblewrap sees the mount, by type and
#    source); 2. a copy of the same file anywhere else is refused the namespace (its AppArmor entry names one path).
set -u
MM="$1"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT; mkdir -p "$work/home/Mini"
token="$(openssl rand -hex 32)"
status=0
try() { # <launcher>
  rm -f "$work/s.sock"
  printf '%s\n' "$token" | python3 "$here/mini-holder.py" "$work/s.sock" > "$work/holder.log" 2>&1 &
  local h=$!
  for _ in $(seq 1 100); do [ -S "$work/s.sock" ] && break; sleep 0.05; done
  printf '%s\n' "$token" | timeout -k 5 30 "$1" --socket "$work/s.sock" --mount "$work/home/Mini" -- /usr/bin/bwrap --die-with-parent --unshare-pid --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c "grep -c ' - fuse.host-mount host-mount:mini-mount-0001 ' /proc/self/mountinfo" > "$work/out.txt" 2>&1
  local rc=$?
  kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
  echo "$rc"
}
rc=$(try "$MM")
echo "installed-mount: from $MM: rc=$rc, $(tr '\n' ' ' < "$work/out.txt")"
[ "$rc" = 0 ] && [ "$(head -1 "$work/out.txt")" = 1 ] || { echo "::error::the installed launcher did not mount"; status=1; }
cp "$MM" "$work/moss-mount-copy"
rc=$(try "$work/moss-mount-copy")
echo "installed-mount: a copy at $work/moss-mount-copy: rc=$rc, $(tr '\n' ' ' < "$work/out.txt")"
[ "$rc" = 125 ] && grep -q "making the namespace" "$work/out.txt" || { echo "::error::a copy of the launcher was not refused the namespace"; status=1; }
grep -c fuse.host-mount /proc/self/mountinfo | grep -qx 0 || { echo "::error::a mount is visible outside the command"; status=1; }
exit $status
