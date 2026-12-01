#!/bin/bash
# moss-mount on a stock Ubuntu runner, end to end against lane XC's fake holder (packages/core/src/mount/fake-holder.ts),
# under the bot's fence (bwrap with MOSS's own arguments), as a standard account. The AppArmor restriction stays on.
# Prints one "[e2e] key=value" line per row. Runner only.
set -u
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${MOSS_FS_MOUNT_PROBE:-}" = 1 ] || { echo "runner only"; exit 2; }
A="$FSP_ACTOR"; H="$FSP_ACTOR_HOME"; FAR="$FSP_FAR"; MM="$FSP_MM"; BUN="$FSP_BUN"; HOLDER="$FSP_HOLDER"
SCR="$H/.moss-sim/scratch/bot1"; M="$SCR/home/Studio"; SOCKD=/tmp/fsprobe-sock; SOCK="$SOCKD/m.sock"
say() { printf '[e2e] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-1500)"; }
MOSSBW="/usr/bin/bwrap --die-with-parent --new-session --unshare-net --unshare-pid --unshare-ipc --unshare-uts --ro-bind / / --dev /dev --proc /proc --bind $SCR $SCR --"
HPID=""
TOKEN="$(openssl rand -hex 32)"

holder() { # [fake holder options…]
  stop_holder
  sudo mkdir -p "$SOCKD" && sudo chmod 0777 "$SOCKD" && rm -f "$SOCK"
  printf '%s\n' "$TOKEN" | "$BUN" "$HOLDER" --socket "$SOCK" --root "$FAR" "$@" >/tmp/fsprobe-holder.log 2>&1 &
  HPID=$!
  for _ in $(seq 1 100); do [ -S "$SOCK" ] && break; sleep 0.05; done
  chmod 0666 "$SOCK"
}
stop_holder() { [ -n "$HPID" ] && kill -9 "$HPID" 2>/dev/null; wait "$HPID" 2>/dev/null; HPID=""; }
# A command inside the mount, as the bot's Bash would run under the fence. $1: the script; $2: timeout seconds.
inmount() {
  printf '%s\n' "$TOKEN" | sudo -n -u "$A" -H timeout "${2:-120}" "$MM" --socket "$SOCK" --mount "$M" -- $MOSSBW /bin/bash -c "$1" 2>&1
  echo "rc=$?"
}
mounts_left() { sudo bash -c 'grep -l fuse.moss /proc/[0-9]*/mountinfo 2>/dev/null | wc -l'; }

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

# ---- 1. What a command can do there (no delay).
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
  echo caps=$(grep CapEff /proc/self/status | cut -f2); umount '"$M"' 2>&1 | sed "s/^/umount=/"
')"
say semantics.onFar "$(ls -l "$FAR" | tr -s ' ' | cut -d' ' -f1,5,9- | head -12)"
say mountsLeftAfter "$(mounts_left)"

# ---- 2. Nothing kept on the local disk: 200 MB read and written through the mount.
head -c 209715200 /dev/urandom > "$FAR/big200"
before=$(df -k / | tail -1 | awk '{print $4}')
say storage "$(inmount 'cat '"$M"'/big200 | wc -c; head -c 209715200 /dev/zero > '"$M"'/w200 && ls -l '"$M"'/w200 | cut -d" " -f5' 600)"
sync; after=$(df -k / | tail -1 | awk '{print $4}')
say storage.localDeltaMB "$(( (before - after) / 1024 )) (far: $(ls -l "$FAR/w200" | cut -d' ' -f5))"
rm -f "$FAR/w200" "$FAR/big200"

# ---- 3. A change made on the far side, seen from inside: how long until it shows (attributes cached 1 s).
holder
( sleep 2; echo "second version" > "$FAR/co.txt"; touch "$FAR/new-name.txt" ) &
say staleness "$(inmount 'cd '"$M"'; cat co.txt >/dev/null; ls >/dev/null; t0=$(date +%s%N); sleep 2
  while [ "$(cat co.txt)" != "second version" ]; do sleep 0.02; done; echo content=$(( ($(date +%s%N)-t0)/1000000 - 2000 ))ms
  t0=$(date +%s%N); while [ ! -e new-name.txt ]; do sleep 0.02; done; echo newName=$(( ($(date +%s%N)-t0)/1000000 ))ms' 60)"
wait
rm -f "$FAR/new-name.txt"

# ---- 4. A silent link: the fake holder stops answering. The kernel gets EIO within the helper's deadline; the
# person's other programs, outside the command, are never held.
holder --silent-after 6
( sleep 3
  say silent.outside "lsParent: $(sudo -u "$A" timeout 5 ls -l "$SCR/home" >/dev/null 2>&1; echo rc=$?) df: $(sudo -u "$A" timeout 5 df -k >/dev/null 2>&1; echo rc=$?) otherUserDf: $(timeout 5 df -k >/dev/null 2>&1; echo rc=$?)" ) &
say silent "$(inmount 'cd '"$M"' 2>&1; for i in 1 2 3 4 5; do t0=$(date +%s%N); cat stat.txt d/x.txt >/dev/null 2>/tmp/e; echo "try$i rc=$? $(( ($(date +%s%N)-t0)/1000000 ))ms $(head -c 120 /tmp/e)"; done' 60)"
wait
say mountsLeftAfterSilent "$(mounts_left)"

# ---- 5. The engine goes away mid-command: the mount ends, and the command with it.
holder
( sleep 2; stop_holder ) &
say engineGone "$(inmount 'cat '"$M"'/stat.txt; sleep 8; echo STILL-RUNNING' 30)"
wait
say mountsLeftAfterEngineGone "$(mounts_left)"

# ---- 6. Cost: git status and a grep, cold then warm in the same command, at 0, 20 and 150 ms per answer.
for d in 0 20 150; do
  holder --delay-ms "$d"
  say "cost.delay${d}ms" "$(inmount 'cd '"$M"'
    t=$(date +%s%N); git -C repo status --porcelain >/dev/null 2>&1; echo gitCold=$(( ($(date +%s%N)-t)/1000000 ))ms
    t=$(date +%s%N); git -C repo status --porcelain >/dev/null 2>&1; echo gitWarm=$(( ($(date +%s%N)-t)/1000000 ))ms
    t=$(date +%s%N); grep -r -l needle small | wc -l; echo grepCold=$(( ($(date +%s%N)-t)/1000000 ))ms
    t=$(date +%s%N); grep -r -l needle small >/dev/null; echo grepWarm=$(( ($(date +%s%N)-t)/1000000 ))ms' 900)"
done
stop_holder
say holderLog "$(tail -5 /tmp/fsprobe-holder.log)"
say restrictionAtEnd "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)"
exit 0
