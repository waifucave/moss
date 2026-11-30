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
#   4. MOSS installed where Ubuntu's file is already there: ours is not written, bwrap works.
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
trap 'rm -rf "$work"' EXIT
pkg="$work/fake/ubuntu-apparmor-bwrap"
mkdir -p "$pkg/DEBIAN" "$pkg/etc/apparmor.d"
sed 's#abi/5.0#abi/4.0#' "$FIXTURE" > "$pkg/etc/apparmor.d/bwrap-userns-restrict"
printf '%s\n' 'Package: ubuntu-apparmor-bwrap' 'Version: 1' 'Architecture: all' 'Maintainer: ci <ci@localhost>' 'Description: stand-in for the apparmor package that ships bwrap-userns-restrict' > "$pkg/DEBIAN/control"
# Like the real package: load the profile as soon as it is unpacked and configured, before any trigger of ours runs.
printf '%s\n' '#!/bin/sh' 'set -e' '[ "$1" = configure ] && apparmor_parser --replace /etc/apparmor.d/bwrap-userns-restrict' 'exit 0' > "$pkg/DEBIAN/postinst"
printf '%s\n' '#!/bin/sh' '[ "$1" = remove ] && apparmor_parser --remove /etc/apparmor.d/bwrap-userns-restrict' 'exit 0' > "$pkg/DEBIAN/prerm"
chmod 0755 "$pkg/DEBIAN/postinst" "$pkg/DEBIAN/prerm"
dpkg-deb --root-owner-group --build "$pkg" "$work/ubuntu-apparmor-bwrap.deb" > /dev/null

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

if [ "$failed" -ne 0 ]; then say "FAILED"; exit 1; fi
say "every row holds"
