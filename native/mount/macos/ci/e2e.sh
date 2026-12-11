#!/bin/bash
# macOS runner only: the macOS moss-mount end to end against lane XC's fake holder (served by native/mount/ci/holder.ts,
# which can also send the engine's notes), as the runner's ordinary user. Prints "[mac] key=value" lines.
#   e2e.sh <moss-mount> <bun> [<moss-mount built with -tags testhooks>]
set -u
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${MOSS_FS_MOUNT_PROBE:-}" = 1 ] || { echo "runner only"; exit 2; }
MM="$1"; BUN="$2"; MMT="${3:-}"
cp native/mount/ci/holder.ts packages/core/src/mount/ci-holder.ts
HOLDER="$PWD/packages/core/src/mount/ci-holder.ts"
say() { printf '[mac] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-1500)"; }
timeout() { local s="$1"; shift; perl -e 'alarm shift; exec @ARGV' "$s" "$@"; }
W="$HOME/fsm"; rm -rf "$W"; mkdir -p "$W/far" "$W/scratch/home/Studio" "$W/run"; chmod 700 "$W/scratch" "$W/run"
FAR="$W/far"; M="$W/scratch/home/Studio"; SOCK="$W/run/m.sock"; CTL="$W/ctl"
say os "$(sw_vers -productVersion) $(sw_vers -buildVersion) $(uname -m); $(id -un)"
mkdir -p "$FAR/big5000" "$FAR/small" "$FAR/repo" "$FAR/d"
echo hi > "$FAR/stat.txt"; echo 0123456789 > "$FAR/o.txt"
for i in $(seq 1 5000); do : > "$FAR/big5000/f$i"; done
for d in $(seq 1 20); do mkdir -p "$FAR/small/d$d"; for i in $(seq 1 100); do printf 'line %s\nneedle %s\n' "$i" "$d" > "$FAR/small/d$d/f$i.txt"; done; done
( cd "$FAR/repo" && git init -q && for d in $(seq 1 40); do mkdir -p "p$d"; for i in $(seq 1 50); do echo "$d $i" > "p$d/f$i.txt"; done; done \
  && git add . && git -c user.email=p@e -c user.name=p commit -qm init )
di() { stat -f '%d:%i' "$1"; }
EXPECT="$(di "$W/scratch"),$(di "$W/scratch/home"),$(di "$M")"
TOKEN="$(openssl rand -hex 32)"
HP=""; MP=""
ours() { mount | grep -c " on $M " ; }
up() { # [holder options…]: the holder, then the helper; waits for the ready byte
  rm -f "$SOCK" "$W/ready"; : > "$CTL"
  printf '%s\n' "$TOKEN" > "$W/token"
  "$BUN" "$HOLDER" < "$W/token" --socket "$SOCK" --root "$FAR" --control "$CTL" "$@" > "$W/holder.log" 2>&1 &
  HP=$!
  for _ in $(seq 1 200); do [ -S "$SOCK" ] && break; sleep 0.05; done
  printf '%s\n' "$TOKEN" | "$MM" --socket "$SOCK" --mount "$M" --expect "$EXPECT" --ready-fd 3 3> "$W/ready" > /dev/null 2> "$W/helper.err" &
  MP=$!
  for _ in $(seq 1 200); do [ -s "$W/ready" ] && break; kill -0 "$MP" 2>/dev/null || break; sleep 0.05; done
  # Called in this shell (never inside $(…), which would wait on the helper's open output and lose MP and HP).
  [ -s "$W/ready" ] && UP="up" || UP="NOT UP: $(head -c 400 "$W/helper.err")"
}
down() { # the engine ends the mount; the helper unmounts and exits
  echo "end test" >> "$CTL"
  for _ in $(seq 1 100); do kill -0 "$MP" 2>/dev/null || break; sleep 0.05; done
  kill -0 "$MP" 2>/dev/null && { kill -TERM "$MP"; sleep 1; }
  wait "$MP" 2>/dev/null; DOWN="helper rc=$?"
  kill "$HP" 2>/dev/null; wait "$HP" 2>/dev/null
}

up; say up "$UP"
say table "$(mount | grep " on $M " | sed -E 's/moss-[A-Za-z0-9_-]+-[0-9a-f]+/moss-<id>-<nonce>/')"
say nfsMountOptions "$(nfsstat -m 2>/dev/null | grep -A3 " $M" | sed -E 's/moss-[A-Za-z0-9_-]+-[0-9a-f]+/moss-<id>-<nonce>/')"
say semantics "$(cd "$M" && {
  echo read=$(cat stat.txt)
  printf AB | dd of=o.txt bs=1 seek=4 conv=notrunc 2>/dev/null && echo offset=$(cat o.txt)
  : > t.txt && echo create=ok; truncate -s 3 o.txt 2>/dev/null || python3 -c 'import os;os.truncate("o.txt",3)'; echo truncate=$(cat o.txt)
  mv o.txt r.txt && echo rename=$(ls r.txt)
  set -o noclobber; printf x > excl.txt && { printf y > excl.txt 2>/dev/null && echo excl=BROKEN || echo excl=refused; }; set +o noclobber
  mkdir -p d/e/f && echo mkdir=ok
  ln -s stat.txt lnk && echo symlink=$(readlink lnk)
  ln stat.txt hard 2>&1 | sed 's/^/hardlink=/'
  rm -r d/e excl.txt lnk t.txt && echo delete=ok
  t0=$(python3 -c 'import time;print(time.time())'); n=$(ls big5000 | wc -l | tr -d ' '); echo listing5000=$n
  chmod +x stat.txt 2>&1; ./stat.txt 2>&1 | sed 's/^/exec=/'
})"
say port.secondConnection "$(P=$(lsof -nP -iTCP -sTCP:LISTEN -a -p "$MP" 2>/dev/null | awk 'NR>1{print $9}' | sed 's/.*://' | head -1); echo "listening=${P:-none}")"
say cost.delay0 "$(cd "$M" && t=$(python3 -c 'import time;print(time.time())'); git -C repo status --porcelain | wc -l | tr -d ' '; python3 -c "import time;print('gitCold=%dms'%((time.time()-$t)*1000))"; t=$(python3 -c 'import time;print(time.time())'); grep -r -l needle small | wc -l | tr -d ' '; python3 -c "import time;print('grepCold=%dms'%((time.time()-$t)*1000))")"
down; say down "$DOWN mounts=$(ours) helper: $(head -c 300 "$W/helper.err")"

