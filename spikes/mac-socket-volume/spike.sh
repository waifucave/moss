#!/bin/bash
# Spike: can MOSS's engine give a bot's Unix sockets a volume of their own (a disk image, mounted with no prompt and no root)?
# CI runner only (a disposable macOS machine, dummy data only). Every fact is one line `SPIKE <key> <value>`; nothing here fails the job
# (a fact that is "it failed" is a result). No sudo anywhere except the rows named "WITHSUDO", which say what root would have bought.
#   bash spikes/mac-socket-volume/spike.sh <bun> <repo root>
BUN="$1"; REPO="$2"
HERE="$REPO/spikes/mac-socket-volume"
W="${RUNNER_TEMP:-/tmp}/v"; rm -rf "$W"; mkdir -p "$W"; W=$(cd "$W" && pwd -P)
ENGINE="$W/engine"; SCRATCH="$W/scratch"; HOMEX="$W/home"; MOSSH="$HOMEX/.moss"; TMPX="$W/tmp"
mkdir -p "$ENGINE" "$SCRATCH" "$HOMEX" "$MOSSH" "$TMPX"
say() { echo "SPIKE $1 $2"; }
ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
to() { local s=$1; shift; perl -e 'alarm shift @ARGV; exec @ARGV or exit 127' "$s" "$@"; }
mounted() { mount | grep -c " on $1 ("; }
trap 'python3 "$HERE/info.py" rule "$W" --detach >/dev/null 2>&1; pkill -f "sock.py serve" 2>/dev/null' EXIT

say env "$(sw_vers -productName) $(sw_vers -productVersion) $(sw_vers -buildVersion) $(uname -m) user=$(id -un) uid=$(id -u) shell=$SHELL"
say env.disk "$(df -h / | tail -1 | tr -s ' ')"
say env.session "console=$(stat -f %Su /dev/console 2>&1) launchctl-gui=$(launchctl print gui/$(id -u) >/dev/null 2>&1 && echo yes || echo no) launchctl-user=$(launchctl print user/$(id -u) >/dev/null 2>&1 && echo yes || echo no)"

