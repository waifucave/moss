#!/bin/bash
# The deb's and the rpm's after-install script. electron-builder fills in the executable's and the product's names
# (every dollar-brace macro here must be one it knows, or the build fails).
# It does what electron-builder's own does (the Chromium sandbox helper, the MIME and desktop databases, and the
# AppArmor profile Ubuntu needs for Electron's sandbox, spec §4), except for one thing: `moss` on the PATH is
# the daemon's command line, `resources/daemon/moss-core`, as on macOS. The app itself starts from its desktop entry.
#
# It never turns on login start: it runs as root, outside every user's session. The app does that at its first
# launch (spec §3.1, packaging/installer-hooks.ts).

# ---- The bot sandbox's bubblewrap ------------------------------------------------------------------------------------------------
# MOSS's sandbox for bots runs /usr/bin/bwrap (the `bubblewrap` package this one depends on) as the user. Ubuntu 24.04 and later
# restrict unprivileged user namespaces: one is made, but with no capabilities, so bwrap fails at its loopback ("RTNETLINK /
# RTM_NEWADDR: Operation not permitted") and every bot command is refused. The profile below is Ubuntu's own `bwrap-userns-restrict`
# (shipped from 25.04), under our names: bwrap may make the namespace and set it up, and everything bwrap STARTS is stacked into a
# child profile that allows file, network and userns but DENIES capabilities. It is not a profile that leaves bwrap unconfined.
#   - Only where the restriction is on: /proc/sys/kernel/apparmor_restrict_unprivileged_userns exists and reads 1. Where it is 0 or
#     missing (Debian, openSUSE, a kernel without it) nothing is installed and ours is removed: the profile would only take
#     capabilities away from every program bubblewrap starts, for no reason.
#   - One file, /etc/apparmor.d/moss-bwrap, shared by MOSS and MOSS Code: written by whichever installs first, removed with the last.
#   - Never where another profile already attaches to bwrap (Ubuntu's own, an administrator's): two profiles for one path leave NO
#     profile applying, and bwrap fails for the whole machine (measured). "Attaches" is read BY EFFECT, as root: with ours unloaded,
#     /usr/bin/bwrap runs `cat /proc/self/attr/apparmor/current` inside itself, and anything but `unconfined` is a profile already
#     there (it sees one attached through a variable or in a file that can't be read, which no reading of files does). A probe that
#     can't run, or reads nothing, says nothing about a profile and does NOT count as attached: then the files are read for a header
#     that names bwrap (bwrap_other_profile), as before.
#   - A dpkg trigger on /etc/apparmor.d runs this script again as `triggered` whenever a file lands there, and it takes ours away when
#     another appears (a release upgrade brings Ubuntu's), or when the restriction reads 0.
#   - Built and parse-checked in a private folder, then installed with `install`: a half-written or unparsable file in
#     /etc/apparmor.d would be read at boot, and would make the whole AppArmor service fail.
#   - A downgrade to a package without this part leaves the file loaded: that package's scripts don't know it. It stays until both
#     MOSS packages are removed with this version's scripts, or `sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm
#     /etc/apparmor.d/moss-bwrap`. The shape it keeps is the restricted one.
APPARMOR_DIR='/etc/apparmor.d'
BWRAP_BIN='/usr/bin/bwrap'
USERNS_SYSCTL_FILE='/proc/sys/kernel/apparmor_restrict_unprivileged_userns'
BWRAP_PROFILE_TARGET="$APPARMOR_DIR/moss-bwrap"
BROWSER_PROFILE_TARGET="$APPARMOR_DIR/moss-browser"
# A line that opens a profile attached to a path ending in bwrap: named or not, indented or not, quoted, a glob, a variable. The same
# pattern as packages/core/src/fence/linux-userns-hint.ts's BWRAP_ATTACH (a test holds them together).
BWRAP_ATTACH_RE='^[[:space:]]*(profile[[:space:]]+("[^"]*"|[^[:space:]]+)[[:space:]]+)?"?[^[:space:]#"]*bwrap"?[[:space:]]*(flags=\([^)]*\))?[[:space:]]*\{?[[:space:]]*$'