# The engine goes away: the helper unmounts and exits.
up; say up2 "$UP"
kill -9 "$HP"; for _ in $(seq 1 100); do kill -0 "$MP" 2>/dev/null || break; sleep 0.05; done
say engineGone "helperAlive=$(kill -0 "$MP" 2>/dev/null && echo YES || echo no) mounts=$(ours) err=$(head -c 200 "$W/helper.err")"
kill -9 "$MP" 2>/dev/null; wait "$MP" 2>/dev/null; umount -f "$M" 2>/dev/null

# The helper killed hard: a dead soft mount. A program walking the home must get an error within seconds, never hang.
up; say up3 "$UP"
kill -9 "$MP"; sleep 1
t=$(python3 -c 'import time;print(time.time())')
say deadMount "$(timeout 60 ls "$M" 2>&1 | head -c 200; echo "rc=$?") after=$(python3 -c "import time;print('%dms'%((time.time()-$t)*1000))") find=$( (timeout 60 find "$W/scratch" >/dev/null 2>&1; echo rc=$?) ) mountsAfter15s=$(sleep 15; ours)"
umount -f "$M" 2>/dev/null
kill "$HP" 2>/dev/null; wait "$HP" 2>/dev/null

ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
other() { mount | grep -c " on $W/elsewhere/Studio " ; }

# Another program of the person's tries a second MOUNT of the same export while ours is up: there is no port left to
# reach (the listener closed when the mount was made).
up; say up4 "$UP"
EXP=$(mount | grep " on $M " | sed -E 's/^localhost:([^ ]+) on .*/\1/')
PORTS=$(lsof -nP -iTCP -a -p "$MP" 2>/dev/null | awk 'NR>1{print $9}' | tr '\n' ' ')
mkdir -p "$W/elsewhere/Studio"
say secondMount "$(for p in $(lsof -nP -iTCP -a -p "$MP" 2>/dev/null | awk 'NR>1{print $9}' | sed -E 's/.*:([0-9]+)(->.*)?$/\1/' | sort -u); do timeout 20 /sbin/mount_nfs -o vers=3,tcp,port=$p,mountport=$p,soft,noresvport,nobrowse 127.0.0.1:$EXP "$W/elsewhere/Studio" 2>&1 | head -c 160; echo " port $p rc=$?;"; done) helperSockets=[$PORTS] secondMounts=$(other)"
down; say down4 "$DOWN mounts=$(ours)"

