#!/usr/bin/env python3
"""What keeps a runner's Mac busy while its simulator starts and while the UI tests run (.github/workflows/ios.yml).

  mac-busy.py settle <most seconds>     waits until the Mac has room again after the simulator's first start; never fails
  mac-busy.py sample <file>             writes a look every 5 s until it is ended: the processor time each program took, memory, swap
  mac-busy.py report <file> <xcodebuild log>   prints it, minute by minute, and closer for each test that failed or has no result

Tests that usually take 20 s sometimes stand almost still for minutes while the app does what it always does (26 of 72 second tries between 24 and
26 December): who took the Mac in that time was written nowhere.
"""
import json
import os
import re
import subprocess
import sys
import time

EVERY = 5.0
CORES = os.cpu_count() or 1
STARTED = re.compile(r"Test Case '-\[\w+\.(\w+ \w+)\]' started")
ENDED = re.compile(r"Test Case '-\[\w+\.(\w+ \w+)\]' (passed|failed) \(([\d.]+) seconds\)")
BEGAN = re.compile(r"Start Test at (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)")


def out(*command):
    try:
        return subprocess.run(command, capture_output=True, text=True, timeout=60).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def seconds(clock):
    """ps's processor time: `[[days-]hours:]minutes:seconds.hundredths`."""
    days, _, rest = clock.rpartition("-")
    total = 0.0
    for part in rest.split(":"):
        total = total * 60 + float(part)
    return total + (int(days) * 86400 if days else 0)


def programs(text):
    """By process: its name and the processor time it has had, from `ps -Axo pid=,time=,comm=`."""
    found = {}
    for line in text.splitlines():
        parts = line.split(None, 2)
        if len(parts) == 3 and parts[0].isdigit():
            try:
                found[int(parts[0])] = (parts[2].rsplit("/", 1)[-1], seconds(parts[1]))
            except ValueError:
                continue
    return found


def took(before, now):
    """Processor seconds by program since the look before; a process that is new counts with all it had."""
    by = {}
    for pid, (name, had) in now.items():
        was = before.get(pid)
        used = had - was[1] if was and was[0] == name and had >= was[1] else had
        if used > 0:
            by[name] = by.get(name, 0.0) + used
    return by


def memory():
    pages = dict(re.findall(r'^"?([A-Za-z -]+)"?:\s+(\d+)', out("vm_stat"), re.M))
    swap = re.search(r"used = ([\d.]+)M", out("sysctl", "-n", "vm.swapusage"))
    return {"swap": float(swap.group(1)) if swap else 0.0, "swapins": int(pages.get("Swapins", 0)), "swapouts": int(pages.get("Swapouts", 0))}


def sample(path):
    parent, before, last = os.getppid(), programs(out("ps", "-Axo", "pid=,time=,comm=")), time.time()
    with open(path, "a") as f:
        # Ends with the step that started it, also where that was stopped at its limit.
        while os.getppid() == parent:
            time.sleep(EVERY)
            now, at = programs(out("ps", "-Axo", "pid=,time=,comm=")), time.time()
            if not now:
                continue
            by = took(before, now)
            top = sorted(by.items(), key=lambda p: -p[1])[:8]
            f.write(json.dumps({"at": at, "for": at - last, "all": round(sum(by.values()), 2), "top": [[n, round(s, 2)] for n, s in top], **memory()}) + "\n")
            f.flush()
            before, last = now, at


def idle():
    """How much of the processors is free, in percent, over two seconds."""
    seen = re.findall(r"([\d.]+)% idle", out("top", "-l", "2", "-s", "2", "-n", "0"))
    return float(seen[-1]) if len(seen) > 1 else None


def settle(most, look=idle, clock=time.time, wait=time.sleep):
    """Two looks one after the other with half of the processors free."""
    start, free, seen = clock(), 0, []
    while clock() - start < most:
        now = look()
        seen.append(now)
        free = free + 1 if now is not None and now >= 50 else 0
        if free == 2:
            print("MAC BUSY: room after %d s (free: %s %%)" % (clock() - start, " ".join("?" if s is None else "%d" % s for s in seen)))
            return True
        wait(2)
    print("MAC BUSY: still no room after %d s, the tests begin all the same (free: %s %%)" % (clock() - start, " ".join("?" if s is None else "%d" % s for s in seen)))
    return False


def tests(log):
    """[(name, how it ended, from, to)] for the tests that failed or have no result; `to` is None where the log ends first."""
    found, name, begun = [], None, None
    for line in log.splitlines():
        m = STARTED.search(line)
        if m:
            if name and begun:
                found.append([name, "no result", begun, None])
            name, begun = m.group(1), None
        m = BEGAN.search(line)
        if m:
            begun = time.mktime(time.strptime(m.group(1), "%Y-%m-%d %H:%M:%S"))
            if found and found[-1][3] is None:
                found[-1][3] = begun
        m = ENDED.search(line)
        if m and m.group(1) == name:
            if m.group(2) == "failed" and begun:
                found.append([name, "failed", begun, begun + float(m.group(3))])
            name = None
    if name and begun:
        found.append([name, "no result", begun, None])
    return found


def said(looks):
    """One line for some looks: how much of the Mac was taken, by what, the swap, and the longest time between two looks."""
    span, by = sum(l["for"] for l in looks), {}
    for l in looks:
        for n, s in l["top"]:
            by[n] = by.get(n, 0.0) + s
    top = ", ".join("%s %d %%" % (n, 100 * s / span) for n, s in sorted(by.items(), key=lambda p: -p[1])[:5] if s / span >= 0.05)
    late = max(l["for"] for l in looks)
    return "%3d %% of %d00 %% | %s | swap %d MB, %d in, %d out%s" % (
        100 * sum(l["all"] for l in looks) / span, CORES, top or "nothing much", looks[-1]["swap"], looks[-1]["swapins"] - looks[0]["swapins"],
        looks[-1]["swapouts"] - looks[0]["swapouts"], " | %d s between two looks" % late if late > 3 * EVERY else "")


def report(looks, log):
    if not looks:
        return ["MAC BUSY: no look was written"]
    lines, first = [], looks[0]["at"]
    minutes = {}
    for l in looks:
        minutes.setdefault(int((l["at"] - first) // 60), []).append(l)
    for m, some in sorted(minutes.items()):
        lines.append("MAC BUSY minute %2d (%s): %s" % (m, time.strftime("%H:%M:%S", time.localtime(some[0]["at"])), said(some)))
    for name, how, since, until in tests(log):
        some = [l for l in looks if l["at"] >= since and (until is None or l["at"] - l["for"] <= until)]
        lines.append("MAC BUSY at %s, %s:" % (name, how))
        for i in range(0, min(len(some), 60), 6):
            lines.append("  after %3d s: %s" % (some[i]["at"] - since, said(some[i:i + 6])))
    return lines


def main(argv):
    if len(argv) == 3 and argv[1] == "settle":
        settle(float(argv[2]))
    elif len(argv) == 3 and argv[1] == "sample":
        sample(argv[2])
    elif len(argv) == 4 and argv[1] == "report":
        looks = []
        try:
            with open(argv[2]) as f:
                for line in f:
                    if line.endswith("\n"):
                        looks.append(json.loads(line))
            with open(argv[3], errors="replace") as f:
                log = f.read()
        except OSError as e:
            print("MAC BUSY: %s" % e)
            return
        print("\n".join(report(looks, log)))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