# --- bwrap_profile begin
bwrap_other_profile() {
  local f
  for f in "$APPARMOR_DIR"/*; do
    [ -f "$f" ] || continue
    [ "$f" = "$BWRAP_PROFILE_TARGET" ] && continue
    case "$f" in *.dpkg-*|*.new|*~|*.save|*.rpmnew|*.rpmsave|*.orig|*.bak) continue ;; esac
    if grep -qE "$BWRAP_ATTACH_RE" "$f" 2>/dev/null; then return 0; fi
  done
  return 1
}
bwrap_profile_unload_ours() {
  [ -f "$BWRAP_PROFILE_TARGET" ] || return 0
  if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
    apparmor_parser --remove "$BWRAP_PROFILE_TARGET" || true
  fi
  rm -f "$BWRAP_PROFILE_TARGET"
}

bwrap_profile_install() {
  local work
  work="$(mktemp -d /run/moss-bwrap.XXXXXX 2>/dev/null || mktemp -d)" || return 0
  cat > "$work/moss-bwrap" <<'BWRAP_PROFILE'
# MOSS: lets the bubblewrap (/usr/bin/bwrap) MOSS's sandbox for bots runs make its user namespace where Ubuntu restricts them, in
# the restricted form Ubuntu ships itself from 25.04 (its bwrap-userns-restrict, apparmor 5.0.2, rewritten for abi 4.0 and under our
# names): bwrap may set the namespace up; what it starts is stacked into moss-unpriv-bwrap, which has no capabilities.
# Written by the moss and moss-code packages (after-install.sh) only where the restriction is on and no other profile for bwrap
# exists, removed with the last package; the packages remove it too when another profile for bwrap appears or the restriction is off. To remove it by hand: sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm /etc/apparmor.d/moss-bwrap
abi <abi/4.0>,

include <tunables/global>

profile moss-bwrap /usr/bin/bwrap flags=(attach_disconnected,mediate_deleted) {
  allow capability,
  # not allow all, to allow for pix stack on systems that don't support rule priority.
  # 'm' everywhere, so children work under profile stacking.
  allow file rwlkm /{**,},
  allow network,
  allow unix,
  allow ptrace,
  allow signal,
  allow mqueue,
  allow io_uring,
  allow userns,
  allow mount,
  allow umount,
  allow pivot_root,
  allow dbus,

  # Everything bwrap starts is stacked against bwrap and moss-unpriv-bwrap (stacked, because of bwrap's no-new-privs).
  allow pix /** -> &moss-bwrap//&moss-unpriv-bwrap,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/moss-bwrap>
}

# The profile that strips capabilities within the user namespace.
profile moss-unpriv-bwrap flags=(attach_disconnected,mediate_deleted) {
  allow file rwlkm /{**,},
  allow network,
  allow unix,
  allow ptrace,
  allow signal,
  allow mqueue,
  allow io_uring,
  allow userns,
  allow mount,
  allow umount,
  allow pivot_root,
  allow dbus,

  # What a stacked child starts stays under this profile: no capabilities, however deep.
  allow pix /** -> &moss-unpriv-bwrap,

  audit deny capability,

  include if exists <local/moss-unpriv-bwrap>
}
BWRAP_PROFILE
  if apparmor_parser --skip-kernel-load "$work/moss-bwrap" > /dev/null 2>&1; then
    install -m 0644 "$work/moss-bwrap" "$BWRAP_PROFILE_TARGET"
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; }; then
      # A profile that parses can still fail to load (a nested container): the package installs regardless.
      apparmor_parser --replace --write-cache --skip-read-cache "$BWRAP_PROFILE_TARGET" || true
    fi
  else
    echo "Skipping the AppArmor profile for bubblewrap: this AppArmor can't parse it"
  fi
  rm -rf "$work"
}

# What attaches to /usr/bin/bwrap, by effect, as root: `none` (the label inside is `unconfined`), `other` (any other label), `unknown` (the probe
# didn't run or read nothing: not an answer). Ours must be unloaded first (bwrap_profile_unload_ours): with ours and another both loaded the
# label reads `unconfined` too (measured), so a probe taken with ours loaded can't see the other.
bwrap_attach_state() {
  local label
  label="$("$BWRAP_BIN" --ro-bind / / --dev /dev --proc /proc sh -c 'cat /proc/self/attr/apparmor/current 2>/dev/null || cat /proc/self/attr/current' 2>/dev/null)" || label=""
  label="$(printf '%s\n' "$label" | head -n 1 | tr -d '\000')"
  case "$label" in
    "") echo unknown ;;
    unconfined|"unconfined "*) echo none ;;
    *) echo other ;;
  esac
}

# Ours where the restriction is on and bwrap has no profile of its own; nothing of ours anywhere else.
bwrap_profile_reconcile() {
  apparmor_status --enabled > /dev/null 2>&1 || return 0
  hash apparmor_parser 2>/dev/null || return 0
  bwrap_profile_unload_ours
  [ "$(cat "$USERNS_SYSCTL_FILE" 2>/dev/null)" = 1 ] || return 0
  [ -x "$BWRAP_BIN" ] || return 0
  local state
  state="$(bwrap_attach_state)"
  if [ "$state" = unknown ]; then
    if bwrap_other_profile; then state=other; else state=none; fi
  fi
  [ "$state" = none ] || return 0
  bwrap_profile_install
}
# --- bwrap_profile end

# ---- The bots' headless browser ----------------------------------------------------------------------------------------------------
# The browser MOSS starts for bots where no app runs (packages/core/src/browser/headless: Chrome for Testing's headless shell, downloaded
# at the pinned digest and started from <MOSS_HOME>/browser/run/shared-<digest>/chrome-headless-shell-linux64/chrome-headless-shell) keeps
# Chromium's own sandbox on (never --no-sandbox), which needs a user namespace; where Ubuntu restricts them it gets none and does not start.
# The profile below grants `userns` to that one path under the default home (~/.moss) and confines nothing.
#   - Only where the restriction is on (as for bubblewrap above); where it is off nothing is installed and ours is removed.
#   - ONE profile for the machine: the file /etc/apparmor.d/moss-browser, the same name and the same text from MOSS and MOSS Code. Two
#     profiles (one per package) with one attachment would each claim the path; this one is rewritten identically by whichever installs,
#     and removed (after-remove.sh) only with the last MOSS package.
#   - Built and parse-checked in a private folder, then installed with `install`, as the profile for bubblewrap.
#   - A MOSS_HOME elsewhere than ~/.moss, and the AppImage, are not covered by this file (the engine's own fallback handles them).
# --- browser_profile begin
browser_profile_unload_ours() {
  [ -f "$BROWSER_PROFILE_TARGET" ] || return 0
  if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
    apparmor_parser --remove "$BROWSER_PROFILE_TARGET" || true
  fi
  rm -f "$BROWSER_PROFILE_TARGET"
}

browser_profile_install() {
  local work
  work="$(mktemp -d /run/moss-browser.XXXXXX 2>/dev/null || mktemp -d)" || return 0
  cat > "$work/moss-browser" <<'BROWSER_PROFILE'
# MOSS: lets the headless browser MOSS runs for bots make its user namespace where Ubuntu restricts them, so Chromium's own sandbox stays on.
# One file for the MOSS and MOSS Code packages (after-install.sh): written where the restriction is on, removed with the last package.
# To remove it by hand: sudo apparmor_parser -R /etc/apparmor.d/moss-browser && sudo rm /etc/apparmor.d/moss-browser
abi <abi/4.0>,

include <tunables/global>

profile moss-browser @{HOME}.moss/browser/run/shared-*/chrome-headless-shell-linux{64,-arm64}/chrome-headless-shell flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/moss-browser>
}
BROWSER_PROFILE
  if apparmor_parser --skip-kernel-load "$work/moss-browser" > /dev/null 2>&1; then
    install -m 0644 "$work/moss-browser" "$BROWSER_PROFILE_TARGET"
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; }; then
      # A profile that parses can still fail to load (a nested container): the package installs regardless.
      apparmor_parser --replace --write-cache --skip-read-cache "$BROWSER_PROFILE_TARGET" || true
    fi
  else
    echo "Skipping the AppArmor profile for the headless browser: this AppArmor can't parse it"
  fi
  rm -rf "$work"
}

