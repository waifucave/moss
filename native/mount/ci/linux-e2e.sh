#!/bin/bash
# moss-mount on a stock Ubuntu runner, end to end against lane XC's fake holder (served by ci/holder.ts), under a
# bubblewrap fence, as a standard account. The AppArmor restriction stays on. Prints one "[e2e] key=value" line per row.
# Runner only. FSP_FENCE=moss: MOSS's own fence's arguments; FSP_FENCE=runtime: the agent runtime's (a nested user
# namespace, every capability dropped), which is what a local bot's Bash runs under.
set -u
. "$(dirname "$0")/ci-only.sh"
[ "${MOSS_FS_MOUNT_PROBE:-}" = 1 ] || { echo "runner only"; exit 2; }
A="$FSP_ACTOR"; H="$FSP_ACTOR_HOME"; FAR="$FSP_FAR"; MM="$FSP_MM"; BUN="$FSP_BUN"
cp native/mount/ci/holder.ts packages/core/src/mount/ci-holder.ts
# The standard account can't read the runner's checkout: what it runs itself is copied where it can.
HANDDOWN=/tmp/fsprobe-handdown.py; install -m 0644 native/mount/ci/handdown.py "$HANDDOWN"
HOLDER="$PWD/packages/core/src/mount/ci-holder.ts"
SCR="$H/.moss-sim/scratch/bot1"; M="$SCR/home/Studio"; SOCKD=/tmp/fsprobe-sock; SOCK="$SOCKD/m.sock"; CTL=/tmp/fsprobe-ctl
say() { printf '[e2e] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-1800)"; }
# A trail on stderr (straight to the log, never into a row's captured output): where a stuck run stopped.
mark() { printf '[e2e] mark=%s %s\n' "$(date +%T)" "$1" >&2; }
case "${FSP_FENCE:-moss}" in
  moss) BW="/usr/bin/bwrap --die-with-parent --new-session --unshare-net --unshare-pid --unshare-ipc --unshare-uts --ro-bind / / --dev /dev --proc /proc --bind $SCR $SCR --" ;;
  runtime) BW="/usr/bin/bwrap --die-with-parent --new-session --unshare-user --disable-userns --cap-drop ALL --unshare-net --unshare-pid --unshare-ipc --unshare-uts --ro-bind / / --dev /dev --proc /proc --bind $SCR $SCR --" ;;
esac
HPID=""
TOKEN="$(openssl rand -hex 32)"

