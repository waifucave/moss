"""Temporary comparison on hosted Macs. Only aggregate counts leave the runner."""
import collections
import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import time

root = Path(os.environ["RUNNER_TEMP"])
sim = os.environ["SIM"]
start = int((root / "measurement-start").read_text())
end = int(time.time())
looks = [json.loads(s) for s in (root / "busy.jsonl").read_text().splitlines()]
minutes = collections.defaultdict(list)
for look in looks:
    minutes[int((look["at"] - looks[0]["at"]) // 60)].append(look)
for minute, rows in [*minutes.items(), ("all", looks)]:
    by = collections.Counter()
    for row in rows:
        by.update(row["services"])
    duration = sum(r["for"] for r in rows)
    print("COST", minute, round(duration, 2), round(sum(r["load"] for r in rows)/len(rows), 1),
          round(100 * sum(r["all"] for r in rows)/duration, 1),
          {k: round(v * 100 / duration, 2) for k,v in sorted(by.items())}, flush=True)

def stamp(at):
    return datetime.datetime.fromtimestamp(at).strftime("%Y-%m-%d %H:%M:%S")

def counts(where, label, since, span=8):
    cmd = ["xcrun","simctl","spawn",sim,"log"] if where == "ios" else ["/usr/bin/log"]
    if label == "live":
        cmd += ["stream", "--style", "ndjson", "--level", "debug", "--timeout", str(span)]
    else:
        cmd += ["show", "--style", "ndjson", "--info", "--debug", "--start", stamp(since), "--end", stamp(since+span)]
    try:
        result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=32)
    except subprocess.TimeoutExpired:
        print("TIMEOUT", where, label, flush=True)
        return
    names, ap, moss, activities, instance = [collections.Counter() for _ in range(5)]
    for line in result.stdout.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or not row.get("processImagePath"):
            continue
        name = os.path.basename(row["processImagePath"])
        names[name] += 1
        if name in ("apsd","diagnosticd","log","logd","xcodebuild","MOSS","MOSS Code"):
            instance[(name, row.get("processID"))] += 1
        if name in ("apsd","MOSS","MOSS Code","xcodebuild","diagnosticd"):
            key = (name, row.get("subsystem"), row.get("category"), os.path.basename(row.get("senderImagePath") or ""))
            (ap if name=="apsd" else moss)[key] += 1
        if name=="apsd":
            msg = str(row.get("eventMessage","")).lower()
            for term in ("connect","error","fail","network","proxy","dns","retry","push","socket","timeout","certificate","token","sandbox","registration","invalid","denied","unreachable","disconnect","stream","backoff","authentication","identity","activation","keepalive","bag","courier","topic","entitlement"):
                if term in msg:
                    activities[term] += 1
    print("WRITERS", where, label, stamp(since), "seconds", span, "status", result.returncode, "events", sum(names.values()),
          "per sec", [(k,round(v/span,2)) for k,v in names.most_common(12)], "selected", instance.most_common(14), flush=True)
    print("APS",where,label,ap.most_common(6),activities.most_common(10),flush=True)
    print("OTHER",where,label,moss.most_common(6),flush=True)

windows = [("before", start-12)]
passed = set()
for path in sorted(root.glob("ui-quick-*.log")):
    log = path.read_text(errors="replace")
    passed.update("/".join(m) for m in re.findall(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' passed",log))
    times = re.findall(r"Start Test at (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)",log)
    if times:
        windows.append((path.stem, int(datetime.datetime.fromisoformat(times[-2 if len(times)>1 else -1]).timestamp())+3))
    print("XCODE OUTPUT", path.stem, len(log.splitlines()), "lines", "tests", times, flush=True)
print("WINDOW",stamp(start),stamp(end),end-start,flush=True)
for line in subprocess.run(["ps","-Axo","pid=,ppid=,ucomm="],text=True,stdout=subprocess.PIPE,timeout=15).stdout.splitlines():
    if line.split()[-1] in ("log","launchd_sim","diagnosticd","apsd","logd","simctl","xcodebuild"):
        print("PROCESS",line,flush=True)
for label, since in windows[1:]+windows[:1]:
    for where in ("ios","mac"):
        counts(where, label, since)
for where in ("ios","mac"):
    counts(where, "live", int(time.time()), 4)
missing = set(os.environ["ONLY_TESTS"].split()) - passed
print("CASES",len(passed),"missing",sorted(missing),flush=True)
for command in (["list"], ["print-disabled", "system"]):
    try:
        jobs = subprocess.run(["xcrun","simctl","spawn",sim,"launchctl",*command],stdout=subprocess.PIPE,text=True,timeout=10)
        print("PUSH JOBS",command,jobs.returncode,[s.strip() for s in jobs.stdout.splitlines() if "com.apple.apsd" in s],flush=True)
    except subprocess.TimeoutExpired:
        print("PUSH JOBS unavailable",flush=True)
if missing:
    raise SystemExit(1)
