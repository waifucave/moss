#!/usr/bin/env bash
# Fetches the packages an apt install is about to need, several at once, each from the first Ubuntu mirror that is not slow. apt-retry.sh runs it before
# every install, and what it leaves in apt's archive folder apt then finds there and does not fetch again.
# Why: the runners' own mirror (azure.archive.ubuntu.com) gives some files at 50 to 100 kB/s while it gives others at 30 MB/s and archive.ubuntu.com
# gives the same files at 10 MB/s (2026-12-22: one ffmpeg install took 839 s and cut a gallery leg at its limit). apt fetches one by one and
# leaves a mirror only when it fails, never when it is slow.
# Usage: apt-get --print-uris ... | apt-fetch.sh <mirror list> <out dir>
#   stdin: apt's lines, 'URI' name size HASH:value. <mirror list>: the image's /etc/apt/apt-mirrors.txt (it may be missing).
# Only a file whose SHA-256 or SHA-512 is the one apt named (from the signed index) is put in <out dir>. Anything it can't fetch it leaves to apt: it
# never fails a step. Prints one line.
set -u
mirrors="${1:?apt-fetch: the mirror list}"; out="${2:?apt-fetch: the output folder}"
export SLOW_BYTES="${APT_FETCH_SLOW_BYTES:-500000}" SLOW_SECONDS="${APT_FETCH_SLOW_SECONDS:-4}"
work="$(mktemp -d)"; export work
trap 'rm -rf "$work"' EXIT

# The mirrors to try, in order: the image's list, then the archive's own names (an arm runner's are the ports').
bases_for() { # <uri> -> "<path>" on the first line, then one base per line
  case "$1" in
    mirror+file:*/apt-mirrors.txt/*)
      echo "${1#*/apt-mirrors.txt/}"
      { [ -f "$mirrors" ] && sed -E 's/[[:space:]].*$//; /^#/d; /^$/d; s#/*$#/#' "$mirrors"; echo "http://archive.ubuntu.com/ubuntu/"; } | awk '!seen[$0]++' ;;
    http://ports.ubuntu.com/ubuntu-ports/*)
      echo "${1#http://ports.ubuntu.com/ubuntu-ports/}"
      echo "http://ports.ubuntu.com/ubuntu-ports/"; echo "http://azure.ports.ubuntu.com/ubuntu-ports/" ;;
    http://*archive.ubuntu.com/ubuntu/*|http://security.ubuntu.com/ubuntu/*)
      echo "${1#http://*/ubuntu/}"
      echo "${1%%/ubuntu/*}/ubuntu/"; echo "http://archive.ubuntu.com/ubuntu/" ;;
  esac
}

fetch() { # <file with the bases> <name> <hash>
  local plan="$1" name="$2" hash="$3" path base sum kind n=0 total
  path="$(head -1 "$plan")"; total=$(($(wc -l < "$plan") - 1))
  kind="${hash%%:*}"
  while IFS= read -r base; do
    n=$((n + 1))
    # A mirror slower than the bound is left for the next one; the last is given its time.
    if [ "$n" -lt "$total" ]; then set -- --speed-limit "$SLOW_BYTES" --speed-time "$SLOW_SECONDS"; else set -- --max-time 240; fi
    curl -fsSL --connect-timeout 5 "$@" -o "$work/$name.part" "$base$path" 2>/dev/null || { echo "$name" >> "$work/moved-on"; continue; }
    sum="$(shasum -a "${kind#SHA}" "$work/$name.part" | cut -d' ' -f1)"
    if [ "$kind:$sum" = "$hash" ]; then mv "$work/$name.part" "$work/ok/$name"; return 0; fi
    echo "$name" >> "$work/moved-on"
  done < <(tail -n +2 "$plan")
  return 0
}
export -f fetch

mkdir "$work/ok" "$work/plan"
wanted=0
while read -r uri name _size hash; do
  uri="${uri#\'}"; uri="${uri%\'}"
  case "$hash" in SHA256:*|SHA512:*) ;; *) continue ;; esac
  case "$name" in */*|"") continue ;; *.deb) ;; *) continue ;; esac
  [ ! -s "$out/$name" ] || continue
  bases_for "$uri" > "$work/plan/$name"
  [ -s "$work/plan/$name" ] || continue
  wanted=$((wanted + 1))
  printf '%s\0%s\0%s\0' "$work/plan/$name" "$name" "$hash"
done > "$work/list"
[ "$wanted" -gt 0 ] || exit 0
start=$(date +%s)
xargs -0 -n 3 -P 8 bash -c 'fetch "$@"' _ < "$work/list"
got=$(find "$work/ok" -type f | wc -l | tr -d ' ')
if [ "$got" -gt 0 ]; then
  if [ -w "$out" ]; then cp "$work"/ok/* "$out/"; else sudo install -m 0644 "$work"/ok/* "$out/"; fi
fi
slow=0; [ ! -f "$work/moved-on" ] || slow=$(sort -u "$work/moved-on" | wc -l | tr -d ' ')
echo "apt-fetch: $got of $wanted packages fetched in $(($(date +%s) - start)) s ($slow left a slow or failing mirror for the next)"
exit 0
