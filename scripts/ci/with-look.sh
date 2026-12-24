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
# The files' contents come as the merge asks for them, and GitHub now and then refuses one: again from the start, a few times. A conflict stays one.
for try in 1 2 3 4; do
  git -c user.name=pictures -c user.email=pictures@localhost merge -q --no-edit "origin/$branch" && break
  [ -z "$(git ls-files -u)" ] || { echo "with-look: $branch conflicts with this branch"; git status --short | grep -E '^(U|.U|AA)' || true; exit 1; }
  [ "$try" -lt 4 ] || exit 1
  git reset -q --hard "$here"; sleep $((try * 5))
done
echo "with-look: $here with $branch at $(git rev-parse "origin/$branch")"
