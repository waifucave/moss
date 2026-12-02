#!/bin/bash
# CI only, on a GitHub Ubuntu runner (merged-usr, passwordless sudo), after install-for-tests.sh: the launcher's rule for
# which bubblewrap it starts (native/mount/src/linux/bwrap.rs), row by row. Every change to /usr/bin and /usr/local/bin is
# made with sudo and put back on exit; the launcher itself always runs as the runner's own ordinary user.
#   bwrap-paths-check.sh <installed moss-mount>
set -u
. "$(dirname "$0")/ci-only.sh"
MM="$1"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"; mkdir -p "$work/home/Mini"
token="$(openssl rand -hex 32)"
status=0
LB=/usr/local/bin
lb_mode="$(stat -c '%a' "$LB")"
restore() {
  sudo rm -f "$LB/bwrap"
  sudo chmod "$lb_mode" "$LB"
  [ -e /usr/bin/bwrap.held ] && sudo mv /usr/bin/bwrap.held /usr/bin/bwrap
  rm -rf "$work"
}
trap restore EXIT
bad() { echo "::error::bwrap-paths: $*"; status=1; }
nl=$'\n'

bp() { # <row> <expected stdout, lines joined by \n> [expected rc]: --bwrap-paths, its stdout, stderr and exit code
  local out err rc
  out="$("$MM" --bwrap-paths 2> "$work/err.txt")"; rc=$?
  err="$(tr '\n' '|' < "$work/err.txt")"
  echo "bwrap-paths: $1: rc=$rc, stdout=[$(printf '%s' "$out" | tr '\n' ' ')], stderr=[$err]"
  [ "$rc" = "${3:-0}" ] || bad "$1: exit $rc, not ${3:-0}"
  [ "$out" = "$2" ] || bad "$1: stdout [$out], not [$2]"
  # (e) and (f): one absolute path per line, each a list entry as the runtime spells it, in the runtime's order.
  printf '%s' "$out" | grep -vqxE '/usr/bin/bwrap|/bin/bwrap|/usr/local/bin/bwrap' && bad "$1: a line that isn't a list entry"
  local order; order="$(printf '%s\n' /usr/bin/bwrap /bin/bwrap /usr/local/bin/bwrap | grep -xF -f <(printf '%s\n' "$out"))"
  [ -z "$out" ] || [ "$order" = "$out" ] || bad "$1: not in the runtime's order"
  BP_ERR="$err"
}

mount_via() { # <row> <bubblewrap path>: one mount through the launcher with that command; sets MRC and MOUT
  rm -f "$work/s.sock"
  printf '%s\n' "$token" | python3 "$here/mini-holder.py" "$work/s.sock" > "$work/holder.log" 2>&1 &
  local h=$!
  for _ in $(seq 1 100); do [ -S "$work/s.sock" ] && break; sleep 0.05; done
  printf '%s\n' "$token" | timeout -k 5 30 "$MM" --socket "$work/s.sock" --mount "$work/home/Mini" -- "$2" --die-with-parent --unshare-pid --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c "grep -c ' - fuse.host-mount host-mount:mini-mount-0001 ' /proc/self/mountinfo" > "$work/out.txt" 2>&1
  MRC=$?
  kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
  MOUT="$(tr '\n' ' ' < "$work/out.txt")"
  echo "bwrap-paths: $1: launcher with $2: rc=$MRC, $MOUT"
  [ "$(grep -c fuse.host-mount /proc/self/mountinfo)" = 0 ] || bad "$1: a mount is visible outside the command"
}

[ -L /bin ] && [ "$(readlink -f /bin)" = /usr/bin ] || bad "this runner isn't merged-usr (/bin is not a link to /usr/bin): the rows below assume it"
[ ! -e "$LB/bwrap" ] || bad "$LB/bwrap exists before the rows"

# 0. /usr/local/bin as GitHub's runners ship it (world-writable, like /opt): a root-owned bubblewrap there is refused
#    for its folder. From here on the folder is root's alone (755), and put back as found on exit.
echo "bwrap-paths: /usr/local/bin as found: mode $lb_mode"
if [ $(( 0$lb_mode & 022 )) != 0 ]; then
  sudo install -m 0755 -o root -g root /usr/bin/bwrap "$LB/bwrap"
  bp "/usr/local/bin as found" "/usr/bin/bwrap$nl/bin/bwrap"
  printf '%s' "$BP_ERR" | grep -q "the folder /usr/local/bin is not root's alone" || bad "/usr/local/bin as found: the reason isn't the folder"
  sudo rm -f "$LB/bwrap"
