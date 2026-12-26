"""Measure how much of first boot can pass before the tests start."""
import importlib.util
import os
from pathlib import Path
import subprocess
import time

spec = importlib.util.spec_from_file_location("busy", Path(__file__).with_name("mac-busy.py"))
busy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(busy)

start = time.monotonic()
limit = start + 240
last, before, quiet = start, {}, 0
while time.monotonic() < limit:
    try:
        text = subprocess.check_output(busy.LOOK, text=True, timeout=max(0.1, min(15, limit - time.monotonic())))
        now = busy.programs(text)
        load = os.getloadavg()[0]
    except (OSError, subprocess.SubprocessError):
        print("No load sample. Starting tests.", flush=True)
        break
    at = time.monotonic()
    if before and at > last:
        work = busy.took(before, now)
        boot = {name: round(100 * used / (at - last)) for name, used in work.items()
                if any(s in name for s in ("Poster", "mdworker", "mds", "spotlight", "Widget", "diagnosticd",
                                           "spindump", "STExtraction", "iconservices", "ReportCrash", "suggestd"))}
        quiet = quiet + 1 if load <= 120 and sum(boot.values()) < 50 else 0
        print(f"At {at-start:.0f} s, load {load:.2f}, startup CPU {sum(boot.values())}% of {busy.CORES*100}%: "
              f"{sorted(boot.items(), key=lambda row: -row[1])[:5]}", flush=True)
        if quiet == 2:
            print("Quiet in two consecutive samples. Starting tests.", flush=True)
            break
    before, last = now, at
    time.sleep(max(0, min(10, limit - at)))
else:
    print("Still busy after 240 s. Starting tests.", flush=True)
