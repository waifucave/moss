#!/bin/bash
# macOS runner only: fmount_nfs's rows (see fmount_nfs.c). Prints "[fmount] key=value" lines. Every row has its own
# loopback server (its export takes ONE MOUNT), run as the runner's own ordinary user like the probe itself.
set -u
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${MOSS_FS_MOUNT_PROBE:-}" = 1 ] || { echo "runner only"; exit 2; }
BIN="$1"; NFSD="$2"
say() { printf '[fmount] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-1500)"; }
say os "$(sw_vers -productVersion) $(sw_vers -buildVersion) $(uname -m); user $(id -un) uid $(id -u)"
W="$HOME/fsx"; rm -rf "$W"; mkdir -p "$W/far" "$W/scratch/home/Studio" "$W/elsewhere/Studio"; chmod 700 "$W/scratch"
echo hello-from-far > "$W/far/hello.txt"
SP=""
server() { # a fresh loopback server: PORT, EXPORT
  [ -n "$SP" ] && kill "$SP" 2>/dev/null
  rm -f "$W/nfsd.json"
  "$NFSD" -root "$W/far" > "$W/nfsd.json" 2>>"$W/nfsd.log" &
  SP=$!
  for _ in $(seq 1 100); do [ -s "$W/nfsd.json" ] && break; sleep 0.1; done
  PORT=$(sed -E 's/.*"port":([0-9]+).*/\1/' "$W/nfsd.json"); EXPORT=$(sed -E 's/.*"export":"([^"]+)".*/\1/' "$W/nfsd.json")
}
ours() { mount | grep -c " on $W/" ; }
clean() { mount | grep " on $W/" | sed -E 's/^.* on (.*) \(nfs.*$/\1/' | while read -r m; do umount -f "$m" 2>/dev/null; done; }
hide() { sed "s|$EXPORT|<export>|g"; }
di() { stat -f '%d:%i' "$1"; }
EXP="$(di "$W/scratch"),$(di "$W/scratch/home"),$(di "$W/scratch/home/Studio")"

# 1. As the ordinary user, onto the handle (the folders as the engine made them); held 5 s while another program of
# the person reads through the path; then unmounted from inside the held `home`.
server
say server "port=$PORT (no privileged port), export-length=${#EXPORT}"
( sleep 2; say whileMounted "$(cat "$W/scratch/home/Studio/hello.txt" 2>&1) table: $(mount | grep "$W/scratch/home/Studio" | hide)" ) &
BG=$!
say byHandle "$(FMOUNT_HOLD=5 "$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" "$EXP" 2>&1 | hide; echo "rc=${PIPESTATUS[0]}")"
wait $BG
say leftAfter "$(ours) mounts"
# The export takes one MOUNT: a second one (another process of the person) is refused.
say secondMount "$(/sbin/mount_nfs -o vers=3,tcp,port=$PORT,mountport=$PORT,soft,noresvport,nobrowse 127.0.0.1:$EXPORT "$W/elsewhere/Studio" 2>&1 | hide; echo "rc=$?") mounts=$(ours)"
clean

# 1b. home swapped for a link WHILE the mount is up, pointing at another folder of the person's that holds a mount of
# its own: the unmount from inside the held folder takes down ours and nothing else.
server; P1=$PORT; E1=$EXPORT
S1=$SP; SP=""   # kept running: the next server() must not stop it
server; P2=$PORT; E2=$EXPORT
/sbin/mount_nfs -o vers=3,tcp,port=$P2,mountport=$P2,soft,noresvport,nobrowse 127.0.0.1:$E2 "$W/elsewhere/Studio" >/dev/null 2>&1
( sleep 2; mv "$W/scratch/home" "$W/scratch/home.real" 2>&1 && ln -s "$W/elsewhere" "$W/scratch/home"; echo "swap rc=$?" ) > "$W/swap.txt" &
BG=$!
say swappedWhileUp "$(FMOUNT_HOLD=4 "$BIN" "$W/scratch" Studio "$P1" "$E1" 2>&1 | sed "s|$E1|<export>|g"; echo "rc=${PIPESTATUS[0]}") $(wait $BG; cat "$W/swap.txt") ours=$(mount | grep -c " on $W/scratch/home.real/Studio ") theirs=$(mount | grep -c " on $W/elsewhere/Studio ")"
[ -L "$W/scratch/home" ] && { rm "$W/scratch/home"; mv "$W/scratch/home.real" "$W/scratch/home"; }
kill "$S1" 2>/dev/null
clean

# 1c. While a mount is up: what else can reach the server's port. A second TCP connection from another program of the
# person (the probe's server still accepts it; the helper's must not), and the same from a command whose Seatbelt
# profile denies the network (MOSS's fence for a command without network).
server
( FMOUNT_HOLD=5 "$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" > "$W/hold.txt" 2>&1 ) &
BG=$!
sleep 2
say port.secondConnection "$(nc -z -G 2 127.0.0.1 "$PORT" 2>&1; echo "rc=$?")"
say port.fromSandboxNoNetwork "$(sandbox-exec -p '(version 1)(allow default)(deny network*)' nc -z -G 2 127.0.0.1 "$PORT" 2>&1; echo "rc=$?")"
say port.fromSandboxNoNetwork.readMount "$(sandbox-exec -p '(version 1)(allow default)(deny network*)' cat "$W/scratch/home/Studio/hello.txt" 2>&1; echo "rc=$?")"
say mntfromVisible "$(mount | grep -c "$EXPORT") (the export path is in the mount table every process reads)"
wait $BG
clean

# 2. home swapped for a link BEFORE the mount: refused, nothing mounted anywhere, the other folder untouched.
server
mv "$W/scratch/home" "$W/scratch/home.real"; ln -s "$W/elsewhere" "$W/scratch/home"
say swappedHome "$("$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" 2>&1 | hide; echo "rc=${PIPESTATUS[0]}") mountsAnywhere=$(ours) elsewhere=$(ls -A "$W/elsewhere/Studio" | wc -l | tr -d ' ')"
rm "$W/scratch/home"; mv "$W/scratch/home.real" "$W/scratch/home"
clean

# 3. The point replaced by another folder (no link): its dev:ino isn't the one the engine made.
server
mv "$W/scratch/home/Studio" "$W/scratch/home/Studio.old"; mkdir "$W/scratch/home/Studio"
say expectReplaced "$("$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" "$EXP" 2>&1 | hide; echo "rc=${PIPESTATUS[0]}") mountsAnywhere=$(ours)"
rmdir "$W/scratch/home/Studio"; mv "$W/scratch/home/Studio.old" "$W/scratch/home/Studio"
clean

# 4. A folder in use as a mount point can't be renamed away meanwhile (the last name the unmount resolves).
server
( FMOUNT_HOLD=4 "$BIN" "$W/scratch" Studio "$PORT" "$EXPORT" > "$W/hold.txt" 2>&1 ) &
BG=$!
sleep 2
say renamePointWhileUp "$(mv "$W/scratch/home/Studio" "$W/scratch/home/Studio.moved" 2>&1; echo "rc=$?")"
wait $BG
say renamePointWhileUp.helper "$(hide < "$W/hold.txt")"
[ -d "$W/scratch/home/Studio.moved" ] && mv "$W/scratch/home/Studio.moved" "$W/scratch/home/Studio"
clean
[ -n "$SP" ] && kill "$SP" 2>/dev/null
say nfsdLog "$(tail -3 "$W/nfsd.log")"
say leftAtEnd "$(ours) mounts"
exit 0
