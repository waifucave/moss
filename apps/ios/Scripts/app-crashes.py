#!/usr/bin/env python3
"""Print why an app of ours went away during the UI tests: the Mac's own crash reports, for our apps and their tests alone.

app-crashes.py <folder of reports> [test log ...]

Of a report only this is printed: what ended the app, the words it ended with (a Swift "Fatal error: ..."), and the frames of the thread
that crashed. No path of a home folder, no device, no list of what else ran. It never fails a job: the tests do that.
"""
import json
import pathlib
import re
import sys
import time

# The apps, their extensions, and the programs that drive the UI tests.
OURS = re.compile(r"^com\.waifucave\.moss(\.code)?\.ios(\.|$)|^com\.waifucave\.moss\..*\.xctrunner$")
RUNNERS = re.compile(r"^MOSS(Code)?UITests-Runner$")
CASE = re.compile(r"^Test Case '(.+?)' (started|passed|failed|skipped)\b")
GONE = re.compile(r"does not have a process ID|crashed|Test crashed|Restarting after unexpected exit")
FRAMES = 40
REPORTS = 6
WAIT = 60


def read(path):
    """A report is one line about it, then the report itself. None for anything else, and for one still being written."""
    try:
        head, _, body = path.read_text(errors="replace").partition("\n")
        head, body = json.loads(head), json.loads(body)
    except (OSError, ValueError):
        return None
    if not isinstance(head, dict) or not isinstance(body, dict) or not isinstance(body.get("exception"), dict):
        return None
    name = str(body.get("procName") or head.get("app_name") or "")
    bundle = str((body.get("bundleInfo") or {}).get("CFBundleIdentifier") or head.get("bundleID") or "")
    return body if OURS.search(bundle) or RUNNERS.search(name) else None


def plain(text, limit=400):
    return re.sub(r"/Users/[^/\s]+", "~", " ".join(str(text).split()))[:limit]


def frames(report, rows):
    images = report.get("usedImages") or []
    said = []
    for n, row in enumerate(rows[:FRAMES]):
        i = row.get("imageIndex")
        image = images[i].get("name", "?") if isinstance(i, int) and 0 <= i < len(images) else "?"
        place = f"{row['symbol']} + {row.get('symbolLocation', 0)}" if row.get("symbol") else f"+ {row.get('imageOffset', 0)}"
        source = f" ({pathlib.PurePath(str(row['sourceFile'])).name}:{row.get('sourceLine', '?')})" if row.get("sourceFile") else ""
        said.append(f"  {n:2} {image}  {plain(place)}{source}")
    if len(rows) > FRAMES:
        said.append(f"  … {len(rows) - FRAMES} more")
    return said


def lines(report):
    why, end = report["exception"], report.get("termination") or {}
    said = [f"what: {plain(' '.join(str(why[k]) for k in ('type', 'signal', 'subtype') if why.get(k)))}"]
    if end.get("indicator"):
        said.append(f"end: {plain(str(end.get('namespace', '')) + ' ' + str(end['indicator']))}")
    for words in (report.get("asi") or {}).values():
        said += [f"last words: {plain(w)}" for w in (words if isinstance(words, list) else [words])]
    if report.get("lastExceptionBacktrace"):
        said += ["raised at:", *frames(report, report["lastExceptionBacktrace"])]
    threads, at = report.get("threads") or [], report.get("faultingThread")
    if isinstance(at, int) and 0 <= at < len(threads):
        said += [f"thread {at} ({plain(threads[at].get('queue') or threads[at].get('name') or 'no name')}):", *frames(report, threads[at].get("frames") or [])]
    return said


def went_away(log):
    """Tests that began and have no result, or a line that says the app is gone."""
    missing, last = [], None
    for line in log.splitlines():
        event = CASE.match(line)
        if event:
            if event[2] == "started":
                if last:
                    missing.append(last)
                last = event[1]
            else:
                last = None
        elif "error: -[" in line and GONE.search(line) and last:
            missing.append(last)
    return list(dict.fromkeys(missing + ([last] if last else [])))


def found(folder):
    paths = sorted(folder.glob("**/*.ips"), key=lambda p: p.stat().st_mtime) if folder.is_dir() else []
    return [r for r in map(read, paths) if r]


def main(folder, logs, wait=WAIT):
    gone = [t for log in logs if (p := pathlib.Path(log)).is_file() for t in went_away(p.read_text(errors="replace"))]
    reports = found(folder)
    # The Mac writes a report a while after the app ended.
    until = time.monotonic() + (wait if gone else 0)
    while not reports and time.monotonic() < until:
        time.sleep(5)
        reports = found(folder)
    for test in gone:
        print(f"APP CRASH: no result, or no app any more: {test}")
    if not reports:
        print("APP CRASH: no report of our apps" + (". The app or its test went away without one." if gone else ""))
        return 0
    alike = {}
    for report in reports:
        alike.setdefault("\n".join(lines(report)), []).append(report)
    for text, same in list(alike.items())[:REPORTS]:
        name, times = plain(same[0].get("procName", "?")), ", ".join(str(r.get("captureTime", "?"))[:19] for r in same)
        print(f"::warning::{name} crashed {len(same)}x during the tests: {text.splitlines()[0]}")
        print(f"APP CRASH {name}, {len(same)}x, at {times}")
        print(text)
    if len(alike) > REPORTS:
        print(f"APP CRASH: {len(alike) - REPORTS} more kinds not printed")
    return 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("app-crashes.py <folder of reports> [test log ...]")
    sys.exit(main(pathlib.Path(sys.argv[1]), sys.argv[2:]))
