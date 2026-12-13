#!/usr/bin/env bash
# Prints, for every crate in the build tree, its licence expression and the copyright lines of its licence files (read from the
# cargo registry sources the build fetched), and the full text of one MIT, one Apache-2.0 and the Unicode-3.0 licence file.
# THIRD-PARTY-NOTICES.txt is written from this output when the dependency tree changes.
set -u
cd "$(dirname "$0")"
reg="$(ls -d "$HOME"/.cargo/registry/src/*/ 2>/dev/null | head -1)"
cargo tree --locked -e normal --prefix none --format '{p}|{l}' | sort -u | while IFS='|' read -r pv lic; do
  name="${pv%% *}"; ver="${pv#* v}"; ver="${ver%% *}"
  dir="$reg$name-$ver"
  if [ ! -d "$dir" ]; then echo "@@@CRATE $name $ver|${lic:-none}|(own code)"; continue; fi
  echo "@@@CRATE $name $ver|${lic:-none}|$(ls "$dir" | grep -iE '^(LICENSE|COPYING|NOTICE|UNLICENSE)' | tr '\n' ' ')"
  for f in "$dir"/LICENSE* "$dir"/COPYING* "$dir"/NOTICE* "$dir"/UNLICENSE*; do
    [ -f "$f" ] && grep -hiE 'copyright|\(c\)' "$f" | sed 's/^[[:space:]]*//' | sort -u | sed "s/^/@@@COPY $name /"
  done
done
for spec in "MIT serde_json LICENSE-MIT" "APACHE serde_json LICENSE-APACHE" "UNICODE unicode-ident LICENSE-UNICODE"; do
  set -- $spec
  f="$(ls -d "$reg"$2-*/$3 2>/dev/null | head -1)"
  echo "@@@TEXT-BEGIN $1"; [ -n "$f" ] && cat "$f"; echo "@@@TEXT-END $1"
done