# The four swap rows, with the shipped helper.
# 1. home swapped for a link to another folder of the person's BEFORE the mount: refused, nothing mounted, the other
#    folder untouched.
mv "$W/scratch/home" "$W/scratch/home.real"; ln -s "$W/elsewhere" "$W/scratch/home"
up; say swap.beforeMount "$UP mountsAnywhere=$(mount | grep -c " on $W/") elsewhere=$(ls -A "$W/elsewhere/Studio" | wc -l | tr -d ' ')"
kill -9 "$MP" "$HP" 2>/dev/null; wait 2>/dev/null
rm "$W/scratch/home"; mv "$W/scratch/home.real" "$W/scratch/home"
# 2. home swapped WHILE mounted, the other folder holding a mount of the person's own (a disk image): the helper's
#    unmount takes down ours and nothing else.
hdiutil create -quiet -size 2m -fs HFS+ -volname Other "$W/other.dmg" >/dev/null 2>&1
hdiutil attach -quiet -nobrowse -mountpoint "$W/elsewhere/Studio" "$W/other.dmg" >/dev/null 2>&1
up; say swap.whileMounted.up "$UP theirs=$(other)"
mv "$W/scratch/home" "$W/scratch/home.real" && ln -s "$W/elsewhere" "$W/scratch/home"
down; say swap.whileMounted "$DOWN ours=$(mount | grep -c " on $W/scratch/home.real/Studio ") theirs=$(other) helper: $(head -c 200 "$W/helper.err")"
rm "$W/scratch/home"; mv "$W/scratch/home.real" "$W/scratch/home"
hdiutil detach -quiet "$W/elsewhere/Studio" >/dev/null 2>&1
# 3. The point replaced by another folder (no link): not the folder the engine made.
mv "$M" "$M.old"; mkdir "$M"
up; say swap.pointReplaced "$UP mountsAnywhere=$(mount | grep -c " on $W/")"
kill -9 "$MP" "$HP" 2>/dev/null; wait 2>/dev/null
rmdir "$M"; mv "$M.old" "$M"
# 4. The point renamed while mounted: the helper finds its mount again by fsid inside the held home.
up; say swap.renamedWhileUp.up "$UP"
mv "$M" "$M.moved"
down; say swap.renamedWhileUp "$DOWN ours=$(mount | grep -c " on $W/scratch/home/") helper: $(head -c 200 "$W/helper.err")"
[ -d "$M.moved" ] && mv "$M.moved" "$M"

# The update path. An updated app replaces moss-mount on disk while a session's mount is up (on macOS the mount lives
# as long as the session, across commands): the running helper is the old file's image and goes on serving; the
# engine that started it ends it (mount.end, or its link closing when that engine exits: engineGone above).
cp "$MM" "$W/mm-installed"
MM="$W/mm-installed" up; say update.up "$UP"
cp "$MM" "$W/mm-new" && printf 'x' >> "$W/mm-new" && mv -f "$W/mm-new" "$W/mm-installed"
say update.replacedWhileUp "read=$(timeout 10 cat "$M/stat.txt" 2>&1) helperAlive=$(kill -0 "$MP" 2>/dev/null && echo yes || echo NO)"
# A second helper for the same point while the first one's mount is up (the next engine, or a second start): the
# point now opens as the mount's root, not the folder the engine made, so it is refused and the first is untouched.
SOCK2="$W/run/m2.sock"; rm -f "$SOCK2"
"$BUN" "$HOLDER" < "$W/token" --socket "$SOCK2" --root "$FAR" > "$W/holder2.log" 2>&1 &
HP2=$!
for _ in $(seq 1 200); do [ -S "$SOCK2" ] && break; sleep 0.05; done
r2=$(printf '%s\n' "$TOKEN" | timeout 20 "$MM" --socket "$SOCK2" --mount "$M" --expect "$EXPECT" --ready-fd 3 3> "$W/ready2" 2>&1 > /dev/null; echo "rc=$?")
say update.secondHelper "$(printf '%s' "$r2" | tr '\n' ' ' | cut -c1-200) ready=$([ -s "$W/ready2" ] && echo YES || echo none) ours=$(ours) firstRead=$(timeout 10 cat "$M/stat.txt" 2>&1)"
kill "$HP2" 2>/dev/null; wait "$HP2" 2>/dev/null
down; say update.down "$DOWN mounts=$(ours)"

