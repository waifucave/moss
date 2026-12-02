#!/bin/bash
# CI only, on a GitHub Ubuntu runner with passwordless sudo: the mount launcher from THIS checkout, installed as a test
# fixture for jobs whose rows need a real one (the engine's real-bubblewrap rows in core · linux):
#   1. built the way the package build builds it (scripts/build-packages.ts MOUNT_BUILD);
#   2. installed root-owned at a test path that passes root-path.sh: under /usr/libexec, never /opt (world-writable on
#      GitHub's runners);
#   3. when Ubuntu's restriction is on, an AppArmor entry for THAT path only, named moss-test-mount-launcher so it can't
#      be mistaken for the product's (moss-code-mount, moss-app-mount), plus bubblewrap's profile as the packages
#      install it (packaging/linux/after-install.sh decides: Ubuntu's own, or ours);
#   4. checked: the entry loaded (aa-loaded.sh), and one real mount through the launcher, seen inside bubblewrap by type
#      and source (the mini holder answers as the engine would);
#   5. the installed path printed as the LAST line of stdout, for the caller's MOSS_TEST_MOUNT_LAUNCHER (everything else
#      goes to stderr).
# Each step says its name; a failure names the step and exits non-zero.
#   bash native/mount/ci/install-for-tests.sh            (from anywhere; the checkout is found from this file)
set -uo pipefail
# 0. Only on a CI runner: it installs a root-owned program, writes /etc/apparmor.d and loads profiles.
. "$(dirname "$0")/ci-only.sh"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
DIR=/usr/libexec/moss-test-mount
MM="$DIR/moss-mount"
PROFILE=moss-test-mount-launcher
step=""
say() { echo "install-for-tests: $*" >&2; }
begin() { step="$1"; say "$step"; }
fail() { echo "::error::install-for-tests: $step: $*" >&2; exit 1; }

begin "1. build (cargo build --release --locked, as the package build does)"
command -v cargo > /dev/null || fail "cargo is not on PATH"
cargo build --release --locked --manifest-path "$repo/native/mount/Cargo.toml" >&2 || fail "cargo build failed"
built="$repo/native/mount/target/release/moss-mount"
[ -x "$built" ] || fail "no $built after the build"

begin "2. install root-owned at $MM"
sudo install -d -m 0755 -o root -g root "$DIR" || fail "install -d $DIR"
sudo install -m 0755 -o root -g root "$built" "$MM" || fail "install $MM"
[ "$(stat -c '%a %U %G' "$MM")" = "755 root root" ] || fail "$MM is $(stat -c '%a %U %G' "$MM"), not 755 root root"
bash "$here/root-path.sh" "$MM" >&2 || fail "$MM is not on a path root alone can change (root-path.sh above names the folder)"

restricted="$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)"
if [ "$restricted" = 1 ]; then
  begin "3. AppArmor: $PROFILE for $MM only, and bubblewrap's profile as the packages install it"
  printf '%s\n' 'abi <abi/4.0>,' 'include <tunables/global>' "profile $PROFILE $MM flags=(unconfined) {" '  userns,' '}' \
    | sudo tee "/etc/apparmor.d/$PROFILE" > /dev/null || fail "writing /etc/apparmor.d/$PROFILE"
  sudo apparmor_parser --replace "/etc/apparmor.d/$PROFILE" >&2 || fail "apparmor_parser --replace /etc/apparmor.d/$PROFILE"
  bwp="$(mktemp)"
  sed -n '/^APPARMOR_DIR=/,/^# --- bwrap_profile end/p' "$repo/packaging/linux/after-install.sh" > "$bwp" || fail "reading bwrap_profile from after-install.sh"
  grep -q '^bwrap_profile_reconcile()' "$bwp" || fail "after-install.sh has no bwrap_profile_reconcile between its markers"
  sudo bash -c "source '$bwp' && bwrap_profile_reconcile" >&2 || fail "bwrap_profile_reconcile"
  rm -f "$bwp"

  begin "4a. $PROFILE is loaded (aa-loaded.sh)"
  rc=0; bash "$here/aa-loaded.sh" "$PROFILE" >&2 || rc=$?
  [ "$rc" = 0 ] || fail "aa-loaded.sh says $([ "$rc" = 1 ] && echo 'not loaded' || echo "it can't tell (rc $rc)")"
else
  say "3. AppArmor: the restriction is off here ($restricted), no entry needed"
fi

begin "4b. one real mount through $MM (seen inside bubblewrap by type and source)"
[ -x /usr/bin/bwrap ] || fail "/usr/bin/bwrap is not installed (apt-get install bubblewrap)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT; mkdir -p "$work/home/Mini"
token="$(openssl rand -hex 32)"
printf '%s\n' "$token" | python3 "$here/mini-holder.py" "$work/s.sock" > "$work/holder.log" 2>&1 &
h=$!
for _ in $(seq 1 100); do [ -S "$work/s.sock" ] && break; sleep 0.05; done
[ -S "$work/s.sock" ] || { kill "$h" 2>/dev/null; fail "the mini holder did not listen: $(head -c 400 "$work/holder.log")"; }
printf '%s\n' "$token" | timeout -k 5 30 "$MM" --socket "$work/s.sock" --mount "$work/home/Mini" -- /usr/bin/bwrap --die-with-parent --unshare-pid --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c "grep -c ' - fuse.host-mount host-mount:mini-mount-0001 ' /proc/self/mountinfo" > "$work/out.txt" 2>&1
rc=$?
kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
say "mount: rc=$rc, $(tr '\n' ' ' < "$work/out.txt")"
[ "$rc" = 0 ] && [ "$(head -1 "$work/out.txt")" = 1 ] || fail "the launcher did not mount (rc=$rc): $(head -c 400 "$work/out.txt")"
[ "$(grep -c fuse.host-mount /proc/self/mountinfo)" = 0 ] || fail "a mount is visible outside the command"

say "5. ready: $MM"
echo "$MM"
