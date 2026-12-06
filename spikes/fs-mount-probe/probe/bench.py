#!/usr/bin/env python3
"""One workload of fact 5 (cost), timed inside one process: bench.py <dir> <workload>.

<dir> holds the far computer's fixture (made by the harness): stat.txt, dir1000/ (1,000 files),
one1m (1 MiB), small/ (2,000 small files in 20 folders), repo/ (a git repo of 200 files).
Prints {"workload":…, "ms":…, "ok":…} on one line. The harness runs it with a hard timeout."""
import json, os, subprocess, sys, time

d, w = sys.argv[1], sys.argv[2]
t0 = time.perf_counter()
ok, note = True, ""
try:
    if w == "stat":
        os.stat(os.path.join(d, "stat.txt"))
    elif w == "readdir1000":
        p = os.path.join(d, "dir1000")
        names = os.listdir(p)
        for n in names:
            os.lstat(os.path.join(p, n))
        note = f"{len(names)} entries"
    elif w == "read1m":
        with open(os.path.join(d, "one1m"), "rb") as f:
            n = len(f.read())
        note = f"{n} bytes"
    elif w == "grep2000":
        r = subprocess.run(["grep", "-r", "-l", "needle", os.path.join(d, "small")], capture_output=True, text=True)
        note = f"{len(r.stdout.splitlines())} files matched"
        ok = r.returncode == 0
    elif w == "gitstatus":
        r = subprocess.run(["git", "-C", os.path.join(d, "repo"), "status", "--porcelain"], capture_output=True, text=True)
        ok = r.returncode == 0
        note = (r.stderr or "").strip()[:120] or f"{len(r.stdout.splitlines())} changed"
    else:
        ok, note = False, "unknown workload"
except Exception as e:  # what the program saw is the fact
    ok, note = False, f"{type(e).__name__}: {e}"[:200]
print(json.dumps({"workload": w, "ms": round((time.perf_counter() - t0) * 1000, 1), "ok": ok, "note": note}))