# Something of the person's mounted OVER ours (a disk image at the point): the helper's unmount at its end leaves it
# alone (ours is not the top mount there), never unmounting theirs.
hdiutil create -quiet -size 2m -fs HFS+ -volname Stacked "$W/stacked.dmg" >/dev/null 2>&1
up; say stacked.up "$UP"
hdiutil attach -quiet -nobrowse -mountpoint "$M" "$W/stacked.dmg" >/dev/null 2>&1
st=$(mount | grep " on $M " | awk '{print $1}' | tr '\n' ' ')
down; say stacked "$DOWN on the point: [$st] after: [$(mount | grep " on $M " | awk '{print $1}' | tr '\n' ' ')] helper: $(head -c 200 "$W/helper.err")"
hdiutil detach -quiet "$M" >/dev/null 2>&1; umount -f "$M" 2>/dev/null; say stacked.cleaned "mounts=$(ours)"

# The port while the helper lives: still bound by it, so no other process can listen there.
up; say held.up "$UP"
PORT=$(lsof -nP -iTCP -sTCP:LISTEN -a -p "$MP" 2>/dev/null | awk 'NR>1{print $9}' | sed 's/.*://' | head -1)
say held.port "listening=${PORT:-none} anotherBinds=$(timeout 5 python3 native/mount/macos/ci/impostor.py "${PORT:-1}" | head -1)"
# The helper killed hard, a stand-in bound to the freed port at once: the engine's unmount (`--unmount`, the same
# code) takes the mount away within a second, and a read of the point never returns the stand-in's bytes.
FSID=$(python3 native/mount/macos/ci/fsid.py "$M"); FROM=$(mount | grep " on $M " | awk '{print $1}')
EXP2="$(di "$W/scratch"),$(di "$W/scratch/home")"
kill -9 "$MP"
python3 native/mount/macos/ci/impostor.py "$PORT" > "$W/impostor.out" 2>&1 &
IP=$!
for _ in $(seq 1 40); do [ -s "$W/impostor.out" ] && break; sleep 0.05; done
t=$(ms)
uo=$(timeout 10 "$MM" --unmount --mount "$M" --expect "$EXP2" --fsid "$FSID" --from "$FROM" 2>&1; echo "rc=$?")
say impostor "stand-in: $(head -1 "$W/impostor.out") unmount: $(printf '%s' "$uo" | tr '\n' ' ') in=$(( $(ms) - t ))ms mounts=$(ours) read=$(timeout 10 cat "$M/stat.txt" 2>&1 | head -c 80)"
uo2=$(timeout 10 "$MM" --unmount --mount "$M" --expect "$EXP2" --fsid "$FSID" --from "$FROM" 2>&1; echo "rc=$?")
say impostor.again "$(printf '%s' "$uo2" | tr '\n' ' ')"
kill "$IP" "$HP" 2>/dev/null; wait "$IP" "$HP" 2>/dev/null; umount -f "$M" 2>/dev/null

