#!/usr/bin/env python3
"""Runs one part's UI tests, and starts the simulator afresh when an accessibility audit in it was left running.

  ui-run.py <xctestrun> <simulator> <list> <log> <bundles>     the list as ui-parts.py deals it; <bundles>/ui.xcresult, ui-2.xcresult, ...

Apple's contrast check sometimes never comes to an end (Xcode 27). After 15 s the test fails with "Audit failed to complete in time", but the check goes
on in the simulator's testmanagerd, a core for each, and every test after it is slow or fails too (read from that process, run 51667008294). So once such
a test has its result, xcodebuild is ended and the simulator started again; the test's second attempt comes first, alone, then the tests that have no
result yet. Every test has the attempts it always had: two, and a test that fails both is red. A test that was cut off as xcodebuild ended counts for
nothing and is run from its beginning.
"""
import os
import re
import signal
import subprocess
import sys
import threading

ATTEMPTS = 2
RESTARTS = 4
RESULT = re.compile(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' (passed|failed) \(")
LEFT = re.compile(r"error: -\[(\w+)\.(\w+) (\w+)\] : .*Audit failed to complete in time")
SHOWN = re.compile(r"AUDIT|VISUAL|IW |Test Case .*(started|passed|failed)|error:|XCTAssert|Executed|TEST (EXECUTE )?(SUCC|FAIL)")


def say(line):
    print(line, flush=True)


def one_run(xctestrun, sim, tests, attempts, log, bundle):
    """xcodebuild over the tests. Its exit code, or None when it was ended because of an audit left running; and every result in order."""
    retry = ["-retry-tests-on-failure", "-test-iterations", str(attempts)] if attempts > 1 else []
    child = subprocess.Popen([os.environ.get("XCODEBUILD", "xcodebuild"), "test-without-building", "-xctestrun", xctestrun, "-destination", "id=" + sim, *retry,
                              "-collect-test-diagnostics", "never", *["-only-testing:" + t for t in tests], "-resultBundlePath", bundle],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    results, left, ended = [], set(), False
    for line in child.stdout:
        log.write(line)
        log.flush()
        if SHOWN.search(line):
            say(line.rstrip("\n")[:400])
        if ended:
            continue
        if m := LEFT.search(line):
            left.add("/".join(m.groups()))
        if m := RESULT.search(line):
            name = "/".join(m.group(1, 2, 3))
            results.append((name, m.group(4)))
            if name in left:
                ended = True
                say("::warning::%s: the system's audit never came to an end and goes on in the simulator, which is started again" % name)
                child.send_signal(signal.SIGINT)
                end_by_force(child)
    code = child.wait()
    child.stdout.close()
    return (None if ended else code), results


def end_by_force(child, after=10):
    """Asked to end, xcodebuild may go on with the next attempt instead (run 51678523808): then it is ended all the same."""
    timer = threading.Timer(after, lambda: child.poll() is None and child.kill())
    timer.daemon = True
    timer.start()


def restart(sim):
    simctl = os.environ.get("SIMCTL", "xcrun simctl").split()
    for args, limit in ((["shutdown", sim], 120), (["bootstatus", sim, "-b"], 300)):
        try:
            subprocess.run([*simctl, *args], timeout=limit, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            say("::warning::simctl %s took longer than %d s" % (args[0], limit))


def run(xctestrun, sim, tests, log, bundles):
    """True when every test passed, in one of its two attempts."""
    todo, attempts = list(tests), {t: [] for t in tests}
    second, rounds, restarts, codes = [], 0, 0, []
    while second or todo:
        # A second attempt owed comes alone; else all that have no result yet, each with both attempts.
        now, tries = (second, 1) if second else (todo, ATTEMPTS)
        rounds += 1
        code, results = one_run(xctestrun, sim, now, tries, log, "%s/ui%s.xcresult" % (bundles, "" if rounds == 1 else "-%d" % rounds))
        for name, result in results:
            attempts.setdefault(name, []).append(result)
        done = {t for t in attempts if attempts[t]}
        owed = [t for t in now if attempts[t] and attempts[t][-1] == "failed" and len(attempts[t]) < ATTEMPTS] if code is None else []
        # What a run that ended by itself left without a result stays without one: the part is red, and the next step names it.
        if code is not None:
            codes.append(code)
            todo = [t for t in todo if t not in now]
        todo = [t for t in todo if t not in done]
        second = owed
        if code is None:
            restarts += 1
            if restarts > RESTARTS:
                say("::error::audits were left running %d times: this part stops here" % restarts)
                return False
            restart(sim)
    # A second attempt that passed makes good what its own run says of the first; every other exit code counts.
    return all(r and r[-1] == "passed" for r in attempts.values()) and not any(codes)


def main(argv):
    if len(argv) != 5:
        sys.exit(__doc__)
    xctestrun, sim, listed, log, bundles = argv
    with open(listed, encoding="utf-8") as f:
        tests = f.read().split()
    if not tests:
        sys.exit("ui-run: no test is listed")
    with open(log, "w", encoding="utf-8") as out:
        return 0 if run(xctestrun, sim, tests, out, bundles) else 65


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
