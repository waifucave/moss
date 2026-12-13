#!/usr/bin/env bash
# The helper ships THIRD-PARTY-NOTICES.txt beside its source. Every crate in the build tree must be named in it
# ("### <name> <version> (<licence>)"), and the Independent JPEG Group line (jpeg-encoder, through moss-screen-core) must be there.
set -u
cd "$(dirname "$0")"
runner="${SCREEN_RUNNER:-linux}"
row() { echo "[screen] $runner $1=$2"; }
file=THIRD-PARTY-NOTICES.txt
if [ ! -f "$file" ]; then row notices_file "false (missing)"; exit 1; fi
tree="$(cargo tree --locked -e normal --prefix none | awk '{print $1, $2}' | sort -u)" || { row notices_cover_every_crate "false (cargo tree failed)"; exit 1; }
n=0; missing=""
while read -r name ver; do
  [ -z "$name" ] && continue
  n=$((n + 1))
  grep -qF "### $name ${ver#v} " "$file" || missing="$missing $name-${ver#v}"
done <<<"$tree"
row notices_crates_in_tree "$n"
if [ -z "$missing" ]; then row notices_cover_every_crate true; else row notices_cover_every_crate "false (missing:$missing)"; fi
ok=0
if grep -qF "This software is based in part on the work of the Independent JPEG Group." "$file"; then row notices_ijg_line true; else row notices_ijg_line "false (line missing)"; ok=1; fi
if grep -qF "Unicode-3.0" "$file"; then row notices_unicode_3_0 true; else row notices_unicode_3_0 "false (unicode-ident's notice missing)"; ok=1; fi
[ -z "$missing" ] && [ "$ok" = 0 ]
