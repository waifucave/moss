"""What this build is: the repo's VERSION, a build number that only grows, the commit and the time, for both apps and their
notification extensions (`MOSSStamp.xcconfig`, read by MOSSBuild.xcconfig). Written as the project is generated, so generate it before
each build. Android stamps its apps the same way (apps/android/build.gradle.kts)."""

import os
from pathlib import Path
import subprocess
import time

IOS = Path(__file__).resolve().parents[1]
STAMP = IOS / "MOSSStamp.xcconfig"
# 2026-01-01 00:00 UTC: the build number is the minutes since then.
EPOCH = 1_767_225_600


def lines(now, version, commit):
    return [
        f"MARKETING_VERSION = {version}",
        f"CURRENT_PROJECT_VERSION = {(now - EPOCH) // 60}",
        f"MOSS_BUILT_AT = {now}",
        f"MOSS_COMMIT = {commit}",
    ]


def commit():
    git = subprocess.run(["git", "rev-parse", "--short=8", "HEAD"], cwd=IOS, capture_output=True, text=True)
    return git.stdout.strip() if git.returncode == 0 else ""


def read(source=STAMP):
    """The stamp of the last build in this folder; empty where there is none."""
    if not source.exists():
        return {}
    return dict(line.split(" = ", 1) for line in source.read_text().splitlines() if " = " in line)


def write(destination=STAMP, face=None):
    """`face`: the home-screen icon MOSS wears (release_icon.py), for the next build to wear another."""
    now = int(os.environ.get("MOSS_BUILT_AT") or time.time())
    version = (IOS.parents[1] / "VERSION").read_text().strip()
    out = lines(now, version, commit()) + ([] if face is None else [f"MOSS_FACE = {face}"])
    destination.write_text("// Written by Scripts/stamp.py; never committed.\n" + "\n".join(out) + "\n")
    return out


if __name__ == "__main__":
    print("\n".join(write()))
