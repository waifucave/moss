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


def write(destination=STAMP):
    now = int(os.environ.get("MOSS_BUILT_AT") or time.time())
    version = (IOS.parents[1] / "VERSION").read_text().strip()
    git = subprocess.run(["git", "rev-parse", "--short=8", "HEAD"], cwd=IOS, capture_output=True, text=True)
    out = lines(now, version, git.stdout.strip() if git.returncode == 0 else "")
    destination.write_text("// Written by Scripts/stamp.py; never committed.\n" + "\n".join(out) + "\n")
    return out


if __name__ == "__main__":
    print("\n".join(write()))