# ---------------------------------------------------------------- 1. sparse images: filesystems, smallest sizes, owner, case, timings
for fs in "HFS+" "APFS" "Case-sensitive APFS" "Case-sensitive HFS+"; do
  tag=$(echo "$fs" | tr -c 'A-Za-z0-9\n' '_')
  smallest=""
  for size in 1m 2m 4m 8m 16m 32m 64m 128m; do
    img="$W/t-$tag-$size.sparseimage"; rm -f "$img"
    t0=$(ms); out=$(to 60 hdiutil create -quiet -size $size -type SPARSE -fs "$fs" -volname spike "$img" 2>&1); rc=$?; t1=$(ms)
    if [ $rc -eq 0 ] && [ -f "$img" ]; then
      say "create.$tag.$size" "ok ${t1}-${t0}=$((t1-t0))ms file=$(stat -f %z "$img")B"
      smallest=$size
      mp="$W/mp-$tag-$size"; mkdir -p "$mp"; chmod 700 "$mp"
      t0=$(ms); aout=$(to 60 hdiutil attach -nobrowse -owners on -mountpoint "$mp" "$img" 2>&1); arc=$?; t1=$(ms)
      if [ $arc -eq 0 ]; then
        say "attach.$tag.$size" "ok $((t1-t0))ms mount=[$(mount | grep " on $mp (" | sed 's/^[^ ]* on [^ ]* //')]"
        say "owner.$tag.$size" "mountpoint=[$(stat -f '%Su:%Sg %Sp' "$mp")] owners-enabled=$(mount | grep " on $mp (" | grep -c noowners | sed 's/1/NO/;s/0/yes/') free=$(df -h "$mp" | tail -1 | awk '{print $2"/"$4}')"
        ( cd "$mp" && touch A a 2>/dev/null; say "case.$tag.$size" "files-after-touch-A-a=$(ls | wc -l | tr -d ' ') ($(ls | tr '\n' ' '))"; rm -f A a )
        t0=$(ms); dout=$(to 60 hdiutil detach "$mp" 2>&1); drc=$?; t1=$(ms)
        say "detach.$tag.$size" "rc=$drc $((t1-t0))ms still-mounted=$(mounted "$mp")"
      else
        say "attach.$tag.$size" "FAILED rc=$arc $(echo "$aout" | head -c 200 | tr '\n' ' ')"
      fi
      rm -f "$img"; break
    else
      say "create.$tag.$size" "failed rc=$rc $(echo "$out" | head -c 120 | tr '\n' ' ')"
      rm -f "$img"
    fi
  done
  say "smallest.$tag" "${smallest:-none up to 128m}"
done

# ---------------------------------------------------------------- 1b. below 1 MB: the real smallest size that works (create, attach, a file written), per filesystem
for fs in "HFS+" "APFS" "Case-sensitive APFS" "Case-sensitive HFS+"; do
  tag=$(echo "$fs" | tr -c 'A-Za-z0-9\n' '_')
  for size in 64k 128k 192k 256k 384k 512k 768k; do
    img="$W/s-$tag-$size.sparseimage"; rm -f "$img"; mp="$W/smp-$tag-$size"; mkdir -p "$mp"; chmod 700 "$mp"
    out=$(to 60 hdiutil create -quiet -size $size -type SPARSE -fs "$fs" -volname spike "$img" 2>&1); crc=$?
    if [ $crc -ne 0 ] || [ ! -f "$img" ]; then say "tiny.$tag.$size" "create FAILED rc=$crc $(echo "$out" | head -c 100 | tr '\n' ' ')"; rm -f "$img"; continue; fi
    aout=$(to 60 hdiutil attach -nobrowse -owners on -mountpoint "$mp" "$img" 2>&1); arc=$?
    if [ $arc -ne 0 ]; then say "tiny.$tag.$size" "create ok, attach FAILED rc=$arc $(echo "$aout" | head -c 100 | tr '\n' ' ')"; rm -f "$img"; continue; fi
    w=$( (cd "$mp" && echo hi > f 2>&1 && cat f) 2>&1 | head -c 60 | tr '\n' ' ')
    say "tiny.$tag.$size" "ok; free=$(df -k "$mp" | tail -1 | awk '{print $4}')KiB; write-a-file=[$w]"
    to 60 hdiutil detach "$mp" >/dev/null 2>&1; rm -f "$img"
  done
done

# ---------------------------------------------------------------- 2. the working volume (the engine's bot-socket volume)
IMG="$ENGINE/bot-sockets.sparseimage"; MP="$W/mp"; mkdir -p "$MP"; chmod 700 "$MP"
to 60 hdiutil create -quiet -size 16m -type SPARSE -fs "HFS+" -volname moss-sockets "$IMG" >/dev/null 2>&1; say work.create "rc=$? file=$(stat -f %z "$IMG" 2>/dev/null)B"
t0=$(ms); to 60 hdiutil attach -nobrowse -owners on -mountpoint "$MP" "$IMG" >"$W/attach.out" 2>&1; rc=$?; t1=$(ms)
say work.attach "rc=$rc $((t1-t0))ms mounted=$(mounted "$MP") prompt-or-error=[$(head -c 160 "$W/attach.out" | tr '\n' ' ')]"
say work.volume "owner=[$(stat -f '%Su:%Sg %Sp' "$MP")] mount=[$(mount | grep " on $MP (" | sed 's/^[^ ]* on [^ ]* //')]"
chmod 700 "$MP" 2>&1 | head -c 100; say work.volume.chmod700 "now=[$(stat -f '%Su:%Sg %Sp' "$MP")]"
FSIDM=$(stat -f %d "$MP"); FSIDB=$(stat -f %d "$SCRATCH"); say work.devices "mount-point st_dev=$FSIDM boot-scratch st_dev=$FSIDB (different volumes: $([ "$FSIDM" != "$FSIDB" ] && echo yes || echo NO))"

# ---------------------------------------------------------------- 3. a Unix stream socket on the volume
say socket.on-volume "$(to 20 python3 "$HERE/sock.py" roundtrip "$MP/s.sock" 2>&1 | head -c 200) path-len=${#MP}+7"
rm -f "$MP/s.sock"

# ---------------------------------------------------------------- 4. a sandboxed command cannot detach it (MOSS's own profile, the mount point a write root)
"$BUN" "$HERE/seatbelt.ts" "$HOMEX" "$MOSSH" "$TMPX" "$W/bot.sb" "$SCRATCH" "$MP" "$TMPX" 2>&1 | sed 's/^/SPIKE seatbelt /'
sb() { to 30 sandbox-exec -f "$W/bot.sb" "$@"; }
say sandbox.control "can write the volume: $(sb /bin/sh -c "echo ok > '$MP/probe.txt' && cat '$MP/probe.txt'" 2>&1 | head -c 60) | scratch: $(sb /bin/sh -c "echo ok > '$SCRATCH/probe.txt' && cat '$SCRATCH/probe.txt'" 2>&1 | head -c 60)"
rm -f "$MP/probe.txt" "$SCRATCH/probe.txt"
for c in "/usr/bin/hdiutil detach $MP" "/usr/bin/hdiutil detach -force $MP" "/sbin/umount $MP" "/sbin/umount -f $MP" "/usr/sbin/diskutil unmount $MP" "/usr/sbin/diskutil unmount force $MP"; do
  r=$(sb $c >"$W/sb.out" 2>&1; echo $?)
  say "sandbox.$(echo "$c" | awk '{print $1 "_" $2 "_" $3}' | tr -c 'A-Za-z0-9_\n-' '_')" "rc=$r out=[$(head -c 140 "$W/sb.out" | tr '\n' ' ')] still-mounted=$(mounted "$MP")"
  [ "$(mounted "$MP")" = "0" ] && { say sandbox.WARNING "the sandboxed command unmounted it; remounting"; to 60 hdiutil attach -nobrowse -owners on -mountpoint "$MP" "$IMG" >/dev/null 2>&1; }
done
say sandbox.attach "a sandboxed command attaching an image of its own: rc=$(sb /usr/bin/hdiutil attach -nobrowse -mountpoint "$SCRATCH/own" "$IMG" >"$W/sb.out" 2>&1; echo $?) out=[$(head -c 140 "$W/sb.out" | tr '\n' ' ')]"

# ---------------------------------------------------------------- 5. MOVE-IN: a live listener's socket, its folder, the folder two up, into the volume and into an ordinary folder
ORD="$SCRATCH/ordinary"; mkdir -p "$ORD"
fresh() { rm -rf "$SCRATCH/a"; mkdir -p "$SCRATCH/a/b"; python3 "$HERE/sock.py" serve "$SCRATCH/a/b/sock" >"$W/serve.out" 2>&1 & SERVE=$!; for _ in 1 2 3 4 5 6 7 8 9 10; do grep -q READY "$W/serve.out" && break; sleep 0.2; done; }
stop() { kill "$SERVE" 2>/dev/null; wait "$SERVE" 2>/dev/null; }
# who: "sandbox" or "outside"; what: sock | dir | dir2; into: a destination folder
movein() {
  local who=$1 what=$2 into=$3 label=$4 src dst find
  fresh
  case $what in sock) src="$SCRATCH/a/b/sock"; dst="$into/moved-sock"; find="$dst";; dir) src="$SCRATCH/a/b"; dst="$into/moved-dir"; find="$dst/sock";; dir2) src="$SCRATCH/a"; dst="$into/moved-dir2"; find="$dst/b/sock";; esac
  rm -rf "$dst"
  if [ "$who" = sandbox ]; then out=$(sb /bin/mv "$src" "$dst" 2>&1); rc=$?; else out=$(to 30 /bin/mv "$src" "$dst" 2>&1); rc=$?; fi
  say "movein.$label.$who.$what" "mv rc=$rc out=[$(echo "$out" | head -c 160 | tr '\n' ' ')] dest-exists=$([ -e "$dst" ] && echo yes || echo no) dest-type=[$(ls -ld "$find" 2>&1 | cut -c1 | head -c 4)] dest-connect=[$(to 10 python3 "$HERE/sock.py" ping "$find" 2>&1 | head -c 90)] original-listener-at-old-path=[$(to 10 python3 "$HERE/sock.py" ping "$SCRATCH/a/b/sock" 2>&1 | head -c 60)]"
  stop; rm -rf "$dst" "$SCRATCH/a"
}
for who in sandbox outside; do for what in sock dir dir2; do
  movein $who $what "$MP" volume
  movein $who $what "$ORD" ordinary-folder-the-hole
