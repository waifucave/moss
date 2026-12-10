#!/bin/bash
# Picks the simulator a CI job runs on, by NAME (default "iPhone 17"), in the newest iOS runtime of the selected Xcode.
# If that runtime has no device of that name, one is created from the device type of the same name. Prints the details to
# stderr and the udid alone to stdout. CI only.
set -euo pipefail
NAME="${1:-iPhone 17}"
python3 - "$NAME" <<'PY'
import json, subprocess, sys
name = sys.argv[1]
def sj(*a): return json.loads(subprocess.check_output(["xcrun", "simctl", *a, "-j"]))
rts = [r for r in sj("list", "runtimes")["runtimes"] if r.get("isAvailable") and r.get("name", "").startswith("iOS")]
if not rts:
    sys.exit("no available iOS runtime")
rts.sort(key=lambda r: [int(x) for x in r["version"].split(".")])
rt = rts[-1]
devs = sj("list", "devices", "available")["devices"].get(rt["identifier"], [])
print("runtime " + rt["name"] + " (" + rt["version"] + "); devices there: " + ", ".join(d["name"] for d in devs), file=sys.stderr)
hit = [d for d in devs if d["name"] == name]
if hit:
    udid = hit[0]["udid"]
else:
    types = [t for t in sj("list", "devicetypes")["devicetypes"] if t["name"] == name]
    if not types:
        sys.exit("no device or device type named " + name)
    udid = subprocess.check_output(["xcrun", "simctl", "create", "moss-ci " + name, types[0]["identifier"], rt["identifier"]]).decode().strip()
    print("created " + name + " in " + rt["name"], file=sys.stderr)
print("simulator: " + name + " in " + rt["name"] + " (" + udid + ")", file=sys.stderr)
print(udid)
PY
