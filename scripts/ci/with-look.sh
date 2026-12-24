#!/usr/bin/env bash
# On a runner: joins another branch into this checkout, so pictures are drawn with a look that is not on this branch yet. Nothing is pushed; a conflict stops
# the run. Usage: scripts/ci/with-look.sh <branch>
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "with-look: runs in CI only"; exit 1; }
branch="${1:?with-look: the branch}"
[[ "$branch" =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "with-look: not a branch's name"; exit 1; }
here="$(git rev-parse HEAD)"
more=(); [ "$(git rev-parse --is-shallow-repository)" = true ] && more=(--unshallow)
git fetch -q --filter=blob:none --no-tags ${more[@]+"${more[@]}"} origin "$here" "+refs/heads/$branch:refs/remotes/origin/$branch"
git -c user.name=pictures -c user.email=pictures@localhost merge -q --no-edit "origin/$branch"
echo "with-look: $here with $branch at $(git rev-parse "origin/$branch")"
