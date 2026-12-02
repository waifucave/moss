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
# What matters of the copy: the launcher's refusal code, no command ever ran under a mount (it would print the
# count), and one of the known ways the system refuses an unconfined program its user namespace, in the launcher's
# plain sentence. The known forms, by system:
#   - the namespace refused outright (unshare: EPERM or EACCES): Ubuntu 23.10, or an AppArmor deny;
#   - made but stripped of every capability by AppArmor's unprivileged_userns profile, so writing its maps is refused
#     (/proc/self/setgroups, uid_map or gid_map: Permission denied): Ubuntu 24.04 and later with the restriction on.
# Anything else is a failure.
first=$(head -1 "$work/out.txt")
known='^moss-mount: this copy of the mount launcher isn.t the installed one, so the system won.t let it make its private view \((making the namespace: .*(Operation not permitted|Permission denied).*|/proc/self/(setgroups|uid_map|gid_map): Permission denied.*)\)$'
[ "$rc" = 125 ] || { echo "::error::a copy of the launcher did not exit with the refusal code (rc=$rc)"; status=1; }
grep -qx 1 "$work/out.txt" && { echo "::error::a command ran under a mount made by a copy of the launcher"; status=1; }
printf '%s\n' "$first" | grep -qE "$known" || { echo "::error::a copy of the launcher was refused in a way not known: $first"; status=1; }
grep -c fuse.host-mount /proc/self/mountinfo | grep -qx 0 || { echo "::error::a mount is visible outside the command"; status=1; }
exit $status
