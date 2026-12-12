#!/usr/bin/env bash
# The apt sources of an /etc/apt folder that are the Ubuntu archive, copied into another folder; every other source (a runner image's own third-party
# ones: Microsoft's, Docker's, a PPA) is left out. Nothing is changed in the source folder.
# Usage: apt-ubuntu-sources.sh <apt-etc-dir> <out-dir>   -> <out-dir>/sources.list and <out-dir>/sources.list.d/*; prints "kept N, set aside: <names>" on stdout.
# One-line files (*.list, sources.list): a line is kept when its URI is an Ubuntu host. Deb822 files (*.sources): a stanza is kept when every URI in
# its URIs field is. Ubuntu hosts: archive.ubuntu.com and any regional or azure mirror under it (xx.archive.ubuntu.com, azure.archive.ubuntu.com),
# security.ubuntu.com, ports.ubuntu.com (the arm runners), mirrors.ubuntu.com, and the images' own mirror list file:/etc/apt/apt-mirrors.txt.
set -eu
etc="${1:?apt-ubuntu-sources: the apt folder}"; out="${2:?apt-ubuntu-sources: the output folder}"
mkdir -p "$out/sources.list.d"; : > "$out/sources.list"

# The shared awk: ubuntu(uri) is 1 for an Ubuntu archive URI.
LIB='
function ubuntu(uri,   h) {
  if (uri ~ /^mirror\+file:\/etc\/apt\/apt-mirrors\.txt$/) return 1
  if (uri ~ /^mirror(\+[a-z]+)?:\/\/mirrors\.ubuntu\.com\//) return 1
  if (uri !~ /^[a-z+]+:\/\//) return 0
  sub(/^[a-z+]+:\/\//, "", uri); sub(/[\/:].*$/, "", uri); h = tolower(uri)
  return (h ~ /^([a-z0-9-]+\.)*archive\.ubuntu\.com$/ || h == "security.ubuntu.com" || h == "ports.ubuntu.com")
}'
oneline() { # prints the kept lines of a one-line file
  awk "$LIB"'
    /^[ \t]*deb(-src)?[ \t]/ { l = $0; sub(/^[ \t]*deb(-src)?[ \t]+/, "", l); if (l ~ /^\[/) sub(/^\[[^]]*\][ \t]*/, "", l); split(l, t, /[ \t]+/); if (ubuntu(t[1])) print $0 }' "$1"
}
deb822() { # prints the kept stanzas of a deb822 file, blank-line separated
  awk "$LIB"'
    function flush(   i, n, u, ok) {
      if (stanza != "" && uris != "") { n = split(uris, u, /[ \t]+/); ok = 1; for (i = 1; i <= n; i++) if (u[i] != "" && !ubuntu(u[i])) ok = 0; if (ok) printf "%s\n\n", stanza }
      stanza = ""; uris = ""
    }
    /^[ \t]*$/ { flush(); next }
    /^#/ { next }
    { stanza = (stanza == "" ? $0 : stanza "\n" $0); if (tolower($0) ~ /^uris:/) { uris = $0; sub(/^[^:]*:[ \t]*/, "", uris) } }
    END { flush() }' "$1"
}

kept=0; aside=""
take() { # <file> <kind> <dest>
  local f="$1" kind="$2" dest="$3" text
  [ -f "$f" ] || return 0
  if [ "$kind" = deb822 ]; then text="$(deb822 "$f")"; else text="$(oneline "$f")"; fi
  if [ -n "$text" ]; then
    printf '%s\n' "$text" >> "$dest"
    kept=$((kept + $(printf '%s\n' "$text" | grep -Ec '^[[:space:]]*(deb|Types:)' || true)))
  else
    case "$f" in */sources.list) ;; *) aside="$aside ${f##*/}";; esac
  fi
}
take "$etc/sources.list" oneline "$out/sources.list"
shopt -s nullglob
for f in "$etc"/sources.list.d/*.list; do take "$f" oneline "$out/sources.list.d/${f##*/}"; done
for f in "$etc"/sources.list.d/*.sources; do take "$f" deb822 "$out/sources.list.d/${f##*/}"; done
echo "kept $kept, set aside:${aside:- (none)}"
