#!/bin/bash
# CI only, as root on a disposable machine (a GitHub runner, or a VM the workflow made on one: deb-mount.yml passes
# CI=true GITHUB_ACTIONS=true over ssh, ci-only.sh still insists on Linux): the REAL moss-code deb installed with apt,
# and what it did. One evidence line per fact, "[deb:<label>] key=value":
#   os, glibc, apparmor (kernel switch, parser and status tools), userns (the restriction sysctl, Debian's clone switch),
#   install (apt's exit; the lines it printed that mention AppArmor, a skip or a failure), dpkg (the package's state),
#   entry (the launcher's AppArmor entry: loaded / not loaded / no AppArmor here, and whether the system needs one),
#   then the mount rows as an ordinary user (deb-mount-row.sh), the linked-home rows (linked-home-check.sh), and, where
#   Debian's switch exists, the mount with user namespaces turned off (refused in one sentence). Exit 1 on any FAILED.
#   deb-install-check.sh <moss-code.deb> <label> [<moss.deb>]
# With the second package, MOSS's own (the same launcher and entry under its own names: /opt/moss, moss-app-mount), it
# is installed after the first and gets the entry and mount rows too.
set -u
. "$(dirname "$0")/ci-only.sh"
DEB="$1"; L="$2"; DEB2="${3:-}"
here="$(cd "$(dirname "$0")" && pwd)"
MM=/opt/moss-code/resources/daemon/moss-mount
say() { printf '[deb:%s] %s=%s\n' "$L" "$1" "$(printf '%s' "$2" | tr '\n' '|' | cut -c1-900)"; }
bad=0; fail() { say FAILED "$1"; bad=1; }
rd() { cat "$1" 2>/dev/null || echo absent; }

say os "$(. /etc/os-release; echo "$PRETTY_NAME") kernel=$(uname -r)"
say glibc "$(ldd --version 2>&1 | head -1)"
say apparmor "kernelEnabled=$(rd /sys/module/apparmor/parameters/enabled) parser=$(command -v apparmor_parser || echo none) version=$(apparmor_parser --version 2>&1 | head -1) status=$(command -v apparmor_status || echo none) aa-status=$(command -v aa-status || echo none) abi4=$([ -e /etc/apparmor.d/abi/4.0 ] && echo yes || echo no)"
say userns "restrictUnprivilegedUserns=$(rd /proc/sys/kernel/apparmor_restrict_unprivileged_userns) unprivilegedUsernsClone=$(rd /proc/sys/kernel/unprivileged_userns_clone) maxUserNamespaces=$(rd /proc/sys/user/max_user_namespaces)"

out="$(mktemp)"
DEBIAN_FRONTEND=noninteractive apt-get install -y "$DEB" > "$out" 2>&1
rc=$?
say install "exit=$rc"
say installLines "$(grep -iE 'apparmor|skipping|warning|error|fail|dpkg: ' "$out" | grep -v '^Selecting\|^Preparing\|^Unpacking' | head -12)"
[ "$rc" = 0 ] || { fail "the install exited $rc: $(tail -5 "$out" | tr '\n' '|')"; exit 1; }
say dpkg "status=$(dpkg-query -W -f='${Status}' moss-code) audit=$(dpkg --audit 2>&1 | head -3)"
dpkg-query -W -f='${Status}' moss-code | grep -q 'install ok installed' || fail "moss-code is not 'install ok installed'"
[ -z "$(dpkg --audit 2>&1)" ] || fail "dpkg --audit lists something"
say files "moss=$(stat -c '%a %U %G' "$MM") appProfile=$([ -f /etc/apparmor.d/moss-code ] && echo present || echo absent) bwrapProfile=$([ -f /etc/apparmor.d/moss-bwrap ] && echo present || echo absent) ldd=$(ldd "$MM" 2>&1 | head -3)"

# The entry: needed where the restriction is on; loaded wherever this AppArmor understands it.
needed=no; [ "$(rd /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" = 1 ] && needed=yes
if apparmor_status --enabled > /dev/null 2>&1; then
  arc=0; bash "$here/aa-loaded.sh" moss-code-mount || arc=$?
  case "$arc" in
    0) entry="loaded (moss-code-mount)" ;;
    1) entry="not loaded" ;;
    *) entry="can't tell (aa-loaded rc $arc)" ;;
  esac
else
  entry="no AppArmor here (not enabled, or no tools)"
fi
say entry "$entry; neededHere=$needed"
if [ "$needed" = yes ]; then case "$entry" in "loaded "*) ;; *) fail "the system restricts user namespaces and the launcher's entry is not loaded: $entry" ;; esac; fi

