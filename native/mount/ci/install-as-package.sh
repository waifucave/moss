#!/bin/bash
# CI only, on a GitHub Ubuntu runner with passwordless sudo: MOSS Code's mount launcher put where its deb puts it, from the
# package's own pieces, for jobs that run the engines from source and need the launcher a person's install has (the
# acceptance's `computers` unit, its live folder rows):
#   1. built the way the package build builds it (scripts/build-packages.ts MOUNT_BUILD);
#   2. /opt as a packaged system has it (GitHub's runner leaves it writable by everyone; said when it is put right);
#   3. installed at /opt/moss-code/resources/daemon/moss-mount, root's, 0755 (the deb's path, owner and mode);
#   4. the deb's own AppArmor entry (packaging/linux/apparmor-profile, rendered with MOSS Code's names) at
#      /etc/apparmor.d/moss-code and loaded, and bubblewrap's profile as the packages' install script reconciles it
#      (packaging/linux/after-install.sh), where this system's AppArmor understands them;
#   5. checked: the entry loaded where the restriction is on, the path root's alone (root-path.sh), and its --bwrap-paths.
# Ubuntu's restriction is left as the runner has it. Each step says its name; a failure names the step and exits non-zero.
set -uo pipefail
. "$(dirname "$0")/ci-only.sh"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
MM=/opt/moss-code/resources/daemon/moss-mount
step=""
say() { echo "install-as-package: $*" >&2; }
begin() { step="$1"; say "$step"; }
fail() { echo "::error::install-as-package: $step: $*" >&2; exit 1; }

begin "1. build (cargo build --release --locked, as the package build does)"
cargo build --release --locked --manifest-path "$repo/native/mount/Cargo.toml" >&2 || fail "cargo build failed"
built="$repo/native/mount/target/release/moss-mount"
[ -x "$built" ] || fail "no $built after the build"

begin "2. /opt as a packaged system has it"
if [ "$(stat -c %a /opt)" = 777 ]; then sudo chmod 755 /opt || fail "chmod 755 /opt"; say "/opt was 777 on this runner, now 755"; fi

begin "3. install root-owned at $MM"
sudo install -d -m 0755 -o root -g root /opt/moss-code /opt/moss-code/resources /opt/moss-code/resources/daemon || fail "install -d"
sudo install -m 0755 -o root -g root "$built" "$MM" || fail "install $MM"
[ "$(stat -c '%a %U %G' "$MM")" = "755 root root" ] || fail "$MM is $(stat -c '%a %U %G' "$MM")"

begin "4. the deb's AppArmor entry and bubblewrap's profile"
if apparmor_status --enabled > /dev/null 2>&1 && command -v apparmor_parser > /dev/null; then
  sed -e 's/\${executable}/moss-code/g' -e 's/\${sanitizedProductName}/moss-code/g' "$repo/packaging/linux/apparmor-profile" | sudo tee /etc/apparmor.d/moss-code > /dev/null || fail "writing /etc/apparmor.d/moss-code"
  sudo apparmor_parser --replace /etc/apparmor.d/moss-code >&2 || fail "apparmor_parser --replace /etc/apparmor.d/moss-code"
  bwp="$(mktemp)"
  sed -n '/^APPARMOR_DIR=/,/^# --- bwrap_profile end/p' "$repo/packaging/linux/after-install.sh" > "$bwp" || fail "reading bwrap_profile from after-install.sh"
  grep -q '^bwrap_profile_reconcile()' "$bwp" || fail "after-install.sh has no bwrap_profile_reconcile between its markers"
  sudo bash -c "source '$bwp' && bwrap_profile_reconcile" >&2 || fail "bwrap_profile_reconcile"
  rm -f "$bwp"
else
  say "no AppArmor here: no entry needed"
fi

begin "5. checked"
restricted="$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)"
say "restriction: kernel.apparmor_restrict_unprivileged_userns=$restricted"
if [ "$restricted" = 1 ]; then
  rc=0; bash "$here/aa-loaded.sh" moss-code-mount >&2 || rc=$?
  [ "$rc" = 0 ] || fail "moss-code-mount is not loaded (aa-loaded rc $rc)"
fi
bash "$here/root-path.sh" "$MM" >&2 || fail "$MM is not on a path root alone can change"
paths="$("$MM" --bwrap-paths)" || fail "$MM --bwrap-paths failed"
say "--bwrap-paths: $(printf '%s' "$paths" | tr '\n' ' ')"
printf '%s\n' "$paths" | grep -qx /usr/bin/bwrap || fail "the launcher doesn't run /usr/bin/bwrap"
say "ready: $MM"