holder() { # [holder options…]
  mark "holder $* (line ${BASH_LINENO[0]})"
  stop_holder
  sudo mkdir -p "$SOCKD" && sudo chmod 0777 "$SOCKD" && rm -f "$SOCK" && : > "$CTL"
  # Not a pipeline: the job's own pid must be the holder's, or `jobs -p` names the printf and a bare wait waits on
  # the holder forever (the 60-minute hangs of runs 46766631219 and 46776458602).
  printf '%s\n' "$TOKEN" > /tmp/fsprobe-token
  "$BUN" "$HOLDER" --socket "$SOCK" --root "$FAR" --control "$CTL" "$@" < /tmp/fsprobe-token >/tmp/fsprobe-holder.log 2>&1 &
  HPID=$!
  for _ in $(seq 1 200); do [ -S "$SOCK" ] && break; sleep 0.05; done
  [ -S "$SOCK" ] || { say holder.failed "$(head -c 1500 /tmp/fsprobe-holder.log)"; return 1; }
  chmod 0666 "$SOCK"
}
stop_holder() { [ -n "$HPID" ] && kill -9 "$HPID" 2>/dev/null; builtin wait "$HPID" 2>/dev/null; HPID=""; }
# A bare `wait` waits for the row's own background steps, never for the running holder (which never exits by itself).
wait() { if [ $# -eq 0 ]; then for p in $(jobs -p); do [ "$p" = "$HPID" ] || builtin wait "$p" 2>/dev/null; done; else builtin wait "$@"; fi; }
calls() { sleep 0.3; grep -o 'calls {.*}' /tmp/fsprobe-holder.log | tail -1; }
# A command inside the mount, as a bot's Bash runs it under the fence. $1: the script; $2: timeout seconds.
inmount() {
  mark "inmount (line ${BASH_LINENO[0]}, timeout ${2:-120})"
  printf '%s\n' "$TOKEN" | sudo -n -u "$A" -H timeout -k 5 "${2:-120}" "$MM" --socket "$SOCK" ${MMX:-} --mount "$M" -- $BW /bin/bash -c "$1" 2>&1
  echo "rc=$?"
}
mounts_left() { sudo bash -c 'grep -l fuse.host-mount /proc/[0-9]*/mountinfo 2>/dev/null | wc -l'; }
ms() { echo $(( ($(date +%s%N) - $1) / 1000000 )); }

say fence "${FSP_FENCE:-moss}"
say restriction "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)"
say os "$(. /etc/os-release; echo "$PRETTY_NAME"; uname -r)"
sudo -u "$A" mkdir -p "$M"

# ---- The far computer's files (owned by the runner, which plays the engine).
mkdir -p "$FAR/big5000" "$FAR/small" "$FAR/repo" "$FAR/d"
echo hi > "$FAR/stat.txt"; echo 0123456789 > "$FAR/o.txt"; echo first > "$FAR/co.txt"
for i in $(seq 1 5000); do : > "$FAR/big5000/f$i"; done
for d in $(seq 1 20); do mkdir -p "$FAR/small/d$d"; for i in $(seq 1 100); do printf 'line %s\nneedle %s\n' "$i" "$d" > "$FAR/small/d$d/f$i.txt"; done; done
( cd "$FAR/repo" && git init -q && for d in $(seq 1 40); do mkdir -p "p$d"; for i in $(seq 1 50); do echo "$d $i" > "p$d/f$i.txt"; done; done \
  && git add . && git -c user.email=p@e -c user.name=p commit -qm init )
say fixture "$(du -sk "$FAR" | cut -f1) KB; repo files: $(git -C "$FAR/repo" ls-files | wc -l)"

# ---- 1. What a command can do there, and what it can reach of the launcher.
holder
say semantics "$(inmount '
  cd '"$M"' || exit 9
  echo read=$(cat stat.txt)
  printf AB | dd of=o.txt bs=1 seek=4 conv=notrunc status=none && echo offset=$(cat o.txt)
  truncate -s 3 o.txt && echo truncate=$(cat o.txt)
  mv o.txt r.txt && echo rename=$(ls r.txt)
  set -o noclobber; printf x > excl.txt && { printf y > excl.txt 2>/dev/null && echo excl=BROKEN || echo excl=refused; }; set +o noclobber
  mkdir -p d/e/f && echo mkdir=ok
  ln -s stat.txt lnk && echo symlink=$(readlink lnk)
  ln stat.txt hard 2>&1 | sed "s/^/hardlink=/"
  mkfifo fifo 2>&1 | sed "s/^/fifo=/"
  rm -r d/e excl.txt lnk && echo delete=ok
  t0=$(date +%s%N); n=$(ls big5000 | wc -l); echo listing5000=$n in $(( ($(date +%s%N)-t0)/1000000 ))ms
  ./stat.txt 2>&1 | sed "s/^/exec=/"
  echo caps=$(grep CapEff /proc/self/status | cut -f2) nnp=$(grep NoNewPrivs /proc/self/status | cut -f2)
  umount '"$M"' 2>&1 | sed "s/^/umount=/"
  echo launcherVisible=$(grep -l moss-mount /proc/[0-9]*/comm 2>/dev/null | wc -l) pids=$(ls -d /proc/[0-9]* | wc -l)
  ls /proc/self/fd | tr "\n" " " | sed "s/^/fds=/"
  echo; grep -c " - fuse.host-mount " /proc/self/mountinfo | sed "s/^/typeInMountinfo=/"
')"
say semantics.onFar "$(ls -l "$FAR" | tr -s ' ' | cut -d' ' -f1,5,9- | head -12)"
say semantics.calls "$(calls)"
say mountsLeftAfter "$(mounts_left)"
# Form A, as the runtime's hook starts it: the link and the token handed down as descriptors. Neither may reach the
# command: every descriptor the command has open, with what it points at.
holder
FDS='for f in /proc/self/fd/*; do printf "%s>%s " "${f##*/}" "$(readlink "$f")"; done; echo; cat '"$M"'/stat.txt'
say formA.fds "$(printf '%s\n' "$TOKEN" | sudo -n -u "$A" -H timeout -k 5 30 python3 "$HANDDOWN" "$SOCK" -- "$MM" --mount "$M" -- $BW /bin/bash -c "$FDS" 2>&1; echo "rc=$?")"
holder
say direct.fds "$(inmount "$FDS" 30)"
# The launcher from outside: not dumpable, so the same user can't trace it.
holder
( inmount 'sleep 4' 20 >/dev/null ) &
BG=$!
sleep 2
LP=$(pgrep -u "$A" -x moss-mount | head -1)
say launcher.outside "pid=${LP:-none} dumpable=$(sudo grep -s '^' /proc/${LP:-0}/status >/dev/null && sudo -u "$A" cat /proc/${LP:-0}/environ >/dev/null 2>&1 && echo readable || echo refused) traceBySameUser=$(sudo -u "$A" timeout 3 gdb -batch -p "${LP:-0}" </dev/null >/dev/null 2>&1 && echo ATTACHED || echo refused)"
mark "launcher.outside done; waiting for its command"
timeout 60 tail --pid="$BG" -f /dev/null; mark "its command ended"

# ---- 1b. A bot's command swaps <scratch>/home for a link to another folder between the engine's check and the mount:
# the launcher opens the point through no link and mounts onto that handle, so it refuses, and nothing is mounted.
holder
sudo -u "$A" bash -c "mkdir -p '$H/elsewhere/Studio' && mv '$SCR/home' '$SCR/home.real' && ln -s '$H/elsewhere' '$SCR/home'"
say swappedHome "$(inmount 'echo SHOULD-NOT-RUN' 30) mountsAnywhere=$(mounts_left) elsewhereEmpty=$(sudo -u "$A" ls -A "$H/elsewhere/Studio" | wc -l)"
sudo -u "$A" bash -c "rm '$SCR/home' && mv '$SCR/home.real' '$SCR/home' && rm -r '$H/elsewhere'"
# --expect: the three folders as the engine made them (dev:ino); then the point replaced by another folder (no link).
di() { sudo -u "$A" stat -c '%d:%i' "$1"; }
holder
MMX="--expect $(di "$SCR"),$(di "$SCR/home"),$(di "$M")"
say expect.same "$(inmount 'cat '"$M"'/stat.txt' 30)"
holder
sudo -u "$A" bash -c "mv '$M' '$M.old' && mkdir '$M'"
say expect.replaced "$(inmount 'echo SHOULD-NOT-RUN' 30) mountsAnywhere=$(mounts_left)"
sudo -u "$A" bash -c "rmdir '$M' && mv '$M.old' '$M'"
MMX=""

# ---- 2. Nothing kept on the local disk: 200 MB read and written through the mount.
head -c 209715200 /dev/urandom > "$FAR/big200"
holder
before=$(df -k / | tail -1 | awk '{print $4}')
say storage "$(inmount 't=$(date +%s%N); cat '"$M"'/big200 | wc -c; echo readMs=$(( ($(date +%s%N)-t)/1000000 )); t=$(date +%s%N); head -c 209715200 /dev/zero > '"$M"'/w200; echo writeMs=$(( ($(date +%s%N)-t)/1000000 ))' 600)"
sync; after=$(df -k / | tail -1 | awk '{print $4}')
say storage.localDeltaMB "$(( (before - after) / 1024 )) (far: $(stat -c %s "$FAR/w200" 2>/dev/null))"
say storage.sameBytes "$(cmp -s <(head -c 209715200 /dev/zero) "$FAR/w200" && echo yes || echo NO)"
rm -f "$FAR/w200" "$FAR/big200"

# ---- 3. A change made on the far side, seen from inside. Unwatched: within the 1 s lifetimes. Watched: when the
# engine says so (here the control file plays the engine's watch).
for mode in unwatched watched; do
  if [ $mode = watched ]; then holder --watch subtrees --watched; else holder --watch subtrees; fi
  echo first > "$FAR/d/co.txt"; rm -f "$FAR/d/new-name.txt"
  ( sleep 3; echo "second version" > "$FAR/d/co.txt"; touch "$FAR/d/new-name.txt"; t=$(date +%s%N)
    sleep 1.5; echo "invalidate d/co.txt" >> "$CTL"; echo "invalidate d/new-name.txt" >> "$CTL" ) &
  say "staleness.$mode" "$(inmount 'cd '"$M"'/d; cat co.txt >/dev/null; ls >/dev/null; test -e new-name.txt; sleep 3; t0=$(date +%s%N)
    while [ "$(cat co.txt)" != "second version" ]; do sleep 0.02; done; echo contentAfterChange=$(( ($(date +%s%N)-t0)/1000000 ))ms
    t0=$(date +%s%N); while [ ! -e new-name.txt ]; do sleep 0.02; done; echo newNameAfterContent=$(( ($(date +%s%N)-t0)/1000000 ))ms' 30)"
  wait
done
say staleness.note "the far change is made at +3 s, the engine's note sent at +4.5 s (watched only)"
# A watch that overflows: the engine says unwatched first; what was kept under it is re-checked from then on.
holder --watch subtrees --watched
echo v1 > "$FAR/d/co.txt"
( sleep 3; echo v2 > "$FAR/d/co.txt"; echo "unwatched d" >> "$CTL" ) &
say staleness.unwatchedNote "$(inmount 'cd '"$M"'/d; cat co.txt >/dev/null; sleep 3; t0=$(date +%s%N); while [ "$(cat co.txt)" != v2 ]; do sleep 0.02; done; echo seenAfter=$(( ($(date +%s%N)-t0)/1000000 ))ms' 30)"
wait

# ---- 4. A silent link: the holder stops answering. The kernel gets EIO within the helper's deadline; the person's
# other programs, outside the command, are never held.
holder --silent-after 6
( sleep 3
  say silent.outside "lsParent: $(sudo -u "$A" timeout 5 ls -l "$SCR/home" >/dev/null 2>&1; echo rc=$?) df: $(sudo -u "$A" timeout 5 df -k >/dev/null 2>&1; echo rc=$?) otherUserDf: $(timeout 5 df -k >/dev/null 2>&1; echo rc=$?)" ) &
say silent "$(inmount 'cd '"$M"' 2>&1; for i in 1 2 3 4 5; do t0=$(date +%s%N); cat stat.txt d/x.txt >/dev/null 2>/tmp/e; echo "try$i rc=$? $(( ($(date +%s%N)-t0)/1000000 ))ms $(head -c 120 /tmp/e)"; done' 60)"
wait
say mountsLeftAfterSilent "$(mounts_left)"

# ---- 5. The engine goes away mid-command: the mount ends, and the command with it.
holder
( sleep 2; stop_holder ) &
t=$(date +%s%N)
say engineGone "$(inmount 'cat '"$M"'/stat.txt; sleep 8; echo STILL-RUNNING' 30) after $(ms "$t")ms"
wait
say mountsLeftAfterEngineGone "$(mounts_left)"

# ---- 5b. The runtime ends a command by killing its process group, launcher included (SIGKILL): nothing of it may
# survive, and the mount goes with the namespace's last process.
holder
( printf '%s\n' "$TOKEN" | sudo -n -u "$A" -H setsid timeout -k 5 60 "$MM" --socket "$SOCK" --mount "$M" -- $BW /bin/bash -c 'cat '"$M"'/stat.txt >/dev/null; sleep 50' >/dev/null 2>&1 ) &
sleep 3
G=$(pgrep -u "$A" -x moss-mount | head -1)
before="$(pgrep -u "$A" | wc -l) processes, mounts $(mounts_left)"
[ -n "$G" ] && sudo kill -9 -- "-$(ps -o pgid= -p "$G" | tr -d ' ')" 2>/dev/null
sleep 1
say groupKilled "before: $before; after: $(pgrep -u "$A" -a | grep -v timeout | wc -l) processes ($(pgrep -u "$A" -a | grep -v timeout | cut -c1-60 | tr '\n' ';')), mounts $(mounts_left)"
wait
# The launcher alone killed (its command is left to PDEATHSIG and --die-with-parent).
holder
( inmount 'cat '"$M"'/stat.txt >/dev/null; sleep 50' 60 >/dev/null ) &
sleep 3
G=$(pgrep -u "$A" -x moss-mount | head -1)
[ -n "$G" ] && sudo kill -9 "$G"
sleep 1
say launcherKilled "pid=${G:-none}; after: $(pgrep -u "$A" -a | grep -v -e timeout -e sudo | cut -c1-60 | tr '\n' ';') mounts $(mounts_left)"
wait

# A panic in a FUSE thread (the test-panic build): the launcher aborts, the command gets its death signal at once,
# and no mount is left (never a command hanging on a mount nobody serves).
if [ -n "${FSP_MM_PANIC:-}" ]; then
  holder
  t=$(date +%s%N)
  r=$(MM="$FSP_MM_PANIC" inmount 'cat '"$M"'/stat.txt; ls '"$M"'/.moss-test-panic; echo "command went on"; sleep 30' 60)
  say panic "$(printf '%s' "$r" | tail -c 300) after=$(ms "$t")ms launchers=$(pgrep -u "$A" -x moss-mount | wc -l) mounts=$(mounts_left)"
  stop_holder
fi

# ---- 6. Cost: git status and a grep, cold then warm in the same command, at 0, 20 and 150 ms per answer, in a
# subtree the engine watches and in one it doesn't (a Linux holder only watches subtrees).
COST='cd '"$M"'
  t=$(date +%s%N); git -C repo status --porcelain | wc -l; echo gitCold=$(( ($(date +%s%N)-t)/1000000 ))ms
  t=$(date +%s%N); git -C repo status --porcelain >/dev/null 2>&1; echo gitWarm=$(( ($(date +%s%N)-t)/1000000 ))ms
  t=$(date +%s%N); grep -r -l needle small | wc -l; echo grepCold=$(( ($(date +%s%N)-t)/1000000 ))ms
  t=$(date +%s%N); grep -r -l needle small >/dev/null; echo grepWarm=$(( ($(date +%s%N)-t)/1000000 ))ms
  sleep 6; t=$(date +%s%N); git -C repo status --porcelain >/dev/null 2>&1; echo gitAfter6s=$(( ($(date +%s%N)-t)/1000000 ))ms
  sleep 6; t=$(date +%s%N); git -C repo status --porcelain >/dev/null 2>&1; echo gitAfter12s=$(( ($(date +%s%N)-t)/1000000 ))ms'
# The repository as the other computer left it: its index refreshed there (its own stat data, nothing racily clean).
far_index() { sleep 1.1; git -C "$FAR/repo" status --porcelain >/dev/null 2>&1; }
for d in 0 20 150; do
  for mode in watched unwatched; do
    far_index
    if [ $mode = watched ]; then holder --watch subtrees --watched --delay-ms "$d"; else holder --watch subtrees --delay-ms "$d"; fi
    say "cost.${mode}.delay${d}ms" "$(inmount "$COST" 900)"
    say "cost.${mode}.delay${d}ms.calls" "$(stop_holder; calls)"
  done
done
# Read-only (git can't write its refreshed index back), and with git told to compare only size and whole-second mtime.
GITS='cd '"$M"'/repo
  for i in 1 2 3; do t=$(date +%s%N); git $GITARGS status --porcelain 2>/dev/null | wc -l | tr -d " "; echo git$i=$(( ($(date +%s%N)-t)/1000000 ))ms; sleep 6; done'
for v in plain minimal; do
  far_index
  holder --watch subtrees --watched --read-only --delay-ms 20
  if [ $v = minimal ]; then ga="-c core.checkStat=minimal -c core.trustctime=false"; else ga=""; fi
  say "cost.readOnly.$v.delay20ms" "$(inmount "GITARGS='$ga'; $GITS" 900)"
  say "cost.readOnly.$v.delay20ms.calls" "$(stop_holder; calls)"
done
# Print only: `ls -la` of a 5,000-entry folder, first then again in the same command, at 20 ms per answer in a subtree
# nobody watches, and the fake holder's calls for that session alone.
holder --watch subtrees --delay-ms 20
say "cost.lsLa5000.unwatched.delay20ms" "$(inmount 'cd '"$M"'
  t=$(date +%s%N); n=$(ls -la big5000 | wc -l); echo lsLaCold=$(( ($(date +%s%N)-t)/1000000 ))ms\($n lines\)
  t=$(date +%s%N); ls -la big5000 >/dev/null; echo lsLaAgain=$(( ($(date +%s%N)-t)/1000000 ))ms' 900)"
say "cost.lsLa5000.unwatched.delay20ms.calls" "$(stop_holder; calls)"
# Print only: each cold case alone in a session of its own, its time and the fake holder's calls for it alone (the
# sessions above sum several cases; these tell which one a change moved).
for d in 20 150; do
  for mode in watched unwatched; do
    if [ $mode = watched ]; then wa="--watched"; else wa=""; fi
    far_index
    holder --watch subtrees $wa --delay-ms "$d"
    say "case.gitCold.${mode}.delay${d}ms" "$(inmount 'cd '"$M"'
      t=$(date +%s%N); git -C repo status --porcelain >/dev/null 2>&1; echo gitCold=$(( ($(date +%s%N)-t)/1000000 ))ms' 900) $(stop_holder; calls)"
    holder --watch subtrees $wa --delay-ms "$d"
    say "case.grepCold.${mode}.delay${d}ms" "$(inmount 'cd '"$M"'
      t=$(date +%s%N); grep -r -l needle small >/dev/null; echo grepCold=$(( ($(date +%s%N)-t)/1000000 ))ms' 900) $(stop_holder; calls)"
  done
done
for v in plain minimal; do
  far_index
  holder --watch subtrees --watched --read-only --delay-ms 20
  if [ $v = minimal ]; then ga="-c core.checkStat=minimal -c core.trustctime=false"; else ga=""; fi
  say "case.readOnly.$v.git1.delay20ms" "$(inmount 'cd '"$M"'/repo
    t=$(date +%s%N); git '"$ga"' status --porcelain >/dev/null 2>&1; echo git1=$(( ($(date +%s%N)-t)/1000000 ))ms' 900) $(stop_holder; calls)"
done
say restrictionAtEnd "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)"
exit 0
