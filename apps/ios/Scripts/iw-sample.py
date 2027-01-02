"""Temporary: samples each start of an app of ours and says which of its threads work, and where."""
import re, subprocess, sys, threading, time
IDLE = ("mach_msg", "workq_kernreturn", "cvwait", "semaphore_", "kevent", "select", "ulock_wait", "sigwait", "nanosleep", "mutexwait", "start_wqthread", "workq_open", "swtch_pri", "__read_nocancel")
ROW = re.compile(r"^(    [ +!:|]*)(\d+) (.*)$")
def says(name, text):
    print(f"IWS {name}: {len(text)} characters", flush=True)
    at = text.find("Call graph:")
    blocks, now = [], None
    for line in text[at:].splitlines()[1:]:
        if line.startswith("Total number"): break
        m = ROW.match(line)
        if not m: continue
        if re.match(r"Thread_", m[3]): now = [m[3], int(m[2]), []]; blocks.append(now)
        elif now is not None: now[2].append((len(m[1]), int(m[2]), m[3]))
    out = []
    for title, total, rows in blocks:
        busy = 0
        for i, (d, n, fn) in enumerate(rows):
            under = 0
            for (e, k, _) in rows[i + 1:]:
                if e <= d: break
                if e == min(x[0] for x in rows[i + 1:i + 2]): under += k
            if n - under > 0 and not any(w in fn.split("  (in")[0] for w in IDLE): busy += n - under
        out.append((busy, title, total, rows))
    for busy, title, total, rows in sorted(out, key=lambda o: -o[0])[:5]:
        print(f"IWS {name} THREAD {title[:150]}: {busy} of {total} at work", flush=True)
        if "main-thread" in title: continue
        said = 0
        for d, n, fn in rows:
            if n * 12 >= max(busy, 1) and said < 120: said += 1; print(f"IWS {name} . {' ' * ((d - 4) // 2)}{n} {re.sub(r' +\[0x.*', '', fn)[:200]}", flush=True)
    end = text.find("Sort by top of stack")
    for line in text[end:].splitlines()[1:22]: print(f"IWS {name} TOP {line.strip()[:160]}", flush=True)
def one(pid, name):
    path = f"/tmp/iws-{pid}.txt"
    r = subprocess.run(["sample", str(pid), "18", "5", "-mayDie", "-file", path], capture_output=True, text=True)
    try: says(name, open(path, errors="replace").read())
    except OSError as e: print(f"IWS {name}: {e} {r.stderr[:300]!r}", flush=True)
if len(sys.argv) > 1: one(int(sys.argv[1]), "try"); sys.exit()
print("IWS ready", flush=True)
seen = set()
while True:
    for l in subprocess.run(["ps", "-axo", "pid=,args="], capture_output=True, text=True).stdout.splitlines():
        m = re.match(r"\s*(\d+) \S*/MOSS( Code)?\.app/MOSS.* -calmName ((?:empty|chat|session)-\S+)", l)
        if m and m[1] not in seen: seen.add(m[1]); threading.Thread(target=one, args=(int(m[1]), m[3])).start()
    time.sleep(0.3)