done; done
# a hard link across the volume boundary
echo data > "$SCRATCH/file.txt"; python3 "$HERE/sock.py" serve "$SCRATCH/lsock" >"$W/serve.out" 2>&1 & SERVE=$!; sleep 1
say link.cross-volume.outside "file: $(ln "$SCRATCH/file.txt" "$MP/lf" 2>&1 | head -c 90) socket: $(ln "$SCRATCH/lsock" "$MP/ls" 2>&1 | head -c 90)"
say link.cross-volume.sandbox "file: $(sb /bin/ln "$SCRATCH/file.txt" "$MP/lf" 2>&1 | head -c 90) socket: $(sb /bin/ln "$SCRATCH/lsock" "$MP/ls" 2>&1 | head -c 90)"
say link.same-volume-control "file: rc=$(ln "$SCRATCH/file.txt" "$ORD/lf" >/dev/null 2>&1; echo $?) socket: rc=$(ln "$SCRATCH/lsock" "$ORD/ls" >/dev/null 2>&1; echo $?)"
say rename.cross-volume "rename(2) of the socket onto the volume (python os.rename): $(python3 -c "
import os,sys
try: os.rename('$SCRATCH/lsock','$MP/rs'); print('renamed')
except OSError as e: print('errno',e.errno,e.strerror)")"
stop; rm -f "$MP/lf" "$MP/ls" "$MP/rs" "$ORD/lf" "$ORD/ls" "$SCRATCH/lsock" "$SCRATCH/file.txt"

