#!/bin/bash
# Picks the simulator a CI job runs on, by NAME (default "iPhone 17"), in the newest iOS runtime of the selected Xcode.
# If that runtime has no device of that name, one is created from the device type of the same name. Prints the details to
# stderr and the udid alone to stdout. CI only.
set -euo pipefail
NAME="${1:-iPhone 17}"
python3 - "$NAME" <<'PY'
import json, os, subprocess, sys
name = sys.argv[1]
def sj(*a): return json.loads(subprocess.check_output(["xcrun", "simctl", *a, "-j"]))
rts = [r for r in sj("list", "runtimes")["runtimes"] if r.get("isAvailable") and r.get("name", "").startswith("iOS")]
if os.getenv("MEASURE_RUNTIME"):
    rts = [r for r in rts if r["version"] == os.environ["MEASURE_RUNTIME"]]
if not rts:
    sys.exit("no available iOS runtime")
rts.sort(key=lambda r: [int(x) for x in r["version"].split(".")])
alld = sj("list", "devices", "available")["devices"]
print("runtimes: " + "; ".join(r["name"] + " [" + r["identifier"].split(".")[-1] + "]: " + ", ".join(d["name"] for d in alld.get(r["identifier"], [])) for r in rts), file=sys.stderr)
# Newest runtime that has a device of this name (the image can hold two runtimes of one iOS version).
udid = None
for rt in reversed(rts):
    hit = [d for d in alld.get(rt["identifier"], []) if d["name"] == name]
    if hit:
        udid = hit[0]["udid"]; break
if udid is None:
    types = [t for t in sj("list", "devicetypes")["devicetypes"] if t["name"] == name]
    if not types:
        sys.exit("no device or device type named " + name)
    for rt in reversed(rts):
        if any(t["identifier"] == types[0]["identifier"] for t in rt.get("supportedDeviceTypes", [])):
            udid = subprocess.check_output(["xcrun", "simctl", "create", "moss-ci " + name, types[0]["identifier"], rt["identifier"]]).decode().strip()
            print("created " + name + " in " + rt["name"], file=sys.stderr); break
    if udid is None:
        sys.exit("no runtime supports " + name)
print("simulator: " + name + " in " + rt["name"] + " (" + udid + ")", file=sys.stderr)
print(udid)
PY
