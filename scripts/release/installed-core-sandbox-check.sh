#!/bin/bash
# The COMPILED, installed engine's bot sandbox on Linux (lane MQ, mq-16), through `moss-core sandbox status`, which runs one command the way a
# bot's Bash does (the engine's own fence over bubblewrap, in a throwaway home). Every row asserts on the COMMAND'S OWN OUTPUT, never on an
# exit code alone: before mq-16 the compiled binary read the shim's source path as an argument, printed its help and exited 0, so a command that
# never ran read as success.
#
#   scripts/release/installed-core-sandbox-check.sh <path to the installed moss-core> [--with-broker]
#
# Rows: the command runs (its own output, as this user); it writes its folder; it can't write outside it; a held name (a repo's .git/hooks) is
# refused; each refusal is paired with the same command outside the fence (which succeeds). With --with-broker: a command run with a granted
# (dummy) keyring item gets it, and the same command without the grant does not (needs dbus, gnome-keyring and libsecret-tools). Prints
# `installed-core: ok|FAIL <row>` and exits 1 on any FAIL.
set -u
core="${1:?the path of the installed moss-core}"
broker=0; [ "${2:-}" = "--with-broker" ] && broker=1
fails=0
row() { if [ "$1" = ok ]; then echo "installed-core: ok   $2"; else echo "installed-core: FAIL $2 :: $3" | cut -c1-600; fails=$((fails+1)); fi; }
status_of() { "$core" sandbox status "$@" 2>&1; }

home="$(mktemp -d)"; export MOSS_HOME="$home"; me="$(id -un)"

out="$(status_of "echo cmd-out:\$(id -un)")"
case "$out" in *"cmd-out:$me"*) case "$out" in *"— commands:"*) row FAIL "a command runs" "the help text came back: $out";; *) row ok "a command runs, as $me (its own output)";; esac;; *) row FAIL "a command runs" "$out";; esac

out="$(status_of 'echo mine > inside.txt && cat inside.txt')"
case "$out" in *mine*) row ok "it writes its own folder";; *) row FAIL "it writes its own folder" "$out";; esac

out="$(status_of 'touch "$(dirname "$HOME")/escaped.txt" 2>/dev/null && echo outside-WRITTEN || echo outside-refused')"
case "$out" in *outside-refused*) row ok "it can't write outside its folder";; *) row FAIL "it can't write outside its folder" "$out";; esac
t="$(mktemp -d)"; touch "$t/escaped.txt" 2>/dev/null && row ok "(control) the same write outside the fence works" || row FAIL "(control) the same write outside works" "no"

out="$(status_of 'echo x > .git/hooks/pre-commit 2>/dev/null && echo held-WRITTEN || echo held-refused')"
case "$out" in *held-refused*) row ok "a held name is refused (a repo's .git/hooks)";; *) row FAIL "a held name is refused" "$out";; esac
mkdir -p "$t/.git/hooks"; ( cd "$t" && echo x > .git/hooks/pre-commit ) 2>/dev/null && row ok "(control) the same write outside the fence works" || row FAIL "(control) the held-name write outside works" "no"

if [ "$broker" = 1 ]; then
  # A private session bus and keyring (scripts/with-private-secret-service.sh): one dummy item, granted to one run and not to another.
  dummy="dummy-credential-$RANDOM$RANDOM"
  out="$(bash "$(dirname "$0")/../with-private-secret-service.sh" bash -c '
    core="$1"; dummy="$2"
    printf %s "$dummy" | secret-tool store --label=moss-ci-dummy service moss-ci-dummy || { echo store-failed; exit 0; }
    echo "with-grant> $("$core" sandbox status --grant service=moss-ci-dummy "secret-tool lookup service moss-ci-dummy")"
    echo "no-grant> $("$core" sandbox status "secret-tool lookup service moss-ci-dummy")"
  ' x "$core" "$dummy" 2>&1)"
  # (the keyring daemon's own stderr can share a line with the marker, so the markers are found anywhere on a line)
  granted="$(printf '%s\n' "$out" | grep -o 'with-grant> .*')"; ungranted="$(printf '%s\n' "$out" | grep -o 'no-grant> .*')"
  case "$granted" in *"$dummy"*) row ok "a granted credential reaches the command through the installed engine's relay";; *) row FAIL "a granted credential reaches the command" "$out";; esac
  case "$ungranted" in *"$dummy"*) row FAIL "an ungranted run must not get it" "$ungranted";; *) row ok "(control) the same command without the grant does not get it";; esac
fi
rm -rf "$home" "$t"
exit $((fails > 0))
