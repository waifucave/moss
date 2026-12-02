#!/bin/bash
# macOS runner only: the macOS moss-mount end to end against lane XC's fake holder (served by native/mount/ci/holder.ts,
# which can also send the engine's notes), as the runner's ordinary user. Prints "[mac] key=value" lines.
#   e2e.sh <moss-mount> <bun>
set -u
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${MOSS_FS_MOUNT_PROBE:-}" = 1 ] || { echo "runner only"; exit 2; }
MM="$1"; BUN="$2"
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
say leftAtEnd "$(ours) mounts"
exit 0
