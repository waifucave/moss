#!/usr/bin/env python3
"""Deals an app's UI tests into parts that CI runs side by side, each on its own runner (.github/workflows/ios.yml).

  ui-parts.py deal <enumerated.json> <times.json> <part> <of>   prints the part's tests, one `Target/Class/test` a line
  ui-parts.py ran <list> <xcodebuild log> <iPhone|iPad>         fails if a test of the list has no result in the log, or was skipped and may not be there
  ui-parts.py skips <xcodebuild log> <iPhone|iPad>              fails if a test was skipped that may not be skipped on that device
  ui-parts.py times <times.json> <xcodebuild log>...            rewrites the times from logs (a test's shortest pass, else its shortest failure)

`enumerated.json` is what the BUILT test bundle says it holds (xcodebuild -enumerate-tests), never a list kept by hand: a new test is dealt out with
the others, and since every part deals the same tests with the same times, each test is in exactly one part. The times (seconds) only balance the
parts: a test they don't know counts as 30 s, and one that is gone counts for nothing.

The accessibility audits (`…Audits` classes) have the first parts to themselves, as many as their share of the time is. Mixed in with the other tests,
the system's contrast check of the first screen at the largest text sometimes never came to an end (2 of 8 runs on 24 December, on lanes that shared
no code), and every audit after it in that simulator failed too, until the part's time was up. In a simulator that ran nothing else it has not been seen.

`SmallestPhoneUITests` is in no part: it runs on another phone, in a job of its own.
"""
import json
import re
import sys

