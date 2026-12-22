#!/bin/bash
# Public traversal check for unsigned GitHub Mac builds. The private identity
# patterns stay on the signing machine. A read error must also fail the build.
set -eu
[[ "$1" == artifacts && $# -gt 1 ]] || exit 2
shift
status=0
LC_ALL=C grep -aFl -- 'PLANTED-IDENTITY-PROBE' "$@" || status=$?
[[ $status == 1 ]]
