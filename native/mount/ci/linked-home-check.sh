#!/bin/bash
# CI only, on a GitHub Ubuntu runner after install-for-tests.sh: a test user whose home is reached through a symlink, as
# on Fedora Atomic (/home -> var/home): the real folders under /var/home, the link /lhome -> /var/home (root's), the
# user mosslink with its home spelled /lhome/mosslink. Then linked-home-rows.sh runs as that user, and the user goes.
#   linked-home-check.sh <installed moss-mount>
set -u
. "$(dirname "$0")/ci-only.sh"
MM="$1"
here="$(cd "$(dirname "$0")" && pwd)"
U=mosslink
fail() { echo "::error::linked-home: $*"; exit 1; }

sudo install -d -m 0755 -o root -g root /var/home || fail "/var/home"
[ -e /lhome ] || sudo ln -s /var/home /lhome || fail "the link /lhome"
[ "$(readlink -f /lhome)" = /var/home ] || fail "/lhome doesn't lead to /var/home"
id "$U" > /dev/null 2>&1 || sudo useradd -m -d "/lhome/$U" -s /bin/bash "$U" || fail "useradd $U"
echo "linked-home: $U's home: $(getent passwd "$U" | cut -d: -f6) -> $(readlink -f "/lhome/$U") ($(stat -c '%U %a' "/var/home/$U"))"
# What the user runs, where it can read it.
t="$(mktemp -d)"; chmod 755 "$t"
install -m 0644 "$here/linked-home-rows.sh" "$here/mini-holder.py" "$t/"
rc=0
sudo -u "$U" -H bash "$t/linked-home-rows.sh" "$MM" "$t/mini-holder.py" || rc=$?
rm -rf "$t"
sudo userdel -r "$U" 2> /dev/null
[ "$rc" = 0 ] || fail "the rows failed (above)"