# With the test-hooks build (SIGUSR1 closes the helper's connections, as a reset would): the kernel's client
# reconnects and is served; a stranger that connects after the mount gets "stale" and nothing else; idle for more
# than 10 minutes, a read still works. Then: can a command under MOSS's own Seatbelt profile take the mount down?
if [ -n "$MMT" ]; then
  conns() { lsof -nP -iTCP -sTCP:ESTABLISHED -a -p "$MP" 2>/dev/null | awk 'NR>1' | wc -l | tr -d ' '; }
  MM="$MMT" up; say hooks.up "$UP"
  PORT=$(lsof -nP -iTCP -sTCP:LISTEN -a -p "$MP" 2>/dev/null | awk 'NR>1{print $9}' | sed 's/.*://' | head -1)
  b=$(conns); kill -USR1 "$MP"; sleep 1; m=$(conns)
  # A name the client has never seen: its lookup must go to the server, over a new connection.
  echo after-reset > "$FAR/reset.txt"
  say reset "connsBefore=$b connsAfterClose=$m read=$(timeout 30 cat "$M/reset.txt" 2>&1 | head -c 60) connsAfterRead=$(conns) helperAlive=$(kill -0 "$MP" 2>/dev/null && echo yes || echo NO)"
  say stranger "$(timeout 20 python3 native/mount/macos/ci/stranger.py "$PORT" 2>&1 | head -c 200) mountStill=$(ours) read=$(timeout 10 cat "$M/stat.txt" 2>&1 | head -c 40)"
  # A stranger trying to exhaust the helper: a 2 GiB record, 200 connections (the kernel's mount keeps working), a
  # record in endless fragments.
  rss() { ps -o rss= -p "$MP" | tr -d ' '; }
  r0=$(rss); o=$(timeout 20 python3 native/mount/macos/ci/flood.py big "$PORT" 2>&1); say flood.big "$o rssKB=$r0->$(rss) helperAlive=$(kill -0 "$MP" 2>/dev/null && echo yes || echo NO)"
  timeout 40 python3 native/mount/macos/ci/flood.py many "$PORT" 200 10 > "$W/many.out" 2>&1 &
  FP=$!; sleep 4; echo during-flood > "$FAR/flood.txt"
  rd=$(timeout 20 cat "$M/flood.txt" 2>&1 | head -c 40); wait "$FP" 2>/dev/null
  say flood.many "$(head -1 "$W/many.out") kernelRead=$rd rssKB=$(rss) helperAlive=$(kill -0 "$MP" 2>/dev/null && echo yes || echo NO)"
  r0=$(rss); o=$(timeout 30 python3 native/mount/macos/ci/flood.py frag "$PORT" 2>&1); say flood.frag "$o rssKB=$r0->$(rss) read=$(timeout 10 cat "$M/stat.txt" 2>&1 | head -c 20)"
  # One small record whose inner length announces gigabytes: in the credential, a MOUNT path, a file handle, a name.
  for k in cred mountpath handle name; do
    r0=$(rss); o=$(timeout 20 python3 native/mount/macos/ci/hostile.py "$PORT" "$k" 2>&1)
    echo "hostile-$k" > "$FAR/hostile-$k.txt"
    say "hostile.$k" "$o rssKB=$r0->$(rss) kernelRead=$(timeout 15 cat "$M/hostile-$k.txt" 2>&1 | head -c 30) helperAlive=$(kill -0 "$MP" 2>/dev/null && echo yes || echo NO)"
  done
  # The slots: 8 strangers connect and hold, then the kernel's connection is reset; its new one takes the oldest
  # stranger's slot and the next read works.
  timeout 40 python3 native/mount/macos/ci/flood.py many "$PORT" 8 20 > "$W/slots.out" 2>&1 &
  SP=$!; sleep 4; kill -USR1 "$MP"; sleep 1; echo after-slots > "$FAR/slots.txt"
  rd=$(timeout 20 cat "$M/slots.txt" 2>&1 | head -c 40); wait "$SP" 2>/dev/null
  say slots "$(head -1 "$W/slots.out") kernelRead=$rd conns=$(conns) helperAlive=$(kill -0 "$MP" 2>/dev/null && echo yes || echo NO)"
  # Can a sandboxed command unmount it? MOSS's own profile for a bot's command (rendered by the product).
  "$BUN" native/mount/macos/ci/seatbelt.ts "$W/scratch" "$HOME" "$HOME/.moss-sim" "$W/bot.sb"
  FSID=$(python3 native/mount/macos/ci/fsid.py "$M"); FROM=$(mount | grep " on $M " | awk '{print $1}')
  EXP2="$(di "$W/scratch"),$(di "$W/scratch/home")"
  for c in "/sbin/umount $M" "/sbin/umount -f $M" "/usr/sbin/diskutil unmount $M" "/usr/sbin/diskutil unmount force $M" "$MMT --unmount --mount $M --expect $EXP2 --fsid $FSID --from $FROM"; do
    r=$(timeout 30 sandbox-exec -f "$W/bot.sb" $c > "$W/sb.out" 2>&1; echo $?)
    say "seatbelt.moss.$(echo "$c" | awk '{print $1 "_" $2 "_" $3}' | tr -c 'A-Za-z0-9_\n-' '_')" "rc=$r out=[$(head -c 160 "$W/sb.out" | tr '\n' ' ')] mountStill=$(ours)"
  done
  say seatbelt.control "unsandboxedCanSeeIt=$(mount | grep -c " on $M ")"
  # The soak: idle over 10 minutes, then a read.
  b=$(conns); sleep 630; echo after-soak > "$FAR/soak.txt"
  say soak "connsBefore=$b connsAfterIdle=$(conns) read=$(timeout 60 cat "$M/soak.txt" "$M/stat.txt" 2>&1 | tr '\n' ' ' | head -c 80) connsAfterRead=$(conns) helperAlive=$(kill -0 "$MP" 2>/dev/null && echo yes || echo NO)"
  down; say hooks.down "$DOWN mounts=$(ours) helper: $(head -c 200 "$W/helper.err")"
