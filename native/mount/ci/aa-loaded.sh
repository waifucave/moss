#!/bin/bash
# CI only: whether an AppArmor profile whose name matches <ERE> (the whole name) is loaded, never passing for the
# wrong reason: aa-status must run, and must list at least one loaded profile, or the answer is "can't tell".
#   aa-loaded.sh <ERE>    exit 0: loaded; 1: not loaded; 2: aa-status failed or listed nothing (printed)
set -u
. "$(dirname "$0")/ci-only.sh"
out=$(sudo aa-status 2>&1); rc=$?
if [ "$rc" != 0 ]; then echo "aa-loaded: aa-status failed (exit $rc): $(printf '%s' "$out" | head -c 300)"; exit 2; fi
# Every loaded profile, in whichever mode (enforce, complain, unconfined…): the indented names after "N profiles are
# loaded." and before the processes part.
names=$(printf '%s\n' "$out" | awk '/profiles are loaded\./{on=1; next} /processes have profiles defined/{on=0} on && /^   /{sub(/^ +/, ""); print}')
[ -n "$names" ] || { echo "aa-loaded: aa-status listed no loaded profile: $(printf '%s' "$out" | head -c 300)"; exit 2; }
printf '%s\n' "$names" | grep -qxE -- "$1" && exit 0
exit 1
