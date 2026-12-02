#!/bin/bash
# The macOS mount helper's signature, checked one way everywhere (scripts/try/verify.sh on a release build, and the
# fs-mount-helper workflow on its ad hoc signed build): the hardened runtime is on, and no entitlement opens it to the
# user's other processes (get-task-allow, DYLD_* variables, foreign libraries). The helper holds the mount link's
# token; the hardened runtime without get-task-allow refuses task_for_pid and makes dyld ignore DYLD_* (no restrict
# flag needed: the security review of 12-02).
#   mount-helper-signature.sh <moss-mount>    prints one line; exit 0 when both hold
set -u
f="$1"
codesign -dvvv "$f" 2>&1 | grep -qE 'flags=0x[0-9a-f]+\([^)]*runtime' || { echo "mount helper: not signed with the hardened runtime ($f)"; exit 1; }
n=$(codesign -d --entitlements - --xml "$f" 2>/dev/null | grep -cE 'get-task-allow|allow-dyld-environment-variables|disable-library-validation')
[ "$n" = 0 ] || { echo "mount helper: carries an opening entitlement ($f)"; exit 1; }
# Built without the CI rows' test hooks: the build settings Go records in the binary name no tags.
command -v go >/dev/null || { echo "mount helper: no go here to read its build settings"; exit 1; }
bs=$(go version -m "$f" 2>/dev/null) || { echo "mount helper: go can't read its build settings ($f)"; exit 1; }
printf '%s\n' "$bs" | grep -qE '^\s+build\s+-tags' && { echo "mount helper: built with tags: $(printf '%s\n' "$bs" | grep -E '^\s+build\s+-tags' | head -1)"; exit 1; }
echo "mount helper: hardened, no get-task-allow or other opening entitlement, no build tags"