fi

# Cost: git status on a 2,000-file repository and a grep over 2,000 small files, cold then warm in one session, at
# 20 and 150 ms per answer; the holder watching the whole mount (macOS holders do) and not.
# The repository as the other computer left it: its index refreshed there (its own stat data, nothing racily clean).
far_index() { sleep 1.1; git -C "$FAR/repo" status --porcelain >/dev/null 2>&1; }
for d in 20 150; do
  for w in mount none; do
    far_index
    up --delay-ms "$d" --watch "$w"
    r=$(cd "$M" && t=$(ms); git -C repo status --porcelain >/dev/null 2>&1; a=$(( $(ms) - t ))
      t=$(ms); git -C repo status --porcelain >/dev/null 2>&1; b=$(( $(ms) - t ))
      t=$(ms); grep -r -l needle small | wc -l | tr -d ' ' >/dev/null; c=$(( $(ms) - t ))
      t=$(ms); grep -r -l needle small >/dev/null; e=$(( $(ms) - t ))
      sleep 6; t=$(ms); git -C repo status --porcelain >/dev/null 2>&1; g6=$(( $(ms) - t ))
      sleep 6; t=$(ms); git -C repo status --porcelain >/dev/null 2>&1; g12=$(( $(ms) - t ))
      echo "gitCold=${a}ms gitWarm=${b}ms grepCold=${c}ms grepWarm=${e}ms gitAfter6s=${g6}ms gitAfter12s=${g12}ms")
    down
    say "cost.watch-$w.delay${d}ms" "$UP $r $(grep -o 'calls {.*}' "$W/holder.log" | tail -1)"
  done
done
# Read-only (git can't write its refreshed index back), and with git told to compare only size and whole-second mtime.
for v in plain minimal; do
  far_index
  up --delay-ms 20 --watch mount --read-only
  if [ $v = minimal ]; then ga="-c core.checkStat=minimal -c core.trustctime=false"; else ga=""; fi
  r=$(cd "$M/repo" && for i in 1 2 3; do t=$(ms); n=$(git $ga status --porcelain 2>/dev/null | wc -l | tr -d ' '); echo "git$i=$(( $(ms) - t ))ms($n)"; sleep 6; done | tr '\n' ' ')
  down
  say "cost.readOnly.$v.delay20ms" "$UP $r $(grep -o 'calls {.*}' "$W/holder.log" | tail -1)"
done
# Print only: `ls -la` of a 5,000-entry folder (the NFS client reads it in many READDIRPLUS pages), first then again,
# on a mount with nothing watched (as in production), and the fake holder's calls for that session alone. At 20 ms
# only: at 150 ms the listing before one walk served every page took 35 to 39 minutes of the job's 100.
# MOSS_MOUNT_STATS=1: the helper says at its end how many names it answered "not there", and how many were AppleDouble.
for d in 20; do
  export MOSS_MOUNT_STATS=1
  up --delay-ms "$d" --watch none
  r=$(cd "$M" && t=$(ms); n=$(ls -la big5000 | wc -l | tr -d ' '); a=$(( $(ms) - t ))
    t=$(ms); ls -la big5000 >/dev/null; b=$(( $(ms) - t ))
    echo "lsLaCold=${a}ms(${n} lines) lsLaAgain=${b}ms")
  down
  unset MOSS_MOUNT_STATS
  say "cost.lsLa5000.watch-none.delay${d}ms" "$UP $r $(grep -o 'calls {.*}' "$W/holder.log" | tail -1) $(grep -o 'misses=[0-9]* appleDouble=[0-9]*' "$W/helper.err" | tail -1)"
