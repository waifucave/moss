#!/bin/bash
# macOS runner only: fmount_nfs's rows (see fmount_nfs.c). Prints "[fmount] key=value" lines.
set -u
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${MOSS_FS_MOUNT_PROBE:-}" = 1 ] || { echo "runner only"; exit 2; }
BIN="$1"; NFSD="$2"
say() { printf '[fmount] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-1500)"; }
say os "$(sw_vers -productVersion) $(sw_vers -buildVersion) $(uname -m)"
W="$HOME/fsx"; rm -rf "$W"; mkdir -p "$W/far" "$W/scratch/home/Studio" "$W/elsewhere/Studio"; chmod 700 "$W/scratch"
echo hello-from-far > "$W/far/hello.txt"
"$NFSD" -root "$W/far" > "$W/nfsd.json" 2>"$W/nfsd.log" &
NP=$!
for _ in $(seq 1 100); do [ -s "$W/nfsd.json" ] && break; sleep 0.1; done
PORT=$(sed -E 's/.*"port":([0-9]+).*/\1/' "$W/nfsd.json"); EXPORT=$(sed -E 's/.*"export":"([^"]+)".*/\1/' "$W/nfsd.json")
say server "port=$PORT export-length=${#EXPORT}"
di() { stat -f '%d:%i' "$1"; }
EXP="$(di "$W/scratch"),$(di "$W/scratch/home"),$(di "$W/scratch/home/Studio")"

# 1. As the ordinary user, onto the handle; held 5 s while another program reads through the path.
( sleep 2; say whileMounted "$(cat "$W/scratch/home/Studio/hello.txt" 2>&1; mount | grep -c " on $W/scratch/home/Studio ") table: $(mount | grep "$W/scratch/home/Studio" | sed "s|$EXPORT|<export>|")" ) &
say byHandle "$(FMOUNT_HOLD=5 "$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" "$EXP" 2>&1 | sed "s|$EXPORT|<export>|g"; echo "rc=${PIPESTATUS[0]}")"
wait $!
say leftAfter "$(mount | grep -c "$W/") mounts"

# 2. home swapped for a link to another folder of the person's: refused, nothing mounted anywhere.
mv "$W/scratch/home" "$W/scratch/home.real"; ln -s "$W/elsewhere" "$W/scratch/home"
say swappedHome "$("$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" 2>&1; echo "rc=$?") mountsAnywhere=$(mount | grep -c "$W/") elsewhere=$(ls -A "$W/elsewhere/Studio" | wc -l | tr -d ' ')"
rm "$W/scratch/home"; mv "$W/scratch/home.real" "$W/scratch/home"

# 3. The point replaced by another folder (no link): its dev:ino isn't the one the engine made.
mv "$W/scratch/home/Studio" "$W/scratch/home/Studio.old"; mkdir "$W/scratch/home/Studio"
say expectReplaced "$("$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" "$EXP" 2>&1; echo "rc=$?") mountsAnywhere=$(mount | grep -c "$W/")"
rmdir "$W/scratch/home/Studio"; mv "$W/scratch/home/Studio.old" "$W/scratch/home/Studio"

# 4. mount_nfs itself, for comparison (the path form), and what it says about its own call.
say mountNfsPath "$(/sbin/mount_nfs -o vers=3,tcp,port=$PORT,mountport=$PORT,soft,intr,noresvport,nobrowse,locallocks 127.0.0.1:$EXPORT "$W/scratch/home/Studio" 2>&1; echo "rc=$?"; mount | grep "$W/scratch/home/Studio" | sed "s|$EXPORT|<export>|"; umount "$W/scratch/home/Studio" 2>&1)"
kill "$NP" 2>/dev/null
say nfsdLog "$(tail -3 "$W/nfsd.log")"
exit 0
