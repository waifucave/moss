"""Temporary: runs `sample` on the app that asks for it, and says where its main thread was."""
import collections, glob, os, re, subprocess, sys, time
DIR = "/tmp/iw-sample"
LINE = re.compile(r"^(\s*[+!:| ]*)(\d+) (.+?)\s+\(in ([^)]*)\)")
OWN = ("MOSS.debug.dylib", "MOSS Code.debug.dylib", "MOSS", "MOSS Code")
IDLE = ("mach_msg", "workq_kernreturn", "cvwait", "semaphore_", "kevent", "select", "ulock_wait", "__sigwait", "nanosleep", "mutexwait", "__read", "start_wqthread")
def others(name, text):
    blocks, now = [], None
    for line in text.splitlines():
        if line.startswith("Total number"): break
        if re.match(r"^\s+\d+ Thread_", line):
            now = [line.strip(), int(line.split()[0]), []]; blocks.append(now)
        elif now is not None:
            m = LINE.match(line)
            if m: now[2].append((len(m[1]), int(m[2]), m[3], m[4]))
    for title, total, rows in blocks:
        top, inc, stack = collections.Counter(), collections.Counter(), []
        for depth, n, fn, lib in rows:
            while stack and stack[-1][0] >= depth: stack.pop()
            if stack: top[stack[-1][1]] -= n
            key = (fn[:110], lib)
            if key not in [s[1] for s in stack]: inc[key] += n
            top[key] += n; stack.append((depth, key))
        busy = sum(n for (fn, lib), n in top.items() if not any(i in fn for i in IDLE))
        if busy * 20 < total: continue
        print(f"IWS {name} THREAD {title[:120]}: {busy} of {total} at work", flush=True)
        for what, c, most in (("in", inc, 40), ("self", top, 10)):
            for (fn, lib), n in c.most_common(most):
                if n * 20 > busy: print(f"IWS {name}   {what} {n} {fn} ({lib})", flush=True)
def says(name, text):
    main = False; stack = []; inc = collections.Counter(); own = collections.Counter(); top = collections.Counter(); total = 0; tree = []
    for line in text.splitlines():
        if re.match(r"^\s+\d+ Thread_", line):
            main = total == 0
            stack = []
            if main: total = int(line.split()[0])
            continue
        if line.startswith("Total number"): break
        m = LINE.match(line) if main else None
        if not m: continue
        depth, n, fn, lib = len(m[1]), int(m[2]), m[3], m[4]
        while stack and stack[-1][0] >= depth: stack.pop()
        if stack: top[stack[-1][1]] -= n
        key = (fn[:150], lib)
        if key not in [s[1] for s in stack]: inc[key] += n
        top[key] += n
        stack.append((depth, key))
        tree.append((len(stack), n, fn, lib))
    idle = sum(n for (fn, lib), n in top.items() if "mach_msg" in fn)
    busy = max(1, total - idle)
    print(f"IWS == {name}: {total} samples of the main thread, {busy} at work", flush=True)
    for title, rows in (("ours", [(k, n) for k, n in inc.most_common() if k[1] in OWN][:45]), ("all", inc.most_common(95)), ("self", top.most_common(30))):
        for (fn, lib), n in rows:
            if n > 0 and n * 200 >= busy: print(f"IWS {name} {title} {100*n/busy:.1f}% {fn} ({lib})", flush=True)
print("IWS ready", flush=True)
while True:
    for ask in glob.glob(DIR + "/*.ask"):
        try: pid = open(ask).read().strip()
        except OSError: continue
        if not pid: continue
        os.remove(ask)
        name = os.path.basename(ask)[:-4]
        r = subprocess.run(["sample", pid, "4" if "page" in name else "2", "1", "-mayDie"], capture_output=True, text=True)
        print(f"IWS ran {name} pid {pid} rc {r.returncode} out {len(r.stdout)} err {r.stderr[:300]!r} head {r.stdout[:200]!r}", flush=True)
        if "busy" in name: others(name, r.stdout)
        else: says(name, r.stdout)
    time.sleep(0.1)
