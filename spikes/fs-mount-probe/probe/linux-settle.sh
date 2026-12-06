#!/bin/bash
# Lane FS, the two unproven Linux items of mechanism A (docs/research/cross-computer-mount-facts.md), on a STOCK Ubuntu
# (kernel.apparmor_restrict_unprivileged_userns stays 1 from start to end):
#   1. why every write inside the namespace got EACCES, and that the fix works;
#   2. the AppArmor entry the launcher needs, and what MOSS's own fence (bwrap, no --unshare-user) and the agent runtime's
#      (--unshare-user --disable-userns --cap-drop ALL) get when they run under it.
# Runs as the runner (sudo) and drives everything as the standard account FSP_ACTOR. Prints one "[settle] key=value" per fact.
set -u
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${MOSS_FS_MOUNT_PROBE:-}" = 1 ] || { echo "runner only"; exit 2; }
A="$FSP_ACTOR"; BIN="$FSP_BIN"; FAR="$FSP_FAR"; H="$FSP_ACTOR_HOME"
SCR="$H/.moss-sim/scratch/bot1"; M="$SCR/home/Studio"
REPO="${GITHUB_WORKSPACE:?}"
say() { printf '[settle] %s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-900)"; }
asA() { sudo -n -u "$A" -H timeout "${2:-60}" bash -c "$1" 2>&1; echo "rc=$?"; }
F="$BIN/fused -ns -root $FAR -mnt $M"
# What MOSS's own fence passes (fence/linux-bwrap.ts: no --unshare-user, no --cap-drop), with the scratch as a write root.
MOSSBW="bwrap --die-with-parent --new-session --unshare-net --unshare-pid --unshare-ipc --unshare-uts --ro-bind / / --dev /dev --proc /proc --bind $SCR $SCR --"
# What the agent runtime's sandbox passes (clover-agent-sdk sandbox/linux-bwrap.ts).
RTBW="bwrap --die-with-parent --new-session --unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup-try --unshare-user --disable-userns --unshare-net --cap-drop ALL --ro-bind / / --dev /dev --proc /proc --bind $SCR $SCR --"
INSIDE='id -u; grep -E "^(CapEff|NoNewPrivs)" /proc/self/status; cat /proc/self/attr/current 2>/dev/null; echo; cat '"$M"'/stat.txt; echo w > '"$M"'/w-$RANDOM.txt && echo WROTE; umount '"$M"' 2>&1 && echo UMOUNTED; umount -l '"$M"' 2>&1 && echo LAZY-UMOUNTED; ls '"$M"' | head -3'

say restrictionAtStart "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)"
say os "$(. /etc/os-release; echo "$PRETTY_NAME"; uname -r; bwrap --version)"
say bwrapProfilesBefore "$(sudo aa-status 2>/dev/null | grep -i -E 'bwrap|unpriv' | tr -s ' ')"

# The far disk: its root keeps group root (as a real far computer's folders can have any owner); one folder is the user's.
sudo install -d -o "$A" -g "$A" "$FAR/sub"
echo hi | sudo -u "$A" tee "$FAR/stat.txt" "$FAR/sub/stat.txt" >/dev/null
sudo -u "$A" mkdir -p "$M"
say farOwners "$(stat -c '%n %U:%G %a' "$FAR" "$FAR/sub" "$FAR/stat.txt")"

# ---- 2a. No AppArmor entry for the launcher: what Ubuntu's restriction does to it.
say noProfile.selfMap "$(asA "$F -owner -- true")"
say noProfile.rootMap "$(asA "$F -nsmap root -owner -- true")"

# The launcher's entry: the same shape as MOSS's Electron entry (packaging/linux/apparmor-profile).
sudo tee /etc/apparmor.d/fsprobe-mount >/dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>
profile fsprobe-mount $BIN/fused flags=(unconfined) {
  userns,
}
EOF
say launcherProfileLoad "$(sudo apparmor_parser -r /etc/apparmor.d/fsprobe-mount 2>&1; echo rc=$?)"

# ---- 1. The writes: the far root's group is root, which the namespace's one-id map can't name.
say write.noOverride "$(asA "$F -- bash -c 'id; stat -c \"root %u:%g\" $M; stat -c \"sub %u:%g\" $M/sub; touch $M/at-root.txt && echo ROOT-OK; touch $M/sub/in-sub.txt && echo SUB-OK'")"
say write.withOwnerOverride "$(asA "$F -owner -- bash -c 'stat -c \"root %u:%g\" $M; touch $M/at-root.txt && echo ROOT-OK; touch $M/sub/in-sub2.txt && echo SUB-OK'")"
say write.onFar "$(ls -ln "$FAR" "$FAR/sub" | tr -s ' ')"
# Every write shape a command needs, through the launcher.
say write.shapes "$(asA "$F -owner -- bash -c '
  cd $M && printf 0123456789 > o.txt && printf AB | dd of=o.txt bs=1 seek=4 conv=notrunc status=none && echo offset=\$(cat o.txt)
  truncate -s 3 o.txt && echo truncate=\$(cat o.txt)
  mv o.txt r.txt && echo rename=\$(ls r.txt)
  set -o noclobber; printf x > excl.txt && { printf y > excl.txt 2>/dev/null && echo excl=BROKEN || echo excl=refused; }
  mkdir -p d/e && echo mkdir=ok; rm -r d excl.txt r.txt && echo delete=ok'")"

# ---- 2b. The fences inside the launcher's namespace. First with MOSS's bwrap profile in place, as the packages install it.
sed -n '/^APPARMOR_DIR=/,/^# --- bwrap_profile end/p' "$REPO/packaging/linux/after-install.sh" > /tmp/fsprobe-bwp.sh
say mossBwrapProfile "$(sudo bash -c 'source /tmp/fsprobe-bwp.sh && bwrap_profile_reconcile' 2>&1; sudo aa-status 2>/dev/null | grep -i -E 'bwrap' | tr -s ' ')"
for map in self root; do
  say "fence.moss.$map" "$(asA "$F -nsmap $map -owner -- $MOSSBW bash -c '$INSIDE'")"
  say "fence.runtime.$map" "$(asA "$F -nsmap $map -owner -- $RTBW bash -c '$INSIDE'")"
done
# The launcher's own command, no bwrap: what a command started by it holds.
say launcherChildCaps "$(asA "$F -owner -- bash -c 'id -u; grep -E \"^(CapEff|CapPrm|CapAmb)\" /proc/self/status; umount $M 2>&1 && echo UMOUNTED'")"

# ---- Why a write from inside bwrap fails with the self map: the mount as bwrap's command sees it, the errno, and
# whether the CREATE reaches the server at all (the server's own request log).
DIAG='grep fuse.fsprobe /proc/self/mountinfo; python3 -c "import os,errno
for p in [\"'"$M"'/diag-root.txt\", \"'"$M"'/sub/diag-sub.txt\"]:
  try: os.close(os.open(p, os.O_CREAT|os.O_WRONLY)); print(\"ok\", p)
  except OSError as e: print(errno.errorcode[e.errno], p)"'
for map in self root; do
  say "diag.$map.launcherOnly" "$(asA "$F -nsmap $map -owner -- bash -c '$DIAG'")"
  out="$(asA "$F -nsmap $map -owner -debug -- $MOSSBW bash -c '$DIAG'" 120)"
  say "diag.$map.mossFence" "$(printf '%s\n' "$out" | grep -v -E '^[0-9/: .]*(rx|tx) ' )"
  say "diag.$map.mossFence.serverSaw" "$(printf '%s\n' "$out" | grep -E -A1 'CREATE|MKNOD|"diag' | head -16)"
  say "diag.$map.runtimeFence" "$(asA "$F -nsmap $map -owner -- $RTBW bash -c '$DIAG'")"
done

# The fix for the self map: the launcher stats the mount root before the command, so the kernel's root inode takes the
# owner the helper reports (the namespace's own ids) instead of the 0 it starts with.
say fix.selfStatRoot.launcherOnly "$(asA "$F -owner -statroot -- bash -c '$DIAG'")"
say fix.selfStatRoot.mossFence "$(asA "$F -owner -statroot -- $MOSSBW bash -c '$INSIDE'")"
say fix.selfStatRoot.runtimeFence "$(asA "$F -owner -statroot -- $RTBW bash -c '$INSIDE'")"
# What the launcher's unconfined-flag entry hands to what it starts directly (no bwrap between): a user namespace with
# capabilities, which Ubuntu's restriction otherwise strips.
say leak.directChildUserns "$(asA "$F -owner -statroot -- unshare -Ur grep CapEff /proc/self/status")"
say leak.underBwrapUserns "$(asA "$F -owner -statroot -- $MOSSBW unshare -Ur grep CapEff /proc/self/status")"
# A confined entry instead: the launcher may make its namespace and mount FUSE, and may start only bwrap, under bwrap's
# own profile (px). Attached to a copy of the binary, so the unconfined entry above stays as it is.
sudo cp "$BIN/fused" "$BIN/fused-c"
sed -e "s#@BIN@#$BIN#g" -e "s#@FAR@#$FAR#g" -e "s#@HOME@#$H#g" "$REPO/spikes/fs-mount-probe/probe/fsprobe-mount-c.apparmor" | sudo tee /etc/apparmor.d/fsprobe-mount-c >/dev/null
say confined.load "$(sudo apparmor_parser -r /etc/apparmor.d/fsprobe-mount-c 2>&1; echo rc=$?)"
FC="$BIN/fused-c -ns -root $FAR -mnt $M"
say confined.mossFence "$(asA "$FC -owner -statroot -- $MOSSBW bash -c '$INSIDE'")"
say confined.runtimeFence "$(asA "$FC -owner -statroot -- $RTBW bash -c '$INSIDE'")"
say confined.directChild "$(asA "$FC -owner -statroot -- /bin/echo ran")"
say confined.denials "$(sudo journalctl -k --since '-3min' 2>/dev/null | grep 'apparmor="DENIED"' | grep fsprobe-mount-c | grep -o -E 'operation="[^"]*"|name="[^"]*"|requested_mask="[^"]*"|capname="[^"]*"' | paste -sd' ' | cut -c1-800)"

# ---- Outside, while the command runs; and nothing left after it.
sudo -n -u "$A" -H bash -c "$F -owner -- sleep 8" >/tmp/fsprobe-bg.txt 2>&1 &
sleep 3
say outside.sameUserList "$(asA "ls -A $M | wc -l; grep -c fuse.fsprobe /proc/self/mountinfo")"
say outside.anyProcessMountinfo "$(sudo bash -c 'grep -l fuse.fsprobe /proc/[0-9]*/mountinfo 2>/dev/null | wc -l')"
wait
say outside.afterEnd "$(sudo bash -c 'grep -l fuse.fsprobe /proc/[0-9]*/mountinfo 2>/dev/null | wc -l'); $(cat /tmp/fsprobe-bg.txt | head -2)"

# ---- Without MOSS's bwrap profile: the fences inside the launcher on a stock Ubuntu that has none.
sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap >/dev/null 2>&1; sudo rm -f /etc/apparmor.d/moss-bwrap
say noMossBwrapProfile "$(sudo aa-status 2>/dev/null | grep -i -E 'bwrap' | tr -s ' ')"
say fence.moss.self.noBwrapProfile "$(asA "$F -owner -- $MOSSBW bash -c '$INSIDE'")"
say fence.runtime.self.noBwrapProfile "$(asA "$F -owner -- $RTBW bash -c '$INSIDE'")"

say restrictionAtEnd "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)"
exit 0