done
# Print only: each cold case alone in a session of its own, its time and the fake holder's calls for it alone (the
# sessions above sum several cases; these tell which one a change moved). MOSS_MOUNT_STATS=1: the helper's measures
# for each (stats.go: its link calls and how they overlapped, the kernel's NFS procedures, its listing counters), and
# for the grep and read-only cases the timeline of its calls, printed as they are.
calls_of() { grep -o 'calls {.*}' "$W/holder.log" | tail -1; }
stats_of() { # <label> [trace]: the measures of the session that just ended
  grep '^moss-mount stats:' "$W/helper.err" | sed "s/^moss-mount stats: /[mac] stats.$1 /"
  if [ "${2:-}" = trace ]; then grep '^moss-mount trace:' "$W/helper.err" | sed "s/^moss-mount trace: /[mac] trace.$1 /"; fi
  return 0
}
export MOSS_MOUNT_STATS=1
for d in 20 150; do
  for w in mount none; do
    far_index
    up --delay-ms "$d" --watch "$w"
    r=$(cd "$M" && t=$(ms); git -C repo status --porcelain >/dev/null 2>&1; echo "gitCold=$(( $(ms) - t ))ms")
    down
    say "case.gitCold.watch-$w.delay${d}ms" "$UP $r $(calls_of)"
    stats_of "case.gitCold.watch-$w.delay${d}ms"
    up --delay-ms "$d" --watch "$w"
    r=$(cd "$M" && t=$(ms); grep -r -l needle small >/dev/null; echo "grepCold=$(( $(ms) - t ))ms")
    down
    say "case.grepCold.watch-$w.delay${d}ms" "$UP $r $(calls_of)"
    stats_of "case.grepCold.watch-$w.delay${d}ms" trace
  done
done
for v in plain minimal; do
  far_index
  up --delay-ms 20 --watch mount --read-only
  if [ $v = minimal ]; then ga="-c core.checkStat=minimal -c core.trustctime=false"; else ga=""; fi
  r=$(cd "$M/repo" && t=$(ms); git $ga status --porcelain >/dev/null 2>&1; echo "git1=$(( $(ms) - t ))ms")
  down
  say "case.readOnly.$v.git1.delay20ms" "$UP $r $(calls_of)"
  stats_of "case.readOnly.$v.git1.delay20ms" trace
done
# Print only: the cases a helper change once made slower in time, 5 more sessions each (taken in turn, so a slow
# stretch of the runner falls on all of them alike), so a run's spread is seen beside one number.
# Alias measure only: the helper as before LS1 (ci/before, 13531d015's sources with the same print-only measures) is
# built here and takes every other session, so both are timed on the same runner in the same minutes.
BEFORE=""
if [ -d native/mount/macos/ci/before ]; then
  ( cd native/mount/macos/ci/before && GOTOOLCHAIN=local GOFLAGS=-mod=readonly CGO_ENABLED=1 go build -trimpath -o "$W/mm-before" . ) \
    && codesign --force --sign - --options runtime --identifier com.waifucave.moss.core.mount "$W/mm-before" && BEFORE="$W/mm-before"
fi
say before.helper "${BEFORE:-none}"
MMNOW="$MM"
for i in 1 2 3 4 5; do
  for c in none.20 none.150 mount.150 plain none.20.b none.150.b mount.150.b plain.b; do
    if [ "${c%.b}" != "$c" ]; then [ -n "$BEFORE" ] || continue; MM="$BEFORE"; tag=".before"; c=${c%.b}; else MM="$MMNOW"; tag=""; fi
    if [ "$c" = plain ]; then
      far_index
      up --delay-ms 20 --watch mount --read-only
      r=$(cd "$M/repo" && t=$(ms); git status --porcelain >/dev/null 2>&1; echo "git1=$(( $(ms) - t ))ms")
      label="readOnly.plain.git1.delay20ms"
    else
      w=${c%.*}; d=${c#*.}
      up --delay-ms "$d" --watch "$w"
      r=$(cd "$M" && t=$(ms); grep -r -l needle small >/dev/null; echo "grepCold=$(( $(ms) - t ))ms")
      label="grepCold.watch-$w.delay${d}ms"
    fi
    down
    say "rep$i.$label$tag" "$UP $r $(calls_of)"
    stats_of "rep$i.$label$tag" $([ "$i" = 1 ] && echo trace)
  done
done
MM="$MMNOW"
unset MOSS_MOUNT_STATS
say leftAtEnd "$(ours) mounts"
exit 0
