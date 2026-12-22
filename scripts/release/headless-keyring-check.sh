#!/bin/bash
# The INSTALLED engine on a computer reached without a desktop login: a Secret Service is there but locked, nothing in the session can unlock
# it (no DISPLAY), and systemd is older than 256 (Ubuntu 24.04's 255: no `systemd-creds --user`). The engine crash-looped at boot there ("the
# secrets file is locked: the keyring is locked, and there's no systemd-creds to seal the key with instead"). Each row prints
# `[hk] ok|FAIL <row>`; the script exits 1 on any FAIL. GitHub-hosted runners only (sudo, throwaway keyrings and passwords, the runner's own home).
#
#   bash scripts/release/headless-keyring-check.sh <path to the installed moss-core>
#
# Scenarios (the engine is started the way the app starts it, through `autostart enable`, a `systemd --user` unit):
#   fresh      a fresh home, the keyring locked: the engine answers in the normal time, a secret saved is read back after a restart, no restart loop
#   existing   a file sealed under the keyring's key, the keyring locked again: the engine is up in wait mode, the file's bytes unchanged, the sentence shown, and
#              after the unlock the secrets are readable WITHOUT a restart
#   desktop    the keyring unlocked from the start (a desktop session): still the keyring (the file's header says secret-service)
#   no-service no Secret Service on the bus at all: still the key file
set -u
core="${1:?the path of the installed moss-core}"
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "refusing to run off a GitHub-hosted runner"; exit 2; }
fails=0
row() { if [ "$1" = ok ]; then echo "[hk] ok   $2"; else echo "[hk] FAIL $2 :: $3" | cut -c1-700; fails=$((fails+1)); fi; }
uid="$(id -u)"; export XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus"
unit=moss-core.service; home_dir="$HOME/.moss"; secrets="$home_dir/secrets.enc"
sudo loginctl enable-linger "$(id -un)" >/dev/null 2>&1 || true
for _ in $(seq 1 40); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 1; done
unset DISPLAY WAYLAND_DISPLAY MOSS_HOME

