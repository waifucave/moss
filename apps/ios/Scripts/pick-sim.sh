#!/bin/bash
# Picks the simulator a CI job runs on, by NAME (default "iPhone 17"), in the newest iOS runtime of the selected Xcode.
# `smallest`: the iPhone with the smallest screen that the newest iOS runs on, whatever it is called by then.
# If that runtime has no device of that name, one is created from the device type of the same name. Prints the details to
# stderr and the udid alone to stdout. CI only.
set -euo pipefail
NAME="${1:-iPhone 17}"
python3 - "$NAME" <<'PY'
import json, os, plistlib, subprocess, sys
name = sys.argv[1]
def sj(*a): return json.loads(subprocess.check_output(["xcrun", "simctl", *a, "-j"]))
rts = [r for r in sj("list", "runtimes")["runtimes"] if r.get("isAvailable") and r.get("name", "").startswith("iOS")]
if not rts:
    sys.exit("no available iOS runtime")
rts.sort(key=lambda r: [int(x) for x in r["version"].split(".")])
alld = sj("list", "devices", "available")["devices"]
if name == "smallest":
    def points(t):
        """The screen's size in points (the smaller one, where a phone folds)."""
        with open(os.path.join(t["bundlePath"], "Contents/Resources/capabilities.plist"), "rb") as f:
            found, left = [], [plistlib.load(f)]
        while left:
            one = left.pop()
            if isinstance(one, dict):
                # The phone's own screens; the television and the car it can draw on have a scale of 1.
                if all(isinstance(one.get(k), (int, float)) for k in ("width", "height", "scale")) and one["scale"] > 1:
                    found.append((one["width"] / one["scale"], one["height"] / one["scale"]))
                left.extend(one.values())
            elif isinstance(one, list):
                left.extend(one)
        return min(found, key=lambda s: s[0] * s[1], default=(1e6, 1e6))
    # Of every runtime of that iOS: the newest one can be there for a single new phone.
    major = rts[-1]["version"].split(".")[0]
    phones = list({t["name"]: t for r in rts if r["version"].split(".")[0] == major for t in r.get("supportedDeviceTypes", []) if t["name"].startswith("iPhone")}.values())
    if not phones:
        sys.exit("the newest iOS names no iPhone")
    sizes = {t["name"]: points(t) for t in phones}
    print("screens in points: " + ", ".join("%s %gx%g" % (n, *s) for n, s in sorted(sizes.items(), key=lambda x: x[1][0] * x[1][1])[:6]), file=sys.stderr)
    name = min(reversed(phones), key=lambda t: sizes[t["name"]][0] * sizes[t["name"]][1])["name"]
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