UNKNOWN = 30.0
ELSEWHERE = "SmallestPhoneUITests"
# What a test costs beside its own time: ending the app, the next test's start.
BETWEEN = 2.0
# The only tests that may be skipped, each with why: a row for one app in a class that both apps build. Any other skipped test fails its part, except those
# of ONLY_ON, on the other kind of device.
SKIPS = {
    "MOSSUITests/RestUITests/testTheListsMenuComesToRest": "the list of sessions: MOSS Code has it",
    "MOSSUITests/RestUITests/testTheList": "the list of sessions: MOSS Code has it",
    "MOSSUITests/RestUITests/testAnOpenOne": "an open session: MOSS Code has it",
    "MOSSCodeUITests/RestUITests/testWhatTheFacesCost": "a bot's face: MOSS has it",
    "MOSSCodeUITests/RestUITests/testABotUnderSettings": "a bot's face: MOSS has it",
    "MOSSUITests/RestUITests/testHowLongAnOpenMenuTakesToRest": "a menu of MOSS Code",
    "MOSSCodeUITests/ConnectorPageUITests/testAPageThatIsGoneCanBeAskedForAgain": "a page in a bot's chat: MOSS has it",
    "MOSSCodeUITests/ConnectorPageUITests/testJapaneseActionsWhenAPageIsGoneOrTheConversationNeedsShortening": "a page in a bot's chat: MOSS has it",
    "MOSSUITests/ConnectorPageUITests/testOpenFromSessionConnectors": "a session's own connectors: MOSS Code has them",
    "MOSSCodeUITests/ShopPictures/testMakeADemoBot": "a bot is made in MOSS",
    "MOSSUITests/ShopPictures/testDemoSessionPanels": "the panels of a session: MOSS Code has them",
}
# Classes with rows for one kind of device. Such a row may be skipped on the other kind; skipped on its own it fails.
ONLY_ON = {
    "MOSSCodeUITests/CodePadPictures": "iPad",
    "MOSSUITests/WidePictures": "iPad",
    "MOSSUITests/NameContrastUITests": "iPad",
    "MOSSUITests/RemoteScreenUITests": "iPhone",
    "MOSSCodeUITests/RemoteScreenUITests": "iPhone",
}
DEVICES = ("iPhone", "iPad")
SKIPPED = re.compile(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' skipped \(")
RESULT = re.compile(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' (passed|failed) \(([\d.]+) seconds\)")


def enumerated(data):
    """Every enabled test of `xcodebuild -enumerate-tests -test-enumeration-style flat -test-enumeration-format json`."""
    if data.get("errors"):
        sys.exit("ui-parts: xcodebuild could not list the tests: %s" % data["errors"])
    tests = set()
    for value in data["values"]:
        for t in value["enabledTests"]:
            name = t["identifier"].removesuffix("()")
            if name.split("/")[1] != ELSEWHERE:
                tests.add(name)
    if not tests:
        sys.exit("ui-parts: the test bundle lists no test")
    return sorted(tests)


def deal(tests, times, parts):
    """The audits in the first parts, by their share of the time, the other tests in the rest of them."""
    audits = [t for t in tests if t.split("/")[1].endswith("Audits")]
    if not audits or len(audits) == len(tests) or parts == 1:
        return spread(tests, times, parts)
    rest = [t for t in tests if t not in set(audits)]
    share = spread(audits, times, 1)[1][0] / spread(tests, times, 1)[1][0]
    own = min(max(1, round(parts * share)), parts - 1)
    first, load = spread(audits, times, own)
    others, loads = spread(rest, times, parts - own)
    return first + others, load + loads


def spread(tests, times, parts):
    """The longest test first, each to the part with the least so far (the lowest number on a tie)."""
    out = [[] for _ in range(parts)]
    load = [0.0] * parts
    for t in sorted(tests, key=lambda t: (-times.get(t, UNKNOWN), t)):
        at = min(range(parts), key=lambda i: (load[i], i))
        out[at].append(t)
        load[at] += times.get(t, UNKNOWN) + BETWEEN
    return [sorted(p) for p in out], load


def results(text):
    return [("%s/%s/%s" % m.group(1, 2, 3), m.group(4), float(m.group(5))) for m in RESULT.finditer(text)]


def skipped(text):
    """The tests that were skipped and have no other result."""
    seen = {name for name, _, _ in results(text)}
    return sorted({"%s/%s/%s" % m.group(1, 2, 3) for m in SKIPPED.finditer(text)} - seen)


def why(test, device):
    """Why a test may be skipped on `device`; None where it may not."""
    if test in SKIPS:
        return SKIPS[test]
    only = ONLY_ON.get(test.rsplit("/", 1)[0])
    return "only on an %s" % only if only and only != device else None


def said(tests, device):
    """Prints each skipped test with its reason; how many of them may not be skipped here."""
    bad = 0
    for t in tests:
        reason = why(t, device)
        if reason:
            print("ui-parts: %s skipped: %s" % (t, reason))
        else:
            bad += 1
            print("::error::%s was skipped on an %s, and nothing in ui-parts.py says that it may be" % (t, device))
    return bad


def missing(tests, text):
    seen = {name for name, _, _ in results(text)} | set(skipped(text))
    return [t for t in tests if t not in seen]


BEGAN = re.compile(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' started")


def hung(tests, text):
    """The missing tests that had begun: where a run stopped at its time limit was waiting."""
    began = {"%s/%s/%s" % m.group(1, 2, 3) for m in BEGAN.finditer(text)}
    return [t for t in missing(tests, text) if t in began]


def times_of(texts):
    best = {}
    for text in texts:
        for name, result, seconds in results(text):
            key = (result != "passed", seconds)
            if name not in best or key < best[name]:
                best[name] = key
    return {name: round(best[name][1]) for name in sorted(best)}


def read(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read()


def main(argv):
    if len(argv) == 5 and argv[0] == "deal":
        part, of = int(argv[3]), int(argv[4])
        if not 1 <= part <= of:
            sys.exit("ui-parts: part %d of %d" % (part, of))
        tests = enumerated(json.loads(read(argv[1])))
        times = json.loads(read(argv[2]))
        parts, load = deal(tests, times, of)
        new = sum(t not in times for t in tests)
        print("ui-parts: %d tests in %d parts of about %s s; this is part %d, %d tests%s" % (len(tests), of, ", ".join("%.0f" % x for x in load), part, len(parts[part - 1]), "; %d of all have no time yet" % new if new else ""), file=sys.stderr)
        print("\n".join(parts[part - 1]))
    elif len(argv) == 4 and argv[0] == "ran" and argv[3] in DEVICES:
        tests = read(argv[1]).split()
        log = read(argv[2])
        gone, waiting = missing(tests, log), hung(tests, log)
        for t in waiting:
            print("::error::%s began and never ended" % t)
        for t in gone:
            if t not in waiting:
                print("::error::%s was dealt to this part and has no result" % t)
        out = [t for t in skipped(log) if t in tests]
        bad = said(out, argv[3])
        print("ui-parts: %d of %d tests have a result, %d of them skipped" % (len(tests) - len(gone), len(tests), len(out)))
        return 1 if gone or not tests or bad else 0
    elif len(argv) == 3 and argv[0] == "skips" and argv[2] in DEVICES:
        return 1 if said(skipped(read(argv[1])), argv[2]) else 0
    elif len(argv) >= 3 and argv[0] == "times":
        with open(argv[1], "w", encoding="utf-8") as f:
            json.dump(times_of([read(p) for p in argv[2:]]), f, indent=1)
            f.write("\n")
    else:
        sys.exit(__doc__)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
