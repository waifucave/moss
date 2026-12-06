#!/bin/bash
# CI only, run AS an ordinary user (no sudo, nothing changed outside a temp folder; so no ci-only.sh guard: it also runs
# inside the VMs of deb-mount.yml, which have no CI variables): does the INSTALLED launcher mount, or refuse in one plain
# sentence of its own? Prints "[mount] key=value" lines and a "[mount] result=" line, exit 0 when the result is what
# the caller expected.
#   deb-mount-row.sh <installed moss-mount> <mini-holder.py> mounted|refused
#   mounted: rc 0, and a command inside bubblewrap sees the mount (by type and source), none visible outside.
#   refused: rc 125, one line, "moss-mount: " then a sentence, nothing mounted, no command ran.
set -u
MM="$1"; HOLDER="$2"; EXPECT="$3"
say() { printf '[mount] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-700)"; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT; mkdir -p "$work/home/Mini"
token="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
printf '%s\n' "$token" | python3 "$HOLDER" "$work/s.sock" > "$work/holder.log" 2>&1 &
h=$!
for _ in $(seq 1 100); do [ -S "$work/s.sock" ] && break; sleep 0.05; done
out=$(printf '%s\n' "$token" | timeout -k 5 30 "$MM" --socket "$work/s.sock" --mount "$work/home/Mini" -- /usr/bin/bwrap --die-with-parent --unshare-pid --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c "grep -c ' - fuse.host-mount host-mount:mini-mount-0001 ' /proc/self/mountinfo" 2>&1)
rc=$?
# The dynamic loader's own warning about a symbol version this system's libc lacks comes before the program's first word:
# recorded as a finding of its own, and taken off before the launcher's output is judged.
warn=$(printf '%s\n' "$out" | grep -c "weak version .* not found")
out=$(printf '%s\n' "$out" | grep -v "weak version .* not found")
kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
visible=$(grep -c fuse.host-mount /proc/self/mountinfo)
say whoami "$(id -un) uid=$(id -u)"
say launcher "rc=$rc out=$out"
say visibleOutside "$visible"
say loaderWarnings "$warn"
res="FAILED"
if [ "$visible" = 0 ]; then
  if [ "$rc" = 0 ] && [ "$(printf '%s\n' "$out" | head -1)" = 1 ]; then res=mounted
  elif [ "$rc" = 125 ] && [ "$(printf '%s\n' "$out" | wc -l)" = 1 ] && printf '%s' "$out" | grep -qE '^moss-mount: [a-z].*[a-z)]$'; then res=refused
  fi
fi
say result "$res"
say sentence "$([ "$res" = refused ] && echo "$out")"
[ "$res" = "$EXPECT" ]
