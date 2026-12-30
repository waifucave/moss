#!/bin/sh
# The deb's preinst: dpkg runs it before it unpacks one file, and looks for no room itself. A disk too full is said here, in plain words and with what is
# missing, not as dpkg's own failure half way through. (dnf looks for the room itself, so the rpm has no such script.)
set -e
case "${1:-}" in install | upgrade) ;; *) exit 0 ;; esac
# The package's own control file, where dpkg has it while this runs. Without it nothing is asked: the install goes on as it would have.
control="${MOSS_PREINST_CONTROL:-/var/lib/dpkg/tmp.ci/control}"
[ -r "$control" ] || exit 0
size="$(sed -n 's/^Installed-Size: *\([0-9][0-9]*\).*/\1/p' "$control" | head -n 1)"
[ -n "$size" ] || exit 0
at=/opt
[ -d "$at" ] || at=/
free="$(df -Pk "$at" 2>/dev/null | awk 'NR == 2 { print $4 }')"
case "$free" in '' | *[!0-9]*) exit 0 ;; esac
# 50 MB over what the files take, for dpkg's own lists and the launcher's entry.
need=$((size + 51200))
[ "$free" -ge "$need" ] && exit 0
name=MOSS
[ "${DPKG_MAINTSCRIPT_PACKAGE:-}" = moss-code ] && name="MOSS Code"
# KiB as a person reads them, rounded up.
gb() { awk -v k="$1" 'BEGIN { t = k * 1024 / 100000000; n = int(t); if (n < t) n++; printf "%.1f GB", n / 10 }'; }
echo "$name needs $(gb "$need") of free disk space to install, and there is $(gb "$free") free where programs are installed." >&2
echo "Free $(gb $((need - free))) or more, then install it again. None of it was installed." >&2
exit 1