answers() { "$core" autostart status --json 2>/dev/null | grep -q '"running":true'; }
wait_answer() { local t0=$SECONDS; while [ $((SECONDS - t0)) -lt "$1" ]; do answers && { echo $((SECONDS - t0)); return 0; }; sleep 1; done; echo "$1+"; return 1; }
header_byte() { od -An -tu1 -j1 -N1 "$secrets" 2>/dev/null | tr -d ' '; }
crashes_since() { journalctl --user -u "$unit" --since "$1" --no-pager 2>/dev/null | grep -c 'daemon crashed'; }
keyring_stop() { pkill -u "$uid" gnome-keyring-d 2>/dev/null; sleep 1; }
password_file="$(mktemp)"; od -An -N16 -tx1 /dev/urandom | tr -d ' \n' > "$password_file"   # a throwaway password, deleted with the runner
keyring_locked() { busctl --user get-property org.freedesktop.secrets /org/freedesktop/secrets/collection/login org.freedesktop.Secret.Collection Locked 2>&1 | head -1; }
keyring_open() { keyring_locked | grep -q 'b false'; }
# A keyring started unlocked. A running engine asks the Secret Service by itself with D-Bus auto-start on, so a call in the gap after the stop can start a
# locked keyring that takes the bus name first: --replace takes the name from it. Returns 0 only once the login keyring says it is open (10 s at most).
keyring_unlocked() {
  keyring_stop
  gnome-keyring-daemon --replace --unlock --components=secrets < "$password_file" >/dev/null 2>&1
  for _ in $(seq 1 10); do keyring_open && return 0; sleep 1; done
  return 1
}
# A setup row: the harness's own keyring, never charged to the engine.
keyring_setup_row() { keyring_open && row ok "setup ($1): the harness's keyring came up open" || row FAIL "setup ($1): the harness's keyring did not come up open" "Locked = $(keyring_locked)"; }
# A session's keyring as a login starts it: running, its login keyring locked, a control socket the login's password can later be handed to (`--unlock`).
keyring_start_locked() {
  keyring_stop
  local env; env="$(gnome-keyring-daemon --start --components=secrets 2>/dev/null | grep '^GNOME_KEYRING_CONTROL=' | head -1)"
  [ -n "$env" ] && export "$env"
  echo "[hk] a keyring started the way a login starts it: control socket ${GNOME_KEYRING_CONTROL:-none}; Locked = $(keyring_locked)"
}
# The person signing in at the desktop: PAM hands the login password to the RUNNING keyring, which unlocks in place (it is not restarted).
keyring_unlock_in_place() {
  gnome-keyring-daemon --unlock --components=secrets < "$password_file" >/dev/null 2>&1
  echo "[hk] the keyring after the in-place unlock: Locked = $(keyring_locked)"
}
reset() {
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
  "$core" autostart disable >/dev/null 2>&1 || true
  keyring_stop
  rm -rf "$home_dir" "$HOME/.local/share/keyrings"
  systemctl --user reset-failed "$unit" >/dev/null 2>&1 || true
}
start() { "$core" autostart enable >/dev/null 2>&1; }
secret_set() { printf 'dummy-key-%s\n' "$1" | "$core" credentials set openai 2>&1 | tail -2; }
# The unfiltered list covers enabled plugins only, and even a signed-out row names its provider.
# Read the slot we wrote through the running engine. Never print credential material or CLI errors.
check_secret() {
  local state
  if ! state="$("$core" credentials list openai 2>/dev/null)"; then
    row FAIL "$1" "could not query the OpenAI sign-in"
  elif [ "$state" = "moss/model-openai  0  api-key  signed-in" ]; then
    row ok "$1: $state"
  else
    row FAIL "$1" "OpenAI API key slot 0 did not report signed-in"
  fi
}
log_has() { grep -qF -- "$1" "$home_dir/logs/daemon.log" 2>/dev/null; }
no_value_anywhere() { ! { journalctl --user -u "$unit" --no-pager 2>/dev/null; cat "$home_dir"/logs/*.log 2>/dev/null; cat "$home_dir/notices.json" 2>/dev/null; } | grep -q 'dummy-key-'; }

echo "[hk] the pieces: $(systemctl --version | head -1); DISPLAY='${DISPLAY:-}'; secret service on the user bus: $(busctl --user list 2>/dev/null | grep -c 'org.freedesktop.secrets'); core: $core"

# ---- fresh: the runner as it is (a keyring there, locked, nothing can unlock it)
reset; t0="$(date '+%Y-%m-%d %H:%M:%S')"; start
t="$(wait_answer 20)" && row ok "fresh: the engine answers its socket in $t s" || row FAIL "fresh: the engine did not answer ($t s)" "$(journalctl --user -u "$unit" -n 8 --no-pager 2>&1 | tail -8)"
n="$(crashes_since "$t0")"; [ "$n" = 0 ] && row ok "fresh: no restart loop (0 crashes in the journal)" || row FAIL "fresh: $n restarts in the journal" "supervise crashed the engine"
secret_set one >/dev/null; check_secret "fresh: before the restart"
systemctl --user restart "$unit"; t="$(wait_answer 20)" && row ok "fresh: the engine answers again after a restart in $t s" || row FAIL "fresh: no answer after a restart" ""
check_secret "fresh: after the restart"
[ "$(header_byte)" = 6 ] && row ok "fresh: the header records the choice (6: a key file chosen over a locked keyring, a fresh home)" || row FAIL "fresh: header byte is '$(header_byte)'" "expected 6"
[ "$(stat -c %a "$home_dir/secrets.key" 2>/dev/null)" = 600 ] && row ok "fresh: the key file is the user's alone (600)" || row FAIL "fresh: key file mode $(stat -c %a "$home_dir/secrets.key" 2>&1)" ""
no_value_anywhere && row ok "fresh: no secret value in the journal, the log or the notices" || row FAIL "fresh: a secret value is in a log" ""
echo "[hk] fresh: the engine's status: $("$core" autostart status 2>&1 | head -2 | tr '\n' ' ')"

# ---- desktop: the keyring unlocked from the start
# Its rows, and the existing scenario's (which needs the file this one seals under an open keyring), run only once the harness's
# keyring is open: a keyring that did not come up is the setup row's, never the engine's.
reset; keyring_unlocked; keyring_setup_row desktop
desktop_open=no
if keyring_open; then
  desktop_open=yes; start
  t="$(wait_answer 20)" && row ok "desktop: the engine answers in $t s" || row FAIL "desktop: no answer" "$(journalctl --user -u "$unit" -n 6 --no-pager 2>&1 | tail -6)"
  secret_set two >/dev/null; check_secret "desktop: before locking"
  [ "$(header_byte)" = 2 ] && row ok "desktop: still the keyring (header 2: secret-service), no key file" || row FAIL "desktop: header byte '$(header_byte)'" "expected 2"
  [ ! -e "$home_dir/secrets.key" ] && row ok "desktop: no key file made" || row FAIL "desktop: a key file was made" ""
else
  echo "[hk] desktop and existing: their rows are not run (the harness's keyring is not open)"
fi

# ---- existing: the file above is sealed under the keyring's key; the keyring is now locked again (a new login-less session)
# (the whole scenario, to its header row, runs only when the desktop scenario's keyring was open)
if [ "$desktop_open" = yes ]; then
systemctl --user stop "$unit"; sleep 1
before="$(sha256sum "$secrets" | cut -d' ' -f1)"
keyring_start_locked    # a keyring running, its login keyring locked (it needs the password)
t0="$(date '+%Y-%m-%d %H:%M:%S')"; systemctl --user start "$unit"
t="$(wait_answer 25)" && row ok "existing: the engine is up in wait mode, answering its socket in $t s" || row FAIL "existing: no answer ($t s)" "$(journalctl --user -u "$unit" -n 8 --no-pager 2>&1 | tail -8)"
echo "[hk] existing: the keyring before the unlock: Locked = $(keyring_locked)"
n="$(crashes_since "$t0")"; [ "$n" = 0 ] && row ok "existing: no restart loop" || row FAIL "existing: $n restarts" ""
sleep 3
[ "$(sha256sum "$secrets" | cut -d' ' -f1)" = "$before" ] && row ok "existing: nothing re-keyed, replaced or deleted (the file's bytes are unchanged)" || row FAIL "existing: the secrets file changed" ""
[ ! -e "$home_dir/secrets.key" ] && row ok "existing: no key file made over it" || row FAIL "existing: a key file appeared" ""
grep -q 'secrets-waiting' "$home_dir/notices.json" 2>/dev/null && row ok "existing: the person is told (a notice: $(grep -o 'locked in this computer[^"]*' "$home_dir/notices.json" | head -1 | cut -c1-110)...)" || row FAIL "existing: no notice" "$(head -c 300 "$home_dir/notices.json" 2>&1)"
echo "[hk] existing: what the CLI says: $("$core" credentials list 2>&1 | head -3 | tr '\n' ' ' | cut -c1-300)"
# The person signs in at the desktop: the keyring is unlocked with its password. The engine is NOT restarted. On a runner the running keyring cannot always be
# unlocked in place (no PAM, no prompter): then it is replaced by one started unlocked, and the engine's old connection is to a keyring that is gone.
# The engine never waits on the keyring at start: while it is shut it checks again every 10 s, doubling to 60 s, and takes the keys once it is open (the
# secrets-waiting notice removed), with no restart. The rows after the unlock run only once the harness's keyring is open (a setup row says when it is not).
pid_before="$(systemctl --user show -p MainPID --value "$unit")"
keyring_unlock_in_place
replaced=no
if ! keyring_open; then replaced=yes; keyring_unlocked; echo "[hk] the running keyring did not unlock in place here: it was replaced by one started unlocked; Locked = $(keyring_locked)"; fi
keyring_setup_row existing
if keyring_open; then
  # 90 s: a whole 60 s interval of the engine's checks, and its time to read the keys.
  for i in $(seq 1 18); do grep -q 'secrets-waiting' "$home_dir/notices.json" 2>/dev/null || break; sleep 5; done
  if grep -q 'secrets-waiting' "$home_dir/notices.json" 2>/dev/null; then
    row FAIL "existing: 90 s after the unlock the running engine had not taken the keys (the notice is still there; keyring replaced: $replaced)" "a NEW process: $("$core" credentials list 2>&1 | head -2 | tr '\n' ' ' | cut -c1-120); the engine's journal: $(journalctl --user -u "$unit" --no-pager -n 3 2>&1 | cut -c1-200 | tr '\n' '|')"
  else
    row ok "existing: after the unlock the notice went, within $((i*5)) s, with NO restart (main pid $pid_before -> $(systemctl --user show -p MainPID --value "$unit"); keyring replaced: $replaced)"
  fi
  check_secret "existing: after the unlock"
else
  echo "[hk] existing: the rows after the unlock are not run (the harness's keyring is not open)"
fi
[ "$(header_byte)" = 2 ] && row ok "existing: the file is still sealed under the keyring (header 2)" || row FAIL "existing: header byte '$(header_byte)'" ""
fi   # the existing scenario

# ---- no-service: nothing provides org.freedesktop.secrets on the bus (the activation files moved away, restored after)
reset
for f in /usr/share/dbus-1/services/org.freedesktop.secrets.service /usr/share/dbus-1/services/org.gnome.keyring.service; do [ -f "$f" ] && sudo mv "$f" "$f.off"; done
keyring_stop; dbus-send --session --type=method_call --dest=org.freedesktop.DBus / org.freedesktop.DBus.ReloadConfig >/dev/null 2>&1 || true; echo "[hk] no-service: secret service on the bus now: $(busctl --user list 2>/dev/null | grep -c "org.freedesktop.secrets")"; systemctl --user daemon-reload; start
t="$(wait_answer 20)" && row ok "no-service: the engine answers in $t s" || row FAIL "no-service: no answer" "$(journalctl --user -u "$unit" -n 6 --no-pager 2>&1 | tail -6)"
secret_set three >/dev/null
[ "$(header_byte)" = 4 ] && row ok "no-service: still the plain key file (header 4)" || row FAIL "no-service: header byte '$(header_byte)'" "expected 4"
for f in /usr/share/dbus-1/services/org.freedesktop.secrets.service.off /usr/share/dbus-1/services/org.gnome.keyring.service.off; do [ -f "$f" ] && sudo mv "$f" "${f%.off}"; done

reset
rm -f "$password_file"
echo "[hk] done: $fails failing row(s)"
[ "$fails" = 0 ]
