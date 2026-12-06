#!/bin/bash
# packages · linux, stock Ubuntu (the restriction on): the INSTALLED mount launcher, as the runner's own ordinary user.
#   installed-check.sh <installed moss-mount> [--unloaded <its AppArmor profile's name> <the file that holds it>]
# 1. From its installed path it makes its namespace and mounts (a command inside bubblewrap sees the mount, by type and
#    source); 2. a copy of the same file anywhere else is refused the namespace (its AppArmor entry names one path), and
#    its message says it isn't the installed one; 3. with --unloaded, the installed file with its AppArmor entry taken out
#    of the kernel (as on a system where it was removed or never loaded) is refused too, and its message names the
#    system's causes, never "a copy"; the entry is loaded again afterwards and checked.
set -u
. "$(dirname "$0")/ci-only.sh"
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
# A refusal is checked for what matters: the launcher's refusal code, no command ever ran under a mount (it would print
# the count), nothing in the mount table outside, and one of the known ways the system refuses a program its user
# namespace, in the launcher's plain sentence. The system's error, in brackets, is one of these, by system:
#   - the namespace refused outright (unshare: EPERM or EACCES): Ubuntu 23.10, an AppArmor deny, or Debian's
#     kernel.unprivileged_userns_clone=0;
#   - made but stripped of every capability by AppArmor's unprivileged_userns profile, so writing its maps is refused
#     (/proc/self/setgroups, uid_map or gid_map: Permission denied): Ubuntu 24.04 and later with the restriction on.
# A file not on a path root alone can change gets the copy sentence; any other gets the system sentence (which also
# covers unshare's ENOSPC: user.max_user_namespaces=0, or a container without user namespaces). Anything else fails.
cause='(making the namespace: .*(Operation not permitted|Permission denied).*|/proc/self/(setgroups|uid_map|gid_map): Permission denied.*)'
copy_form="^moss-mount: this copy of the mount launcher isn.t the installed one \\(it runs from [^)]*\\), so the system won.t let it make its private view \\($cause\\)\$"
system_form="^moss-mount: the system won.t let the mount launcher make its private view \\($cause\\): where AppArmor restricts user namespaces \\(Ubuntu 24.04 and later\\) the AppArmor entry for moss-mount is not loaded; or user namespaces are turned off on this system\$"
refusal() { # <rc> <what> <the form its first line must match>
  local first; first=$(head -1 "$work/out.txt")
  [ "$1" = 125 ] || { echo "::error::$2 did not exit with the refusal code (rc=$1)"; status=1; }
  grep -qx 1 "$work/out.txt" && { echo "::error::a command ran under a mount made by $2"; status=1; }
  printf '%s\n' "$first" | grep -qE "$3" || { echo "::error::$2 was refused in a way not known, or with the wrong cause: $first"; status=1; }
  grep -c fuse.host-mount /proc/self/mountinfo | grep -qx 0 || { echo "::error::a mount is visible outside the command after $2"; status=1; }
}

rc=$(try "$MM")
echo "installed-mount: from $MM: rc=$rc, $(tr '\n' ' ' < "$work/out.txt")"
[ "$rc" = 0 ] && [ "$(head -1 "$work/out.txt")" = 1 ] || { echo "::error::the installed launcher did not mount"; status=1; }

cp "$MM" "$work/moss-mount-copy"
rc=$(try "$work/moss-mount-copy")
echo "installed-mount: a copy at $work/moss-mount-copy: rc=$rc, $(tr '\n' ' ' < "$work/out.txt")"
refusal "$rc" "a copy of the launcher" "$copy_form"

if [ "${2:-}" = --unloaded ]; then
  prof="$3"; file="$4"
  printf '%s' "$prof" | sudo tee /sys/kernel/security/apparmor/.remove > /dev/null
  arc=0; bash "$here/aa-loaded.sh" "$prof" || arc=$?
  if [ "$arc" = 1 ]; then
    rc=$(try "$MM")
    echo "installed-mount: from $MM with $prof not loaded: rc=$rc, $(tr '\n' ' ' < "$work/out.txt")"
    refusal "$rc" "the installed launcher without its AppArmor entry" "$system_form"
  else
    echo "::error::$prof could not be taken out of the kernel, or aa-status can't tell (rc $arc)"; status=1
  fi
  sudo apparmor_parser --replace "$file"
  bash "$here/aa-loaded.sh" "$prof" || { echo "::error::$prof is not loaded again"; status=1; }
  rc=$(try "$MM")
  echo "installed-mount: from $MM with $prof loaded again: rc=$rc, $(tr '\n' ' ' < "$work/out.txt")"
  [ "$rc" = 0 ] && [ "$(head -1 "$work/out.txt")" = 1 ] || { echo "::error::the installed launcher did not mount with its entry loaded again"; status=1; }
fi
exit $status
