#!/usr/bin/env python3
"""What keeps a runner's Mac busy while the UI tests run (.github/workflows/ios.yml).

  mac-busy.py sample <file>             writes a look every 5 s until it is ended: the processor time each program took, memory, swap
  mac-busy.py report <file> <xcodebuild log>   prints it, minute by minute, and closer for each test that failed or has no result

Tests that usually take 20 s sometimes stand almost still for minutes while the app does what it always does. The first run that wrote this down
(51869240918) named it: iOS's wallpaper programs. The home screen's own job `com.apple.springboard.posterboardupdate.prewarm`, handed in as a new
simulator starts, draws 368 pictures of all of iOS's wallpapers within two minutes, at a moment iOS chooses (8 to 30 minutes after the start).
In each part where it draws, a test stands still for those two minutes. Giving those programs the lowest priority changed nothing (run 51887677075:
three parts drew, three tests stood still); in two of them half of the processor time wasn't even used.
Waiting for a calm Mac before the tests is no way round it: over the first five minutes none of twelve Macs had a tenth of its processors free.
"""
import json
import os
import re
import subprocess
import sys
import time

EVERY = 5.0
CORES = os.cpu_count() or 1
# By the short names, 16 letters: asked for whole paths, `ps` hung for up to five minutes while the tests ran on, and nothing was written down.
LOOK = ("ps", "-Axo", "pid=,time=,ucomm=")


def measured():
    rows = [s.rstrip().split(None, 3) for s in out("ps", "-Axo", "pid=,ppid=,time=,ucomm=").splitlines()]
    names = {r[0]: r[3] for r in rows if len(r) == 4}
    look = []
    for r in rows:
        if len(r) != 4:
            continue
        pid, parent, clock, name = r
        if name in ("diagnosticd", "apsd", "log", "simctl", "logd", "xcodebuild"):
            name += "/" + names.get(parent, parent)
        look.append(f"{pid} {clock} {name}")
    return programs("\n".join(look))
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
    """By process: its name and the processor time it has had, from `ps -Axo pid=,time=,ucomm=`."""
    found = {}
    for line in text.splitlines():
        parts = line.split(None, 2)
        if len(parts) == 3 and parts[0].isdigit():
            try:
                found[int(parts[0])] = (parts[2].strip(), seconds(parts[1]))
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
    stats = out("vm_stat")
    pages = dict(re.findall(r'^"?([A-Za-z -]+)"?:\s+(\d+)', stats, re.M))
    size = re.search(r"page size of (\d+) bytes", stats)
    swap = re.search(r"used = ([\d.]+)M", out("sysctl", "-n", "vm.swapusage"))
    return {
        "swap": float(swap[1]) if swap else None,
        "swapins": int(pages["Swapins"]) if "Swapins" in pages else None,
        "swapouts": int(pages["Swapouts"]) if "Swapouts" in pages else None,
        "free": int(pages["Pages free"]) * int(size[1]) // (1024 * 1024) if size and "Pages free" in pages else None,
    }


def app_pids(now):
    # Even a wedged process can still be present without taking any CPU.
    return sorted(pid for pid, (name, _) in now.items() if name in ("MOSS", "MOSS Code"))


def sample(path):
    parent, before, last = os.getppid(), measured(), time.time()
    with open(path, "a") as f:
        # Ends with the step that started it, also where that was stopped at its limit.
        while os.getppid() == parent:
            time.sleep(EVERY)
            now, at = measured(), time.time()
            if not now:
                continue
            by = took(before, now)
            services = {n: round(s, 3) for n, s in by.items() if "/" in n and n.split("/")[0] in ("diagnosticd", "apsd", "log", "simctl", "logd", "xcodebuild")}
            for n in services:
                plain = n.split("/")[0]
                by[plain] = by.get(plain, 0) + by.pop(n)
            top = sorted(by.items(), key=lambda p: -p[1])[:8]
            f.write(json.dumps({"at": at, "for": at - last, "all": round(sum(by.values()), 2), "load": os.getloadavg()[0],
                                "services": services, "top": [[n, round(s, 2)] for n, s in top],
                                "app": app_pids(now), **memory()}) + "\n")
            f.flush()
            before, last = now, at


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
    first, last = looks[0], looks[-1]
    def delta(key):
        return "?" if None in (first[key], last[key]) else last[key] - first[key]

    swap = int(last["swap"]) if last["swap"] is not None else "?"
    detail = ""
    if "app" in last:
        pids = ", ".join(map(str, last["app"])) or "none"
        free = last["free"] if last["free"] is not None else "?"
        detail = f" | last sample: free {free} MiB, app PID {pids}"
    if late > 3 * EVERY:
        detail += f" | {int(late)} s between two looks"
    cpu = int(100 * sum(l["all"] for l in looks) / span)
    return (f"{cpu:3} % of {CORES}00 % | {top or 'nothing much'} | swap {swap} MB, "
            f"{delta('swapins')} in, {delta('swapouts')} out{detail}")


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
    if len(argv) == 3 and argv[1] == "sample":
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
