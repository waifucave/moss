#!/bin/bash
# The deb's and the rpm's after-remove script, electron-builder's own for the `moss` link after-install.sh makes and
# the AppArmor profile. electron-builder fills in the executable's and the product's names.
#
# A user's login start (a systemd user unit running moss-core supervise, lane C's) is out of reach here: this runs
# as root, outside every user's session. The unit runs the engine copy in the user's MOSS home, which stays: once no
# MOSS app is installed, the next login start retires the unit itself (packages/core/src/platform/login/retire.ts),
# and `moss autostart remove` removes it at once.

# Only on a real removal. An upgrade runs the old package's script too: the deb's postrm with `upgrade`, and the rpm's
# %postun with 1 after the new package's %post, which would delete the link and the profile the new version just made.
case "${1:-}" in
  remove|purge|0) ;;
  *) exit 0 ;;
esac

CLI='/opt/${sanitizedProductName}/resources/daemon/moss-core'

if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove 'moss' "$CLI"
else
    # Only our own link: the other app's package (MOSS and MOSS Code share the one `moss` command) keeps its.
    if [ "$(readlink '/usr/bin/moss' 2>/dev/null)" = "$CLI" ]; then
        rm -f '/usr/bin/moss'
        # ...and the link goes to the other app's daemon when that one is installed (the same daemon, one release).
        for OTHER in /opt/moss-code/resources/daemon/moss-core /opt/moss/resources/daemon/moss-core; do
            if [ "$OTHER" != "$CLI" ] && [ -x "$OTHER" ]; then ln -sf "$OTHER" '/usr/bin/moss'; break; fi
        done
    fi
fi

# The install marker after-install.sh wrote beside the binary (no package owns it).
rm -f "$(dirname "$CLI")/install.json"

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

# Unload the profile before deleting it, so it isn't left enforced until the next reboot; not inside a chroot.
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi

# The shared profile for /usr/bin/bwrap (after-install.sh): with the last MOSS package only.
BWRAP_PROFILE_DEST='/etc/apparmor.d/moss-bwrap'
if [ -f "$BWRAP_PROFILE_DEST" ]; then
  OTHER_INSTALLED=
  for OTHER in /opt/moss-code/resources/daemon/moss-core /opt/moss/resources/daemon/moss-core; do
    if [ "$OTHER" != "$CLI" ] && [ -x "$OTHER" ]; then OTHER_INSTALLED=1; fi
  done
  if [ -z "$OTHER_INSTALLED" ]; then
    if apparmor_status --enabled > /dev/null 2>&1; then
      if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
        apparmor_parser --remove "$BWRAP_PROFILE_DEST" || true
      fi
    fi
    rm -f "$BWRAP_PROFILE_DEST"
  fi
fi

# The shared profile for the bots' headless browser (after-install.sh): with the last MOSS package only.
BROWSER_PROFILE_DEST='/etc/apparmor.d/moss-browser'
if [ -f "$BROWSER_PROFILE_DEST" ]; then
  OTHER_INSTALLED=
  for OTHER in /opt/moss-code/resources/daemon/moss-core /opt/moss/resources/daemon/moss-core; do
    if [ "$OTHER" != "$CLI" ] && [ -x "$OTHER" ]; then OTHER_INSTALLED=1; fi
  done
  if [ -z "$OTHER_INSTALLED" ]; then
    if apparmor_status --enabled > /dev/null 2>&1; then
      if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
        apparmor_parser --remove "$BROWSER_PROFILE_DEST" || true
      fi
    fi
    rm -f "$BROWSER_PROFILE_DEST"
  fi
fi

# The screen helper's desktop entry (after-install.sh): pointed at the other app's helper while that app is installed, removed with the last.
SCREEN_ENTRY='/usr/share/applications/com.waifucave.moss.screen.desktop'
if [ -f "$SCREEN_ENTRY" ]; then
  OTHER_HELPER=
  for OTHER in /opt/moss-code/resources/daemon /opt/moss/resources/daemon; do
    if [ "$OTHER/moss-core" != "$CLI" ] && [ -x "$OTHER/moss-screen" ]; then OTHER_HELPER="$OTHER/moss-screen"; break; fi
  done
  if [ -n "$OTHER_HELPER" ]; then
    printf '[Desktop Entry]\nType=Application\nName=MOSS Screen\nExec=%s\nNoDisplay=true\n' "$OTHER_HELPER" > "$SCREEN_ENTRY.tmp" && chmod 644 "$SCREEN_ENTRY.tmp" && mv -f "$SCREEN_ENTRY.tmp" "$SCREEN_ENTRY" || rm -f "$SCREEN_ENTRY.tmp"
  else
    rm -f "$SCREEN_ENTRY"
  fi
fi

# The folders left empty: the package manager kept the one that held install.json (removed above, after it had tidied up), and rpm the ones no package owns.
find '/opt/${sanitizedProductName}' -depth -type d -empty -delete 2>/dev/null || true