# ---------------------------------------------------------------- 6. a no-window context: a LaunchAgent in the gui and in the user domain, doing create/attach/detach on its own
mkdir -p "$W/la"
printf '%s\n' '#!/bin/bash' \
  "O=\"$W/la/out.txt\"; : > \"\$O\"" \
  "echo \"env: uid=\$(id -u) display=\${DISPLAY:-none}\" >> \"\$O\"" \
  "hdiutil create -quiet -size 8m -type SPARSE -fs HFS+ -volname la \"$W/la/la.sparseimage\" >> \"\$O\" 2>&1; echo \"create rc=\$?\" >> \"\$O\"" \
  "mkdir -p \"$W/la/mp\"; chmod 700 \"$W/la/mp\"" \
  "hdiutil attach -nobrowse -owners on -mountpoint \"$W/la/mp\" \"$W/la/la.sparseimage\" >> \"\$O\" 2>&1; echo \"attach rc=\$?\" >> \"\$O\"" \
  "mount | grep \" on $W/la/mp (\" >> \"\$O\" 2>&1" \
  "hdiutil detach \"$W/la/mp\" >> \"\$O\" 2>&1; echo \"detach rc=\$?\" >> \"\$O\"" \
  'echo DONE >> "$O"' > "$W/la/job.sh"
chmod +x "$W/la/job.sh"
for dom in "gui/$(id -u)" "user/$(id -u)"; do
  lab="com.moss.spike.$(echo "$dom" | tr / _)"; pl="$W/la/$lab.plist"
  printf '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>%s</string><key>ProgramArguments</key><array><string>/bin/bash</string><string>%s</string></array><key>RunAtLoad</key><true/></dict></plist>' "$lab" "$W/la/job.sh" > "$pl"
  rm -f "$W/la/out.txt"; rm -rf "$W/la/la.sparseimage"
  b=$(launchctl bootstrap "$dom" "$pl" 2>&1); brc=$?
  for _ in $(seq 1 60); do grep -q DONE "$W/la/out.txt" 2>/dev/null && break; sleep 1; done
  say "launchagent.$(echo "$dom" | tr / _)" "bootstrap rc=$brc [$(echo "$b" | head -c 120 | tr '\n' ' ')] job output: [$(tr '\n' '|' < "$W/la/out.txt" 2>/dev/null | head -c 500)]"
  launchctl bootout "$dom/$lab" >/dev/null 2>&1
