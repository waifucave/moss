#!/bin/bash
# CI only, inside a Fedora VM (fedora-mount.yml), as an ordinary user with no sudo (so not ci-only.sh's guard: the VM has
# no CI variables, and this script changes nothing on any machine): does the mount
# launcher, installed root-owned where the rpm puts it, make its namespace and mount under Fedora's default SELinux
# policy (enforcing)? Prints "[fedora] key=value" lines; the AVC denials logged meanwhile are read by the job.
#   fedora-check.sh <installed moss-mount> <mini-holder.py>
set -u
MM="$1"; HOLDER="$2"
say() { printf '[fedora] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-600)"; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT; mkdir -p "$work/home/Mini"
token="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
say whoami "$(id -un) uid=$(id -u) selinux=$(getenforce 2>&1) context=$(id -Z 2>&1)"
say launcherContext "$(ls -Z "$MM" 2>&1)"
# Whether this image reaches the home through a link (Atomic images: /home -> var/home), for the runtime's pattern
# denies and the launcher's link-free scratch path; read only.
say homeLink "home=$(stat -c %F /home 2>&1) real=$(readlink -f /home 2>&1) mine=$HOME real=$(readlink -f "$HOME" 2>&1) tmp=$(readlink -f "$work" 2>&1)"
printf '%s\n' "$token" | python3 "$HOLDER" "$work/s.sock" > "$work/holder.log" 2>&1 &
h=$!
for _ in $(seq 1 100); do [ -S "$work/s.sock" ] && break; sleep 0.05; done
out=$(printf '%s\n' "$token" | timeout -k 5 30 "$MM" --socket "$work/s.sock" --mount "$work/home/Mini" -- /usr/bin/bwrap --die-with-parent --unshare-pid --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c "grep -c ' - fuse.host-mount host-mount:mini-mount-0001 ' /proc/self/mountinfo; ls -la $work/home/Mini | head -3" 2>&1)
rc=$?
say mount "rc=$rc $out"
say outside "visibleHere=$(grep -c fuse.host-mount /proc/self/mountinfo)"
kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
[ "$rc" = 0 ] && [ "$(printf '%s\n' "$out" | head -1)" = 1 ] && say result mounted || say result "NOT MOUNTED"
