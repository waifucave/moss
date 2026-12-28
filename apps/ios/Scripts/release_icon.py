"""Stage the MOSS primary icon during project generation. Never edit a pinned face.

Each version wears a face of its own accord: the commit it is built from chooses one of the six, and the stamp of the last build in this
folder keeps it from being the same twice in a row. The same commit built again keeps its face."""

import json
from pathlib import Path
import shutil

import stamp

IOS = Path(__file__).resolve().parents[1]
ASSETS = IOS / "Apps/MOSS/Assets.xcassets"
PRIMARY = "MossRelease.appiconset"


def face_for(commit, before):
    """`before`: the last build's stamp here, empty where there is none."""
    last = int(before.get("MOSS_FACE", 0))
    if last in range(1, 7) and before.get("MOSS_COMMIT") == commit:
        return last
    face = int(commit or "0", 16) % 6 + 1
    return face % 6 + 1 if face == last else face


def stage(face, destination):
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


if __name__ == "__main__":
    commit = stamp.commit()
    chosen = face_for(commit, stamp.read())
    stage(chosen, ASSETS / PRIMARY)
    print(f"MOSS for iPhone at {commit or 'no commit'}, primary face {chosen}")
    print("\n".join(stamp.write(face=chosen)))
