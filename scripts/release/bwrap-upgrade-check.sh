#!/bin/bash
# The release-upgrade case for the AppArmor profile the MOSS packages install for /usr/bin/bwrap (lane MQ, mq-15), on a disposable
# GitHub runner (Ubuntu 24.04) with both MOSS debs installed and kernel.apparmor_restrict_unprivileged_userns=1:
#
#   bash scripts/release/bwrap-upgrade-check.sh <moss-code.deb> <moss.deb>
#
# What an upgrade to Ubuntu 25.04 or later does is a package that unpacks /etc/apparmor.d/bwrap-userns-restrict and loads it. Two
# profiles attached to /usr/bin/bwrap leave NO profile applying, and bwrap then fails for the whole machine (measured: "loopback:
# Failed RTM_NEWADDR: Operation not permitted" for every program). So the MOSS debs watch /etc/apparmor.d with a dpkg trigger and
# remove their profile when another appears (packaging/linux/after-install.sh, `triggered`). This builds a stand-in for that
# package, with Ubuntu's real file (scripts/release/fixtures/ubuntu-26.04-bwrap-userns-restrict, abi 4.0 so 24.04's parser reads it),
# and checks, each time through dpkg's own trigger:
#   1. ours is loaded and bwrap works;
#   2. Ubuntu's arrives (loaded by its postinst while ours still is: the overlap): ours is gone, Ubuntu's alone applies, bwrap works;
#   3. Ubuntu's is removed: ours is back and bwrap works;
#   4. MOSS installed where Ubuntu's file is already there: ours is not written, bwrap works;
#   5. a profile for bwrap attached THROUGH A VARIABLE (`profile bwrap-var @{exec_path}`: no file names bwrap, so only the installer's probe
#      of the label inside bwrap sees it): ours goes, and comes back when it is removed;
#   6. the restriction OFF (the job sets the sysctl to 0, as the other Linux jobs do, and restores 1): a trigger removes ours, a fresh
#      install writes nothing, and with the restriction back on and a trigger, ours is written again.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
FIXTURE="$HERE/fixtures/ubuntu-26.04-bwrap-userns-restrict"
CODE_DEB="${1:?moss-code deb}"
MOSS_DEB="${2:?moss deb}"
OURS=/etc/apparmor.d/moss-bwrap
THEIRS=/etc/apparmor.d/bwrap-userns-restrict

say() { echo "bwrap-upgrade: $*"; }
failed=0
check() { local name="$1"; shift; if "$@"; then say "ok   $name"; else say "FAIL $name"; failed=1; fi; }
plain() { bwrap --ro-bind / / --dev /dev --proc /proc --unshare-net --unshare-pid /bin/true; }
loaded() { sudo aa-status 2>/dev/null | grep -qx "   $1"; }
not_loaded() { ! loaded "$1"; }
absent() { [ ! -e "$1" ]; }
present() { [ -f "$1" ]; }
profiles() { sudo aa-status 2>/dev/null | grep -E '^   (moss-)?(unpriv-|unpriv_)?bwrap$' | tr -d ' ' | tr '\n' ' '; }

[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)" = 1 ] || { say "FAIL the restriction is not on"; exit 1; }

work="$(mktemp -d)"
trap 'sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1 > /dev/null 2>&1; rm -rf "$work"' EXIT
# A stand-in package that ships one file into /etc/apparmor.d and loads it in its postinst (like the real apparmor package does), before any
# trigger of ours runs; its prerm unloads it. mkfake <name> <file name in /etc/apparmor.d> <source file>
mkfake() {
  local name="$1" file="$2" src="$3" dir="$work/fake/$1"
  mkdir -p "$dir/DEBIAN" "$dir/etc/apparmor.d"
  cp "$src" "$dir/etc/apparmor.d/$file"
  printf '%s\n' "Package: $name" 'Version: 1' 'Architecture: all' 'Maintainer: ci <ci@localhost>' "Description: stand-in that ships /etc/apparmor.d/$file" > "$dir/DEBIAN/control"
  printf '%s\n' '#!/bin/sh' 'set -e' "[ \"\$1\" = configure ] && apparmor_parser --replace /etc/apparmor.d/$file" 'exit 0' > "$dir/DEBIAN/postinst"
  printf '%s\n' '#!/bin/sh' "[ \"\$1\" = remove ] && apparmor_parser --remove /etc/apparmor.d/$file" 'exit 0' > "$dir/DEBIAN/prerm"
  chmod 0755 "$dir/DEBIAN/postinst" "$dir/DEBIAN/prerm"
  dpkg-deb --root-owner-group --build "$dir" "$work/$name.deb" > /dev/null
}
sed 's#abi/5.0#abi/4.0#' "$FIXTURE" > "$work/ubuntu4"
# Ubuntu's profile attached through a variable: a header that names no path ending in bwrap.
{ echo '@{exec_path} = /usr/bin/bwrap'; sed -e 's#abi/5.0#abi/4.0#' -e 's#profile bwrap /usr/bin/bwrap #profile bwrap-var @{exec_path} #' -e 's#&bwrap//#\&bwrap-var//#' -e 's#profile unpriv_bwrap#profile unpriv-var#' -e 's#&unpriv_bwrap#\&unpriv-var#g' "$FIXTURE"; } > "$work/varattach"
printf '%s\n' 'abi <abi/4.0>,' 'include <tunables/global>' 'profile moss-ci-unrelated /usr/bin/moss-ci-unrelated flags=(complain) {' '}' > "$work/unrelated"
mkfake ubuntu-apparmor-bwrap bwrap-userns-restrict "$work/ubuntu4"
mkfake ubuntu-apparmor-bwrap-var bwrap-var "$work/varattach"
mkfake moss-ci-unrelated moss-ci-unrelated "$work/unrelated"

