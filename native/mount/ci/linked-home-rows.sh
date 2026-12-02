#!/bin/bash
# CI only, run AS a test user whose home is reached through a symlink (made by linked-home-check.sh on the Ubuntu runner,
# by fedora-mount.yml in the Fedora VM): the launcher's two answers for a scratch folder under that home. No sudo, and it
# changes nothing outside its own folder under the user's home (so no ci-only.sh guard: the Fedora VM has no CI variables).
#   1. the LITERAL scratch path (through the link): refused, ELOOP ("reached through no link"), nothing mounted;
#   2. the CANONICAL path (realpath): mounted, the launcher's own mountinfo check agreeing (it sends mount.mounted only
#      then), a command seeing the mount at the canonical point AND through the link's spelling.
# --expect is given as the engine gives it: the dev:ino of the canonical scratch folder, its home, and the point.
# Prints "[linked-home] key=value" lines and "[linked-home] result=ok" when every row holds; exit 1 otherwise.
#   linked-home-rows.sh <installed moss-mount> <mini-holder.py>
set -u
MM="$1"; HOLDER="$2"
say() { printf '[linked-home] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-600)"; }
fail=""
bad() { say error "$1"; fail="$fail; $1"; }

lit="$HOME/.moss-linked-test/scratch"
mkdir -p "$lit/home/Mini"
real="$(readlink -f "$lit")"
say home "user=$(id -un) home=$HOME real=$(readlink -f "$HOME") scratchLiteral=$lit scratchCanonical=$real"
[ "$real" != "$lit" ] || bad "the home is not reached through a link here: nothing to test"
expect="$(stat -c '%d:%i' "$real"),$(stat -c '%d:%i' "$real/home"),$(stat -c '%d:%i' "$real/home/Mini")"
run=$(mktemp -d); trap 'rm -rf "$run"' EXIT
token="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"

try() { # <scratch spelling>: one launcher run with its point under that spelling; sets RC and OUT
  local point="$1/home/Mini"
  rm -f "$run/s.sock"
  printf '%s\n' "$token" | python3 "$HOLDER" "$run/s.sock" > "$run/holder.log" 2>&1 &
  local h=$!
  for _ in $(seq 1 100); do [ -S "$run/s.sock" ] && break; sleep 0.05; done
  # Inside: the mounts of our type and source; whether one sits at the canonical point; whether the link's spelling
  # reaches the same filesystem (its device differs from the folder above the point).
  OUT=$(printf '%s\n' "$token" | timeout -k 5 30 "$MM" --socket "$run/s.sock" --expect "$expect" --mount "$point" -- /usr/bin/bwrap --die-with-parent --unshare-pid --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c "
      printf 'mounts=%s ' \$(grep -c ' - fuse.host-mount host-mount:mini-mount-0001 ' /proc/self/mountinfo)
      printf 'atCanonical=%s ' \$(awk -v p='$real/home/Mini' '\$5==p && / - fuse.host-mount /' /proc/self/mountinfo | wc -l)
      [ \"\$(stat -c %d '$lit/home/Mini')\" = \"\$(stat -c %d '$real/home/Mini')\" ] && [ \"\$(stat -c %d '$lit/home/Mini')\" != \"\$(stat -c %d '$lit/home')\" ] && echo viaLink=1 || echo viaLink=0
    " 2>&1)
  RC=$?
  kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
}
outside() { grep -c fuse.host-mount /proc/self/mountinfo; }

try "$lit"
say literal "rc=$RC $OUT"
[ "$RC" = 125 ] || bad "the literal path: exit $RC, not 125"
printf '%s' "$OUT" | grep -q "(it must be a folder reached through no link): Too many levels of symbolic links" || bad "the literal path: not refused for the link (ELOOP)"
printf '%s' "$OUT" | grep -q "mounts=" && bad "the literal path: a command ran"
[ "$(outside)" = 0 ] || bad "the literal path: a mount is visible outside"

try "$real"
say canonical "rc=$RC $OUT"
[ "$RC" = 0 ] || bad "the canonical path: exit $RC, not 0"
printf '%s' "$OUT" | grep -q "mounts=1 atCanonical=1 viaLink=1" || bad "the canonical path: not mounted at the canonical point, or not seen through the link"
[ "$(outside)" = 0 ] || bad "the canonical path: a mount is visible outside"

rm -rf "$HOME/.moss-linked-test"
[ -z "$fail" ] && say result ok || { say result "FAILED${fail}"; exit 1; }
