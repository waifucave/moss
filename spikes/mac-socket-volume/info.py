#!/usr/bin/env python3
"""What `hdiutil info -plist` says about each attached image, and the detach rule built on it.

  info.py list                              one line per attached image: backing file, device, mount point
  info.py rule ENGINE_DIR [MOUNT_POINT]     devices whose backing file lies under ENGINE_DIR (and, when given, whose mount point is
                                            MOUNT_POINT): printed one per line, nothing else; `--detach` detaches each, force off
"""
import os
import plistlib
import subprocess
import sys


def images():
    raw = subprocess.run(["hdiutil", "info", "-plist"], capture_output=True, check=False).stdout
    if not raw:
        return []
    out = []
    for im in plistlib.loads(raw).get("images", []):
        path = im.get("image-path", "")
        for ent in im.get("system-entities", []):
            out.append({"image": path, "dev": ent.get("dev-entry", ""), "mount": ent.get("mount-point", ""), "content": ent.get("content-hint", "")})
    return out


def under(path, folder):
    if not path:
        return False
    p, f = os.path.realpath(path), os.path.realpath(folder)
    return p == f or p.startswith(f + os.sep)


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "list":
        for e in images():
            print("image=%s dev=%s mount=%s" % (e["image"], e["dev"], e["mount"]))
    elif cmd == "rule":
        engine = sys.argv[2]
        want = None if len(sys.argv) < 4 or sys.argv[3].startswith("--") else sys.argv[3]
        # A whole-disk entry has no mount point; its slices do. The rule detaches the WHOLE disk (the entry without a slice suffix) of an image whose
        # backing file is in the engine-only folder, and a mount point (if recorded) must be among the image's own.
        by_image = {}
        for e in images():
            by_image.setdefault(e["image"], []).append(e)
        for image, ents in by_image.items():
            if not under(image, engine):
                continue
            if want is not None and not any(e["mount"] and os.path.realpath(e["mount"]) == os.path.realpath(want) for e in ents):
                continue
            disk = sorted((e["dev"] for e in ents if e["dev"]), key=len)[0]
            print(disk)
            if "--detach" in sys.argv:
                r = subprocess.run(["hdiutil", "detach", disk], capture_output=True, text=True)
                print("detach %s rc=%d %s" % (disk, r.returncode, (r.stdout + r.stderr).strip()[:120]))
