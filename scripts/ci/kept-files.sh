#!/usr/bin/env bash
# Whether what a job keeps for another arrives whole. In run 51246625707 a .deb of 1740 MB came out of actions/download-artifact with 1388 MB, the step
# said success, and the job failed later, at apt, with words that named no cause.
#
#   kept-files.sh list <artifact> <files…>        where they are built, before the upload: writes <artifact>.sha256 beside them (upload it with them)
#   kept-files.sh check <folder> <artifacts…>     after the download: says each file that is missing or not the one listed, removes it, and gives the
#                                                 step's output `again`: the artifacts to fetch once more, as a pattern for download-artifact ("": all whole)
#   kept-files.sh whole <folder> <artifacts…>     the same look after the second fetch; anything not whole ends the job here, before an install
set -euo pipefail
verb="${1:?kept-files: list, check or whole}"; shift
sum() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
bytes() { wc -c < "$1" | tr -d ' '; }

if [ "$verb" = list ]; then
  name="${1:?kept-files: the artifact}"; shift
  [ "$#" -gt 0 ] || { echo "::error::kept-files: no files to list for $name"; exit 1; }
  folder="$(dirname "$1")"
  for f in "$@"; do
    [ "$(dirname "$f")" = "$folder" ] && [ -f "$f" ] || { echo "::error::kept-files: $f is not a file in $folder"; exit 1; }
  done
  for f in "$@"; do
    n="$(basename "$f")"
    printf '%s %s %s\n' "$(sum < "$f" | cut -d' ' -f1)" "$(bytes "$f")" "$n"
  done > "$folder/$name.sha256.new"
  mv "$folder/$name.sha256.new" "$folder/$name.sha256"
  echo "kept-files: $name:"; cat "$folder/$name.sha256"
  exit 0
fi
case "$verb" in check | whole) ;; *) echo "::error::kept-files: list, check or whole, not $verb"; exit 2 ;; esac

folder="${1:?kept-files: the folder}"; shift
[ "$#" -gt 0 ] || { echo "::error::kept-files: no artifact named"; exit 2; }
again=()
for name in "$@"; do
  short=0
  if [ ! -s "$folder/$name.sha256" ]; then
    echo "kept-files: $name: its list did not arrive"; short=1
  else
    while read -r want size n; do
      f="$folder/$n"
      if [ ! -f "$f" ]; then echo "kept-files: $n did not arrive"; short=1
      elif [ "$(bytes "$f")" != "$size" ]; then echo "kept-files: $n arrived with $(bytes "$f") of $size bytes"; rm -f "$f"; short=1
      elif [ "$(sum < "$f" | cut -d' ' -f1)" != "$want" ]; then echo "kept-files: $n arrived with other content than it was built with"; rm -f "$f"; short=1
      else echo "kept-files: $n is whole ($size bytes)"; fi
    done < "$folder/$name.sha256"
  fi
  [ "$short" = 0 ] || again+=("$name")
done
if [ "$verb" = whole ]; then
  [ "${#again[@]}" = 0 ] || { echo "::error::kept-files: ${again[*]} did not arrive whole, fetched twice: nothing is installed"; exit 1; }
  exit 0
fi
pattern=""
if [ "${#again[@]}" = 1 ]; then pattern="${again[0]}"; elif [ "${#again[@]}" -gt 1 ]; then pattern="{$(IFS=,; echo "${again[*]}")}"; fi
[ -z "$pattern" ] || echo "::warning title=download cut short::${again[*]} did not arrive whole and is fetched once more"
echo "again=$pattern" >> "${GITHUB_OUTPUT:-/dev/stdout}"
