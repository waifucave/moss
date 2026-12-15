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
# macOS only: which library the bundled `readline` module links, Apple's libedit or GNU Readline (the licence credits depend on it). The module's
# file is read out of the PyInstaller archive (its own reader, from the pip install above) into a throwaway folder and judged from its load
# commands (`otool -L`) and, if the library is linked statically, from the version strings in it.
if [ "$(uname)" = Darwin ]; then
  echo "--- readline in the macOS build"
  "$venv/bin/python" - "$bin" <<'PY'
import os, re, subprocess, sys, tempfile
try:
    from PyInstaller.archive.readers import CArchiveReader
    reader = CArchiveReader(sys.argv[1])
    names = list(reader.toc.keys())
    cands = [n for n in names if re.search(r"readline", n, re.I) or re.search(r"(^|/)lib(edit|readline)[^/]*$", n, re.I)]
    print("archive entries naming readline or libedit:", cands or "(none)")
    mods = [n for n in cands if re.search(r"readline[^/]*\.(so|dylib)$", n)]
    if not mods:
        print("yt-dlp macOS readline links: <other> (evidence: no readline extension module in the archive; entries: %s)" % (cands or "none"))
        sys.exit(0)
    out = tempfile.mkdtemp()
    path = os.path.join(out, "readline.so")
    with open(path, "wb") as f:
        f.write(reader.extract(mods[0]))
    otool = subprocess.run(["otool", "-L", path], capture_output=True, text=True).stdout
    print(otool.strip())
    deps = [l.split()[0] for l in otool.splitlines()[1:] if l.strip()]
    data = open(path, "rb").read()
    strings = {k: bool(re.search(k.encode(), data)) for k in ("GNU Readline", "EditLine", "libedit", "libreadline")}
    print("strings in the module:", strings)
    dyn = [d for d in deps if re.search(r"libedit|libreadline", d)]
    if any("libedit" in d for d in dyn):
        verdict = "libedit"
    elif any("libreadline" in d for d in dyn):
        verdict = "GNU Readline"
    elif strings["GNU Readline"] and not strings["EditLine"]:
        verdict = "GNU Readline"
    elif strings["EditLine"] or strings["libedit"]:
        verdict = "libedit"
    else:
        verdict = "<other>"
    print("yt-dlp macOS readline links: %s (evidence: %s; dependencies %s; strings %s)" % (verdict, mods[0], dyn or deps, [k for k, v in strings.items() if v] or "none"))
except SystemExit:
    raise
except Exception as e:
    print("yt-dlp macOS readline links: <other> (evidence: could not be read: %s: %s)" % (type(e).__name__, e))
PY
fi
rm -rf "$list" "$venv"