browser_profile_reconcile() {
  apparmor_status --enabled > /dev/null 2>&1 || return 0
  hash apparmor_parser 2>/dev/null || return 0
  if [ "$(cat "$USERNS_SYSCTL_FILE" 2>/dev/null)" != 1 ]; then
    browser_profile_unload_ours
    return 0
  fi
  browser_profile_install
}
# --- browser_profile end

# dpkg's trigger on /etc/apparmor.d (the deb's `interest-noawait`): only the profile for bwrap, nothing else of this script.
# (The headless browser's profile is not reconciled here: like bwrap's it appears at the next install or upgrade if the sysctl is turned on later.)
if [ "${1:-}" = triggered ]; then
    bwrap_profile_reconcile
    exit 0
fi
# ----------------------------------------------------------------------------------------------------------------------------------

CLI='/opt/${sanitizedProductName}/resources/daemon/moss-core'

if type update-alternatives >/dev/null 2>&1; then
    # A plain link of ours from before the alternatives goes. A link to any other program is that package's: left as it is, and said.
    OTHERS_LINK=
    if [ -L '/usr/bin/moss' -a -e '/usr/bin/moss' ]; then
        case "$(readlink '/usr/bin/moss')" in
            '/etc/alternatives/moss') ;;
            /opt/moss-code/resources/daemon/moss-core|/opt/moss/resources/daemon/moss-core) rm -f '/usr/bin/moss' ;;
            *) OTHERS_LINK=1 ;;
        esac
    fi
    if [ -n "$OTHERS_LINK" ]; then
        echo "/usr/bin/moss is another program's link ($(readlink '/usr/bin/moss')) and is left as it is. MOSS's command is at $CLI"
    else
        update-alternatives --install '/usr/bin/moss' 'moss' "$CLI" 100 || { [ -e '/usr/bin/moss' ] || ln -sf "$CLI" '/usr/bin/moss'; }
    fi