t="$(mktemp -d)"; chmod 755 "$t"; install -m 0644 "$here/deb-mount-row.sh" "$here/mini-holder.py" "$t/"
id probe > /dev/null 2>&1 || useradd -m -s /bin/bash probe
say bwrap "$(/usr/bin/bwrap --version) paths=$(sudo -u probe "$MM" --bwrap-paths 2>&1 | tr '\n' ' ')"
sudo -u probe -H bash "$t/deb-mount-row.sh" "$MM" "$t/mini-holder.py" mounted | sed "s/^\[mount\]/[deb:$L] mount/"
[ "${PIPESTATUS[0]}" = 0 ] || fail "the installed launcher did not mount as an ordinary user"
# A copy anywhere else: informational (the entry names one path where AppArmor restricts; elsewhere it just works).
cp "$MM" "$t/moss-mount-copy"; chmod 755 "$t/moss-mount-copy"
sudo -u probe -H bash "$t/deb-mount-row.sh" "$t/moss-mount-copy" "$t/mini-holder.py" mounted | grep -E 'launcher|result' | sed "s/^\[mount\]/[deb:$L] copyElsewhere/"
# MOSS's package carries its own copy of the launcher and its own entry: the same proof for it.
if [ -n "$DEB2" ]; then
  MM2=/opt/moss/resources/daemon/moss-mount
  DEBIAN_FRONTEND=noninteractive apt-get install -y "$DEB2" > "$out" 2>&1; rc=$?
  say moss-install "exit=$rc $(grep -iE 'apparmor|skipping|warning|error|fail' "$out" | head -5)"
  [ "$rc" = 0 ] || { fail "the moss deb install exited $rc: $(tail -5 "$out" | tr '\n' '|')"; }
  dpkg-query -W -f='${Status}' moss | grep -q 'install ok installed' || fail "moss is not 'install ok installed'"
  [ -z "$(dpkg --audit 2>&1)" ] || fail "dpkg --audit lists something after the moss deb"
  if apparmor_status --enabled > /dev/null 2>&1; then
    arc=0; bash "$here/aa-loaded.sh" moss-app-mount || arc=$?
    say moss-entry "aa-loaded rc=$arc (0 loaded, 1 not loaded); neededHere=$needed"
    [ "$needed" = no ] || [ "$arc" = 0 ] || fail "the moss package's entry is not loaded where the system restricts user namespaces"
  else
    say moss-entry "no AppArmor here; neededHere=$needed"
  fi
  sudo -u probe -H bash "$t/deb-mount-row.sh" "$MM2" "$t/mini-holder.py" mounted | sed "s/^\[mount\]/[deb:$L] moss-mount/"
  [ "${PIPESTATUS[0]}" = 0 ] || fail "the moss package's launcher did not mount"
fi
# Home through a link (Fedora Atomic's shape), literal refused, canonical mounted.
bash "$here/linked-home-check.sh" "$MM" 2>&1 | grep -E '^\[linked-home\]|::error' | sed "s/^\[linked-home\]/[deb:$L] linked-home/"
[ "${PIPESTATUS[0]}" = 0 ] || fail "the linked-home rows failed"
# Debian's switch (absent on Ubuntu): user namespaces off, the launcher says why in one sentence.
sw=/proc/sys/kernel/unprivileged_userns_clone
if [ -e "$sw" ]; then
  was="$(cat "$sw")"; echo 0 > "$sw"
  sudo -u probe -H bash "$t/deb-mount-row.sh" "$MM" "$t/mini-holder.py" refused | sed "s/^\[mount\]/[deb:$L] userns-off/"
  [ "${PIPESTATUS[0]}" = 0 ] || fail "with user namespaces off the launcher did not refuse in one plain sentence"
  echo "$was" > "$sw"
fi
# The engine of the same package, as a throwaway user in a throwaway home (only that it starts on this system).
mh="$(mktemp -d)"; chmod 777 "$mh"
say engine "$(sudo -u probe env HOME="$mh" MOSS_HOME="$mh/h" /opt/moss-code/resources/daemon/moss-core --version 2>&1 | head -2)"
# The engine as the app runs it: placed under the home (`moss-core engine install`, what the app runs at each start), then
# started from that copy, it says this computer can give a bot the folders of the person's other computers (the launcher
# the package installed, found from there). GitHub's runner leaves /opt writable by everyone, which no packaged system
# has: put right first, as the packages job does, and said.
if [ "$(stat -c %a /opt)" = 777 ]; then say optMode "777 on this runner, set to 755 as a packaged system has it"; chmod 755 /opt; fi
placed="$(sudo -u probe env HOME="$mh" MOSS_HOME="$mh/h" /opt/moss-code/resources/daemon/moss-core engine install --app /opt/moss-code 2>&1 | tail -1)"
say homeEngine "$placed"
bin="$(printf '%s' "$placed" | sed -n 's/.*"binary":"\([^"]*\)".*/\1/p')"
[ "$bin" = "$mh/h/bin/daemon/moss-core" ] || fail "the engine wasn't placed under the home: $placed"
st="$(sudo -u probe env HOME="$mh" MOSS_HOME="$mh/h" "$bin" sandbox status 2>&1)"
say homeEngineLiveFolders "$(printf '%s\n' "$st" | grep '^sandbox: liveFolders:' | head -1)"
printf '%s\n' "$st" | grep -qx 'sandbox: liveFolders: available' || fail "the engine started from its copy under the home can't give live folders: $(printf '%s\n' "$st" | tail -3)"
rm -rf "$t" "$mh" "$out"
say result "$([ "$bad" = 0 ] && echo ok || echo FAILED)"
exit "$bad"
