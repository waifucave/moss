"""Stage the MOSS primary icon during project generation. Never edit a pinned face."""

import json
from pathlib import Path
import re
import shutil

import stamp

IOS = Path(__file__).resolve().parents[1]
ASSETS = IOS / "Apps/MOSS/Assets.xcassets"
PRIMARY = "MossRelease.appiconset"


def build_number():
    config = (IOS / "MOSSBuild.xcconfig").read_text()
    match = re.search(r"^MOSS_UPDATE\s*=\s*([1-9][0-9]*)\s*$", config, re.MULTILINE)
    if not match:
        raise ValueError("MOSSBuild.xcconfig needs a positive integer MOSS_UPDATE")
    return int(match[1])


def face_for_build(build):
    if build < 1:
        raise ValueError("Build numbers start at one")
    return (build - 1) % 6 + 1


def stage(build, destination):
    face = face_for_build(build)
    source = ASSETS / ("AppIcon" + (str(face) if face != 1 else "") + ".appiconset")
    manifest = source / "Contents.json"
    files = [manifest]
    variants = set()
    for image in json.loads(manifest.read_text())["images"]:
        variants.add(next((a["value"] for a in image.get("appearances", []) if a["key"] == "luminosity"), "light"))
        files.append(source / image["filename"])
    if not {"light", "dark", "tinted"}.issubset(variants):
        raise ValueError(f"Missing appearance in {source.name}")
    destination.mkdir(parents=True, exist_ok=True)
    for file in files:
        shutil.copyfile(file, destination / file.name)
    return face


if __name__ == "__main__":
    number = build_number()
    print(f"MOSS iPhone update {number}, primary face {stage(number, ASSETS / PRIMARY)}")
    print("\n".join(stamp.write()))