else
    # Never over another package's link: MOSS and MOSS Code are two packages, each with this script, and `moss` is one command
    # (the same daemon in both, one release). The first to install owns the plain link; removing it leaves the other's.
    [ -e '/usr/bin/moss' ] || ln -sf "$CLI" '/usr/bin/moss'
fi

# The install marker (packages/core/src/update/install-marker.ts): this daemon updates through apt or dnf, never
# itself. A user's home is out of reach here (root, outside every session), so it sits beside the binary, where the
# daemon reads it first.
printf '{"kind":"package"}\n' > "$(dirname "$CLI")/install.json" || true

# The SUID Chromium sandbox helper only where the kernel has no working user namespaces. MOSS also carries MOSS Code's app as
# the background host (resources/host/, apps/moss/scripts/host-helper.mjs), with a sandbox helper of its own.
if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
    SANDBOX_MODE=4755
else
    SANDBOX_MODE=0755
fi
for SANDBOX in '/opt/${sanitizedProductName}/chrome-sandbox' '/opt/${sanitizedProductName}/resources/host/chrome-sandbox'; do
    [ -f "$SANDBOX" ] && { chmod "$SANDBOX_MODE" "$SANDBOX" || true; }
done

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

# The screen helper's desktop entry (x64 packages carry the helper; none on arm64): the Wayland desktop portal names the program that asks to
# share the screen from the entry `<app id>.desktop`, and the helper's app id is com.waifucave.moss.screen (native/screen/linux). Hidden
# from every menu (NoDisplay=true). One file for the machine, written by a script and not owned by either package: MOSS and MOSS Code each
# carry the helper, and a file named in both packages would stop dpkg installing the second. Its Exec names the helper of the package that
# wrote it; after-remove.sh points it at the other app's helper, or removes it with the last one.
SCREEN_HELPER='/opt/${sanitizedProductName}/resources/daemon/moss-screen'
SCREEN_ENTRY='/usr/share/applications/com.waifucave.moss.screen.desktop'
if [ -x "$SCREEN_HELPER" ]; then
    mkdir -p /usr/share/applications && printf '[Desktop Entry]\nType=Application\nName=MOSS Screen\nExec=%s\nNoDisplay=true\n' "$SCREEN_HELPER" > "$SCREEN_ENTRY.tmp" && chmod 644 "$SCREEN_ENTRY.tmp" && mv -f "$SCREEN_ENTRY.tmp" "$SCREEN_ENTRY" || rm -f "$SCREEN_ENTRY.tmp"
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