done
# the same with the window server out of reach: a clean environment, no controlling terminal
say nowindow.env-i "$(env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/bash -c "hdiutil create -quiet -size 8m -type SPARSE -fs HFS+ -volname ei '$W/ei.sparseimage' && mkdir -p '$W/eimp' && hdiutil attach -nobrowse -owners on -mountpoint '$W/eimp' '$W/ei.sparseimage' >/dev/null && echo attached && hdiutil detach '$W/eimp' >/dev/null && echo detached" </dev/null 2>&1 | tr '\n' ' ' | head -c 250)"
# the nearest things to "no window session": launchctl asuser (as root, which the product does not have: labelled), over ssh localhost
cat > "$W/asuser.sh" <<'EOS'
#!/bin/bash
D="$1"; mkdir -p "$D/mp"; chmod 700 "$D/mp"
hdiutil create -quiet -size 8m -type SPARSE -fs HFS+ -volname au "$D/i.sparseimage" || { echo "create rc=$?"; exit 0; }
out=$(hdiutil attach -nobrowse -owners on -mountpoint "$D/mp" "$D/i.sparseimage" 2>&1); echo "attach rc=$? mounted=$(mount | grep -c " on $D/mp (") out=[$(echo "$out" | head -c 120 | tr '\n' ' ')]"
hdiutil detach "$D/mp" >/dev/null 2>&1; echo "detach mounted-after=$(mount | grep -c " on $D/mp (")"
EOS
chmod +x "$W/asuser.sh"; mkdir -p "$W/au1" "$W/au2" "$W/ssh1"
say asuser.no-sudo "$(to 60 launchctl asuser "$(id -u)" "$W/asuser.sh" "$W/au1" 2>&1 | head -c 300 | tr '\n' '|')"
say WITHSUDO.asuser "(root, which the product has not) $(to 90 sudo -n launchctl asuser "$(id -u)" sudo -n -u "$(id -un)" "$W/asuser.sh" "$W/au2" 2>&1 | head -c 300 | tr '\n' '|')"
say ssh.sshd "remote login listening on 22: $(nc -z -G 2 127.0.0.1 22 >/dev/null 2>&1 && echo yes || echo no); keys: $(ls ~/.ssh 2>/dev/null | tr '\n' ' ')"
mkdir -p ~/.ssh; chmod 700 ~/.ssh; ssh-keygen -q -t ed25519 -N "" -f "$W/sshkey" >/dev/null 2>&1; cat "$W/sshkey.pub" >> ~/.ssh/authorized_keys; chmod 600 ~/.ssh/authorized_keys
say ssh.attach "$(to 60 ssh -i "$W/sshkey" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=5 "$(id -un)@localhost" "$W/asuser.sh" "$W/ssh1" 2>&1 | head -c 300 | tr '\n' '|')"
rm -f "$W/ei.sparseimage"

# ---------------------------------------------------------------- 7. a RAM-backed image: attach -nomount ram://, then a filesystem on it
t0=$(ms); RDEV=$(to 30 hdiutil attach -nomount ram://32768 2>"$W/ram.err" | awk '{print $1}' | head -1); t1=$(ms)
say ram.attach "dev=[$RDEV] $((t1-t0))ms err=[$(head -c 120 "$W/ram.err" | tr '\n' ' ')]"
if [ -n "$RDEV" ]; then
  say ram.node "$(ls -l "$RDEV" 2>&1)"
  say ram.newfs_hfs "rc=$(to 30 newfs_hfs -v ramvol "$RDEV" >"$W/ram.out" 2>&1; echo $?) out=[$(head -c 140 "$W/ram.out" | tr '\n' ' ')]"
  say ram.diskutil-erase "rc=$(to 60 diskutil eraseVolume HFS+ ramvol "$RDEV" >"$W/ram.out" 2>&1; echo $?) out=[$(head -c 160 "$W/ram.out" | tr '\n' ' ')]"
  mkdir -p "$W/rammp"; say ram.mount "rc=$(to 30 mount -t hfs -o nobrowse "$RDEV" "$W/rammp" >"$W/ram.out" 2>&1; echo $?) out=[$(head -c 140 "$W/ram.out" | tr '\n' ' ')]"
  say ram.where-erase-mounted "[$(mount | grep "^${RDEV}s" | head -2 | sed 's/^[^ ]* on //' | tr '\n' '|')]"
  say ram.unmount "rc=$(to 30 diskutil unmount "${RDEV}s1" >"$W/ram.out" 2>&1; echo $?) out=[$(head -c 100 "$W/ram.out" | tr '\n' ' ')]"
  say ram.mount-at-chosen "diskutil mount -mountPoint: rc=$(to 30 diskutil mount -mountPoint "$W/rammp" "${RDEV}s1" >"$W/ram.out" 2>&1; echo $?) out=[$(head -c 120 "$W/ram.out" | tr '\n' ' ')] mounted-there=$(mounted "$W/rammp") flags=[$(mount | grep " on $W/rammp (" | sed 's/^[^ ]* on [^ ]* //')]"
  say ram.socket "$(to 20 python3 "$HERE/sock.py" roundtrip "$W/rammp/s.sock" 2>&1 | head -c 100)"
  say ram.sandbox-detach "sandboxed umount -f: rc=$(sb /sbin/umount -f "$W/rammp" >/dev/null 2>&1; echo $?) still-mounted=$(mounted "$W/rammp") (profile roots were the volume's folder: see sandbox rows)"
  if sudo -n true 2>/dev/null; then
    say WITHSUDO.ram.newfs_hfs "rc=$(to 30 sudo -n newfs_hfs -v ramvol "$RDEV" >"$W/ram.out" 2>&1; echo $?) (the product has no root: this only says what root would have bought)"
  fi
  to 30 hdiutil detach "$RDEV" >/dev/null 2>&1; say ram.detach "rc=$? attached-after=$(hdiutil info | grep -c "$RDEV")"
fi

# ---------------------------------------------------------------- 8. AFTER A CRASH: the attaching process killed hard; a later process finds the image from facts a bot cannot write
rm -rf "$W/crash"; mkdir -p "$W/crash"; CIMG="$ENGINE/crash.sparseimage"; CMP="$W/crash/mp"; mkdir -p "$CMP"; chmod 700 "$CMP"
to 60 hdiutil create -quiet -size 8m -type SPARSE -fs HFS+ -volname crash "$CIMG" >/dev/null 2>&1
# (a) the attaching process (a shell that ran hdiutil attach and stays alive) killed with -9 once the image is attached
bash -c 'hdiutil attach -nobrowse -owners on -mountpoint "$1" "$2" >/dev/null 2>&1; sleep 300' x "$CMP" "$CIMG" & ATT=$!
for _ in $(seq 1 100); do [ "$(mounted "$CMP")" = "1" ] && break; sleep 0.2; done
say crash.a.before-kill "attached=$(mounted "$CMP")"
kill -9 $ATT 2>/dev/null; wait $ATT 2>/dev/null; sleep 3
say crash.a.after-kill "the attaching shell killed with -9: image still attached=$(mounted "$CMP") (1 = it stays attached and nothing detaches it)"
# (b) hdiutil itself killed with -9 a tenth of a second after it started (mid-attach), three times
for k in 1 2 3; do
  [ "$(mounted "$CMP")" = "1" ] && python3 "$HERE/info.py" rule "$ENGINE" --detach >/dev/null 2>&1
  hdiutil attach -nobrowse -owners on -mountpoint "$CMP" "$CIMG" >/dev/null 2>&1 & H=$!; sleep 0.1; kill -9 $H 2>/dev/null; wait $H 2>/dev/null; sleep 3
  say "crash.b.$k" "hdiutil killed 0.1 s into the attach: mounted=$(mounted "$CMP") attached-images-of-the-engine-folder=$(python3 "$HERE/info.py" rule "$ENGINE" | wc -l | tr -d ' ')"
done
[ "$(mounted "$CMP")" = "0" ] && to 60 hdiutil attach -nobrowse -owners on -mountpoint "$CMP" "$CIMG" >/dev/null 2>&1
say crash.attached-for-the-rest "$(mounted "$CMP")"
say crash.hdiutil-info "$(python3 "$HERE/info.py" list | sed "s#$W#<w>#g" | tr '\n' '|')"
say crash.rule-finds "$(python3 "$HERE/info.py" rule "$ENGINE" "$CMP" | tr '\n' ' ') (engine-only folder $ENGINE, recorded mount point $CMP)"
say crash.rule-misses-other-folder "$(python3 "$HERE/info.py" rule "$W/elsewhere-nonexistent" "$CMP" | wc -l | tr -d ' ') devices for a folder the image is not in"
# a sandboxed command cannot change what hdiutil info reports for it
before=$(python3 "$HERE/info.py" list | sed "s#$W#<w>#g")
sb /bin/mv "$CIMG" "$SCRATCH/moved.sparseimage" >"$W/sb.out" 2>&1; mrc=$?
sb /bin/sh -c "rm -f '$CIMG'; ln -s /dev/null '$ENGINE/x'; cp /dev/null '$ENGINE/y'" >>"$W/sb.out" 2>&1
sb /usr/bin/hdiutil detach "$CMP" >>"$W/sb.out" 2>&1
after=$(python3 "$HERE/info.py" list | sed "s#$W#<w>#g")
say crash.sandbox-cannot-change-info "mv-of-the-backing-file rc=$mrc (the engine folder is no write root); image file still there=$([ -f "$CIMG" ] && echo yes || echo NO); info unchanged=$([ "$before" = "$after" ] && echo yes || echo NO)"
say crash.detach-by-rule "$(python3 "$HERE/info.py" rule "$ENGINE" "$CMP" --detach | tr '\n' ' ') mounted-after=$(mounted "$CMP")"
rm -f "$CIMG"

# ---------------------------------------------------------------- 9. disk use of idle sparse images, and many attached at once
rm -rf "$W/many"; mkdir -p "$W/many"
N=${MANY:-20}
t0=$(ms); for i in $(seq 1 $N); do to 60 hdiutil create -quiet -size 16m -type SPARSE -fs HFS+ -volname "m$i" "$W/many/i$i.sparseimage" >/dev/null 2>&1; done; t1=$(ms)
say many.create "$N images x 16m: $((t1-t0))ms total, du=$(du -sk "$W/many" | awk '{print $1}')KB apparent-each=$(stat -f %z "$W/many/i1.sparseimage")B"
t0=$(ms); okc=0; first=""; for i in $(seq 1 $N); do mkdir -p "$W/many/m$i"; chmod 700 "$W/many/m$i"; s=$(ms); if to 60 hdiutil attach -nobrowse -owners on -mountpoint "$W/many/m$i" "$W/many/i$i.sparseimage" >/dev/null 2>"$W/many/err$i"; then okc=$((okc+1)); else first="${first}#$i:$(head -c 80 "$W/many/err$i" | tr '\n' ' ') "; fi; [ $i -eq 1 ] && say many.attach-first "$(( $(ms)-s ))ms"; [ $i -eq $N ] && say many.attach-last "$(( $(ms)-s ))ms"; done; t1=$(ms)
say many.attach "$okc of $N attached in $((t1-t0))ms; failures: ${first:-none}"
say many.state "mount lines for them=$(mount | grep -c "$W/many/m") hdiutil-info-images=$(hdiutil info | grep -c '^image-path') df-lines=$(df | wc -l | tr -d ' ') idle-load=$(uptime | sed 's/.*load averages*: //')"
say many.du-after-attach "du=$(du -sk "$W/many" | awk '{print $1}')KB"
# more, until one fails or 60
extra=0; for i in $(seq $((N+1)) 60); do mkdir -p "$W/many/m$i"; to 60 hdiutil create -quiet -size 8m -type SPARSE -fs HFS+ -volname "m$i" "$W/many/i$i.sparseimage" >/dev/null 2>&1; if to 60 hdiutil attach -nobrowse -owners on -mountpoint "$W/many/m$i" "$W/many/i$i.sparseimage" >/dev/null 2>"$W/many/err$i"; then extra=$((extra+1)); else say many.limit "attach #$i failed: $(head -c 160 "$W/many/err$i" | tr '\n' ' ')"; break; fi; done
say many.extra "$extra more attached beyond $N (60 is the cap tried)"
t0=$(ms); python3 "$HERE/info.py" rule "$W/many" --detach >/dev/null 2>&1; t1=$(ms)
say many.detach-all "$((t1-t0))ms; left mounted: $(mount | grep -c "$W/many/m")"
say done "$(date -u +%FT%TZ)"
