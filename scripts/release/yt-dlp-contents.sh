#!/bin/bash
# What a staged yt-dlp single file (a PyInstaller archive) carries, for the licence review (plugins/moss/plugins/web/src/extract/THIRD-PARTY.md):
#   bash scripts/release/yt-dlp-contents.sh <the staged yt-dlp file> <the staged THIRD_PARTY_LICENSES.txt>
# Prints the interpreter and library versions yt-dlp itself reports (`yt-dlp -v`), the archive's bundled shared libraries and Python
# runtime files (PyInstaller's own archive viewer, installed from PyPI into a throwaway virtual environment: a CI runner only), the .dist-info folders of the Python packages
# in it, and the components the staged licence file covers, so each can be mapped to its licence by reading this output. Information:
# nothing here fails the job unless the file isn't there.
set -u
bin="${1:?the staged yt-dlp file}"; lic="${2:?the staged THIRD_PARTY_LICENSES.txt}"
[ -f "$bin" ] && [ -f "$lic" ] || { echo "yt-dlp-contents: missing $bin or $lic"; exit 1; }
echo "--- $(basename "$bin") -v (the interpreter and libraries it reports)"
"$bin" -v 2>&1 | sed -n 1,30p || true
echo "--- the archive's contents (pyi-archive_viewer)"
venv="$(mktemp -d)"
viewer="$venv/bin/pyi-archive_viewer"
if python3 -m venv "$venv" && "$venv/bin/python" -m pip install --quiet --disable-pip-version-check pyinstaller==6.22.3 >"$venv/pip.log" 2>&1; then echo "pyinstaller $("$venv/bin/python" -m pip show pyinstaller | sed -n 's/^Version: //p')"; else echo "(pyinstaller did not install:)"; tail -5 "$venv/pip.log" 2>/dev/null; fi
list="$(mktemp)"
if "$viewer" -l -r -b "$bin" > "$list" 2>&1 || "$viewer" -l "$bin" > "$list" 2>&1; then :; else echo "(the archive viewer failed; first lines:)"; sed -n 1,8p "$list"; fi
echo "entries: $(wc -l < "$list")"
echo "--- shared libraries and the Python runtime in it"
grep -E '\.(so|dylib)(\.[0-9.]+)?\b|libpython|python3[0-9]*|Python\.framework|^ *Python\b|base_library' "$list" | sed -E 's/^[[:space:]]+//' | sort -u | sed -n 1,200p
echo "--- Python packages in it (.dist-info)"
grep -oE '[A-Za-z0-9_.+-]+\.dist-info' "$list" | sort -u | sed -n 1,200p
echo "--- components THIRD_PARTY_LICENSES.txt covers (name | licence)"
awk '/^-{20,}$/{n++; next} {if(n%2==1 && $0 ~ / \| /) print}' "$lic" | sort -u
rm -rf "$list" "$venv"