# The AppArmor profile (Ubuntu 24.04 and later restrict unprivileged user namespaces, which Electron's sandbox
# needs). Installed only where this AppArmor can parse it (abi/4.0), and loaded only outside a chroot.
if apparmor_status --enabled > /dev/null 2>&1; then
  APPARMOR_PROFILE_SOURCE='/opt/${sanitizedProductName}/resources/apparmor-profile'
  APPARMOR_PROFILE_TARGET='/etc/apparmor.d/${executable}'
  if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE" > /dev/null 2>&1; then
    cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      # A profile that parses can still fail to load (a nested container): the package installs regardless.
      apparmor_parser --replace --write-cache --skip-read-cache "$APPARMOR_PROFILE_TARGET" || true
    fi
  elif [ "$(cat "$USERNS_SYSCTL_FILE" 2>/dev/null)" = 1 ]; then
    # Said only where it matters: this system restricts user namespaces and can't read the entry. An older AppArmor
    # (Debian 12, Ubuntu 22.04: no `abi <abi/4.0>`, no `userns` rule) has no such restriction, needs no entry, and skips it quietly.
    echo "Skipping the AppArmor profile: this AppArmor can't parse it"
  fi
fi

bwrap_profile_reconcile
browser_profile_reconcile

# ---- One copy of what both apps carry -------------------------------------------------------------------------------------------
# MOSS and MOSS Code carry the same engine, plugins and Electron. Where both are installed, each large file of this package that
# is the other's byte for byte, with the same rights, owner and time (so either package's own check still reads the same),
# becomes a second name of it: about 2.5 GB once instead of twice. A package manager replaces a file and never writes into one,
# so updating or removing either app leaves the other's file as it was. What can't be linked (another disk, no `cmp`) stays a
# copy. MOSS's background host (resources/host) is MOSS Code's own app, so its files are looked for at the top of MOSS Code's.
# --- one_copy begin
one_copy() { # <this app's folder> <the other app's>
  local mine="$1" other="$2" list f a b
  [ -d "$mine" ] && [ -d "$other" ] && [ ! -L "$mine" ] && [ ! -L "$other" ] || return 0
  hash cmp 2>/dev/null || return 0
  list="$(mktemp)" || return 0
  (cd "$mine" && find . -type f -size +16383c ! -name chrome-sandbox) > "$list" 2>/dev/null
  while IFS= read -r f; do
    a="$mine/$f" b="$other/$f"
    case "$f" in ./resources/host/*) [ -f "$b" ] || b="$other/$(printf '%s' "$f" | sed 's|^\./resources/host/||')" ;; esac
    [ -f "$b" ] && [ ! -L "$b" ] && ! [ "$a" -ef "$b" ] || continue
    [ "$(stat -c '%s %a %u %g %Y' "$a")" = "$(stat -c '%s %a %u %g %Y' "$b")" ] || continue
    cmp -s "$a" "$b" || continue
    ln "$b" "$a.moss-one" 2>/dev/null || break
    mv -f "$a.moss-one" "$a" || rm -f "$a.moss-one"
  done < "$list"
  rm -f "$list"
}
# --- one_copy end
case '${sanitizedProductName}' in
  moss) one_copy '/opt/moss' '/opt/moss-code' || true ;;
  moss-code) one_copy '/opt/moss-code' '/opt/moss' || true ;;
esac