fi
sudo chmod 755 "$LB"
# 1. Stock: /usr/bin/bwrap, and /bin/bwrap (the same file on merged-usr, each printed in the runtime's spelling).
bp "stock" "/usr/bin/bwrap$nl/bin/bwrap"
# 2. The exec is of the file that was checked: a real mount through the descriptor's execveat (bubblewrap is an ELF).
mount_via "stock mount" /usr/bin/bwrap
[ "$MRC" = 0 ] && [ "$(head -1 "$work/out.txt")" = 1 ] || bad "stock mount: no mount through /usr/bin/bwrap"
# 3. An ordinary user can't swap what the rule checked: every folder on the way is root's alone.
sum="$(sha256sum /usr/bin/bwrap | cut -c1-64)"
ln -sf /bin/sh /usr/bin/bwrap 2>/dev/null && bad "swap: an ordinary user re-pointed /usr/bin/bwrap"
mv /usr/bin/bwrap "$work/x" 2>/dev/null && bad "swap: an ordinary user moved /usr/bin/bwrap"
cp /bin/sh "$LB/bwrap" 2>/dev/null && bad "swap: an ordinary user planted $LB/bwrap"
[ "$(sha256sum /usr/bin/bwrap | cut -c1-64)" = "$sum" ] && [ ! -e "$LB/bwrap" ] || bad "swap: /usr/bin/bwrap or $LB/bwrap changed"
echo "bwrap-paths: swap: an ordinary user's link, move and copy were all refused"
# 4. /usr/local/bin/bwrap alone (/usr/bin's held aside, so /bin/bwrap goes with it: on merged-usr /bin/bwrap can't be
#    present alone, it is /usr/bin/bwrap), and a mount through it.
sudo mv /usr/bin/bwrap /usr/bin/bwrap.held
sudo install -m 0755 -o root -g root /usr/bin/bwrap.held "$LB/bwrap"
bp "/usr/local/bin alone" "/usr/local/bin/bwrap"
mount_via "/usr/local/bin alone mount" "$LB/bwrap"
[ "$MRC" = 0 ] && [ "$(head -1 "$work/out.txt")" = 1 ] || bad "/usr/local/bin alone mount: no mount through $LB/bwrap"
# 5. Nothing passing: nothing printed, exit 0; and the launcher refuses the command.
sudo rm -f "$LB/bwrap"
bp "none" ""
mount_via "none" /usr/bin/bwrap
[ "$MRC" = 125 ] && grep -q "the command /usr/bin/bwrap doesn't exist" "$work/out.txt" || bad "none: the launcher didn't refuse a missing bubblewrap"
sudo mv /usr/bin/bwrap.held /usr/bin/bwrap
# 6. A link at /usr/local/bin/bwrap to the real one: accepted while /usr/local/bin is root's alone, refused once it is
#    group-writable (Debian's staff): the folders on the way to the NAME count, not only the real path's.
sudo ln -s /usr/bin/bwrap "$LB/bwrap"
bp "link, folder root's alone" "/usr/bin/bwrap$nl/bin/bwrap$nl/usr/local/bin/bwrap"
sudo chmod 775 "$LB"
bp "link, folder group-writable" "/usr/bin/bwrap$nl/bin/bwrap"
printf '%s' "$BP_ERR" | grep -q "the folder /usr/local/bin is not root's alone" || bad "link, folder group-writable: the reason isn't the folder"
mount_via "link, folder group-writable" "$LB/bwrap"
[ "$MRC" = 125 ] && grep -q "the command /usr/local/bin/bwrap is refused: the folder /usr/local/bin is not root's alone" "$work/out.txt" || bad "link, folder group-writable: the launcher didn't refuse it"
sudo chmod 755 "$LB"
# 7. The basename guard: a root-owned link from a listed name to a root-owned program not named bwrap.
sudo ln -sfn /usr/bin/true "$LB/bwrap"
bp "link to another program" "/usr/bin/bwrap$nl/bin/bwrap"
printf '%s' "$BP_ERR" | grep -q "whose name isn't bwrap" || bad "link to another program: the reason isn't the name"
mount_via "link to another program" "$LB/bwrap"
[ "$MRC" = 125 ] && grep -q "whose name isn't bwrap" "$work/out.txt" || bad "link to another program: the launcher didn't refuse it"
# 8. A setuid copy, then a setgid one: refused.
for m in 4755 2755; do
  sudo rm -f "$LB/bwrap"; sudo install -m "$m" -o root -g root /usr/bin/bwrap "$LB/bwrap"
  bp "mode $m copy" "/usr/bin/bwrap$nl/bin/bwrap"
  printf '%s' "$BP_ERR" | grep -q "is setuid or setgid" || bad "mode $m copy: the reason isn't the bit"
done
# 9. A root-owned SCRIPT named bwrap passes the rule but can't run through a close-on-exec descriptor: its interpreter
#    would be handed /dev/fd/N, gone by then, so the exec fails with ENOENT and the script never runs.
sudo rm -f "$LB/bwrap"
printf '%s\n' '#!/bin/sh' 'echo script-ran' | sudo tee "$LB/bwrap" > /dev/null; sudo chmod 0755 "$LB/bwrap"
bp "script" "/usr/bin/bwrap$nl/bin/bwrap$nl/usr/local/bin/bwrap"
mount_via "script" "$LB/bwrap"
[ "$MRC" = 125 ] && grep -q "starting /usr/local/bin/bwrap: No such file or directory" "$work/out.txt" && ! grep -q script-ran "$work/out.txt" || bad "script: not refused at the exec with ENOENT, or it ran"
# 10. Couldn't decide: a folder on the way the user can't search; exit 2 and nothing on stdout.
sudo chmod 700 "$LB"
bp "can't search /usr/local/bin" "" 2
sudo chmod 755 "$LB"
# 11. A spelling not on the list, even of the same file.
mount_via "spelling" /usr/bin/../bin/bwrap
[ "$MRC" = 125 ] && grep -q "the command must be one of" "$work/out.txt" || bad "spelling: /usr/bin/../bin/bwrap wasn't refused"
exit $status
