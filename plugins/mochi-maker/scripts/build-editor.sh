#!/usr/bin/env bash
# Builds the Mochi Maker editor's web build from the commit pinned in editor-lock.json, with a relative base, and zips it
# with the project's LICENSE and THIRD_PARTY_NOTICES.md. Prints the zip's SHA-256 and size: those, and the address the zip
# is published at, go into editor-lock.json and then into the manifest's `downloads` entry.
#
# For CI only. It installs packages and runs a toolchain, so it refuses anywhere but a GitHub-hosted runner.
set -euo pipefail

if [ "${GITHUB_ACTIONS:-}" != "true" ] || [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ]; then
  echo "build-editor.sh runs on a GitHub-hosted runner only." >&2
  exit 2
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lock="$here/editor-lock.json"
repo="$(jq -r .repo "$lock")"
commit="$(jq -r .commit "$lock")"
tag="$(jq -r .tag "$lock")"
case "$commit" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;;
  *) echo "editor-lock.json has no commit." >&2; exit 2 ;;
esac

work="$(mktemp -d)"
out="${1:-${RUNNER_TEMP:-$work}/mochi-maker-editor}"
mkdir -p "$out"

git init -q "$work/src"
git -C "$work/src" remote add origin "https://github.com/$repo.git"
git -C "$work/src" fetch -q --depth 1 origin "$commit"
git -C "$work/src" checkout -q FETCH_HEAD
test "$(git -C "$work/src" rev-parse HEAD)" = "$commit" || { echo "fetched a commit other than the pinned one ($tag)." >&2; exit 1; }

cd "$work/src"
npm ci --no-audit --no-fund
npm run build:editor

dist="$work/src/packages/editor/dist"
test -f "$dist/index.html" || { echo "the build made no index.html." >&2; exit 1; }
# The build is served from a folder, so every address in it must be relative.
if grep -Eq '(src|href)="/' "$dist/index.html"; then
  echo "index.html has an address that is not relative." >&2
  exit 1
fi
cp LICENSE THIRD_PARTY_NOTICES.md "$dist/"

zip="$out/editor.zip"
rm -f "$zip"
(cd "$dist" && find . -type f | LC_ALL=C sort | sed 's|^\./||' | zip -q -X "$zip" -@)

if command -v sha256sum >/dev/null 2>&1; then sum="$(sha256sum "$zip" | cut -d' ' -f1)"; else sum="$(shasum -a 256 "$zip" | cut -d' ' -f1)"; fi
size="$(wc -c < "$zip" | tr -d ' ')"
echo "editor.zip repo=$repo tag=$tag commit=$commit"
echo "sha256=$sum"
echo "size=$size"
echo "path=$zip"