say "the dpkg trigger the MOSS debs carry: $(dpkg-deb -I "$CODE_DEB" triggers 2>/dev/null | tr '\n' ' ') / $(dpkg-deb -I "$MOSS_DEB" triggers 2>/dev/null | tr '\n' ' ')"
say "1. before: profiles loaded: $(profiles)"
check "our profile is on disk and loaded" present "$OURS"
check "moss-bwrap is loaded" loaded moss-bwrap
check "moss-unpriv-bwrap is loaded" loaded moss-unpriv-bwrap
check "bwrap works" plain

say "2. Ubuntu's profile arrives (a release upgrade), through dpkg"
sudo dpkg -i "$work/ubuntu-apparmor-bwrap.deb" 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
say "   profiles loaded: $(profiles)"
check "our file is gone" absent "$OURS"
check "ours is no longer loaded" not_loaded moss-bwrap
check "ours (the child) is no longer loaded" not_loaded moss-unpriv-bwrap
check "Ubuntu's is loaded" loaded bwrap
check "bwrap --version answers" bwrap --version
check "bwrap works, under Ubuntu's alone" plain

say "3. Ubuntu's profile is removed again"
sudo dpkg -r ubuntu-apparmor-bwrap 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
say "   profiles loaded: $(profiles)"
check "our file is back" present "$OURS"
check "moss-bwrap is loaded again" loaded moss-bwrap
check "bwrap works, under ours again" plain

say "4. MOSS installed where Ubuntu's file is already there"
sudo dpkg -i "$work/ubuntu-apparmor-bwrap.deb" 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
sudo apt-get remove -y -qq moss moss-code > /dev/null 2>&1
check "removing MOSS leaves nothing of ours" absent "$OURS"
sudo apt-get install -y -qq "$CODE_DEB" "$MOSS_DEB" > /dev/null 2>&1
say "   profiles loaded: $(profiles)"
check "ours was not written beside Ubuntu's" absent "$OURS"
check "Ubuntu's is still the one loaded" loaded bwrap
check "bwrap works" plain
sudo dpkg -r ubuntu-apparmor-bwrap 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
say "   profiles loaded: $(profiles)"
check "after Ubuntu's goes, ours is written" present "$OURS"
check "bwrap works" plain

say "5. a profile for bwrap attached through a variable"
sudo dpkg -i "$work/ubuntu-apparmor-bwrap-var.deb" 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
say "   profiles loaded: $(profiles) (the variable's own: $(sudo aa-status 2>/dev/null | grep -cE '^   (bwrap-var|unpriv-var)$') of 2)"
check "no file names bwrap, and the installer still saw it: ours is gone" absent "$OURS"
check "the variable-attached profile is loaded" loaded bwrap-var
check "bwrap works under it alone" plain
sudo dpkg -r ubuntu-apparmor-bwrap-var 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
check "after it goes, ours is written" present "$OURS"
check "bwrap works" plain

say "6. the restriction off (set to 0 for this step only), then on again"
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 > /dev/null
sudo dpkg -i "$work/moss-ci-unrelated.deb" 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
say "   profiles loaded: $(profiles)"
check "the trigger removed ours: the file" absent "$OURS"
check "the trigger removed ours: unloaded" not_loaded moss-bwrap
sudo apt-get remove -y -qq moss moss-code > /dev/null 2>&1
sudo apt-get install -y -qq "$CODE_DEB" "$MOSS_DEB" > /dev/null 2>&1
check "a fresh install with the restriction off writes nothing" absent "$OURS"
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1 > /dev/null
sudo dpkg -r moss-ci-unrelated 2>&1 | sed 's/^/bwrap-upgrade:   dpkg: /'
say "   profiles loaded: $(profiles)"
check "with the restriction on again, the trigger writes ours" present "$OURS"
check "ours is loaded" loaded moss-bwrap
check "bwrap works" plain
check "the restriction is on again" test "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)" = 1

if [ "$failed" -ne 0 ]; then say "FAILED"; exit 1; fi
say "every row holds"
