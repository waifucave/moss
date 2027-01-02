"""Temporary: a spindump of each start of an app of ours, its threads that work and where."""
import re, subprocess, time
seen, n = set(), 0
def ours():
    out = subprocess.run(["ps", "-axo", "pid=,comm="], capture_output=True, text=True).stdout
    return [int(l.split(None, 1)[0]) for l in out.splitlines() if re.search(r"/MOSS( Code)?\.app/MOSS( Code)?$", l)]
print("IWS ready", flush=True)
while True:
    for pid in ours():
        if pid in seen: continue
        seen.add(pid); n += 1
        args = subprocess.run(["ps", "-o", "args=", "-p", str(pid)], capture_output=True, text=True).stdout
        m = re.search(r"-calmName (\S+)", args)
        if not m or not re.match(r"(empty|chat|session)-", m[1]): continue
        name, path = m[1], f"/tmp/iws-{pid}.txt"
        began = time.time()
        r = subprocess.run(["sudo", "-n", "spindump", str(pid), "14", "20", "-onlytarget", "-noprocessinfo", "-o", path], capture_output=True, text=True)
        subprocess.run(["sudo", "-n", "chmod", "644", path])
        try: text = open(path, errors="replace").read()
        except OSError as e: print(f"IWS {name} none {e} {r.stderr[:200]!r}", flush=True); continue
        print(f"IWS {name} pid {pid} rc {r.returncode} {len(text)} characters in {time.time() - began:.0f} s {r.stderr[:200]!r}", flush=True)
        blocks = re.split(r"\n(?=  Thread 0x)", text)
        print("\n".join("IWS " + name + " HEAD " + l[:200] for l in blocks[0].splitlines()[:30]), flush=True)
        def cpu(b):
            h = b.splitlines()[0]
            m = re.search(r"cpu time ([\d.]+)(ms|s)?", h)
            return float(m[1]) * (0.001 if m and m[2] == "ms" else 1) if m else 0
        for b in sorted(blocks[1:], key=cpu, reverse=True)[:7]:
            ls = b.splitlines()
            print(f"IWS {name} THREAD {ls[0][:260]}", flush=True)
            if "com.apple.main-thread" in ls[0]: continue
            for l in ls[1:130]: print(f"IWS {name} . {l[:230]}", flush=True)
    time.sleep(0.15)
