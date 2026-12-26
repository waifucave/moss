#!/usr/bin/env python3
"""Boot the chosen simulator before testing. Watch one invocation of XCTest, never restart it."""
import os
import re
import select
import subprocess
import sys
import time

# In ten green runs (120 UI parts), bootstatus took up to 130 s, the first defaults
# call another 200 s. A successful test took 420 s. Don't use Xcode's per-test
# allowance here: it also changes how long the accessibility audit waits.
BOOT = 240
DEFAULTS = 300
FIRST_CASE = 300
BETWEEN_EVENTS = 480
CASE = re.compile(r"^Test Case '(.+?)' (started|passed|failed|skipped)\b")
CONNECTION = "The test runner hung before establishing connection"
SERVICE = 'unable to connect to "com.apple.instruments.deviceservice.lockdown"'
UI_ERRORS = ("does not have a process ID", "Failed to terminate", "Timed out while requesting screenshot",
             "Timed out while evaluating UI query")


def error(message):
    print("::error::" + message, file=sys.stderr, flush=True)
    return 1


def boot(sim, ui):
    # bootstatus can finish minutes before a command inside the device answers.
    defaults = ["write", "-g", "MossAttachedKeyboard", "none"] if ui else ["domains"]
    # Only for the comparison runs. Use simctl boot's own per-boot option and
    # the job names listed by the simulator in run 51959218627.
    omit = {
        "wallpaper": ["com.apple.PosterBoard"],
        "search": ["com.apple.fileindexerd", "com.apple.spotlightknowledged",
                   "com.apple.spotlightknowledged.updater", "com.apple.suggestd"],
    }.get(os.getenv("SIM_COMPARISON"), [])
    deadline = time.monotonic() + BOOT
    if omit:
        print("Simulator startup without:", *omit, flush=True)
        try:
            subprocess.run(["xcrun", "simctl", "boot", sim, *["--disabledJob=" + name for name in omit]],
                           check=True, timeout=BOOT)
        except subprocess.TimeoutExpired:
            return error("the simulator hung, no test ran (boot did not answer)")
    for phase, args, limit in [
        ("boot", ["bootstatus", sim] if omit else ["bootstatus", sim, "-b"], max(.1, deadline - time.monotonic())),
        ("defaults", ["spawn", sim, "defaults", *defaults], DEFAULTS),
    ]:
        start = time.monotonic()
        try:
            result = subprocess.run(["xcrun", "simctl", *args], stdout=subprocess.PIPE, timeout=limit)
        except subprocess.TimeoutExpired:
            return error(f"the simulator hung, no test ran ({phase} did not answer in {limit} s)")
        if phase == "boot" or result.returncode:
            print("\n".join(result.stdout.decode(errors="replace").splitlines()[-3:]))
        print(f"Simulator {phase} took {time.monotonic() - start:.1f} s", flush=True)
        if result.returncode:
            return error(f"simctl {phase} failed, no test ran (exit {result.returncode})")
    if omit:
        jobs = subprocess.check_output(["xcrun", "simctl", "spawn", sim, "launchctl", "list"], text=True, timeout=30)
        labels = {row.split()[-1] for row in jobs.splitlines() if row.strip()}
        for label in omit:
            print("Simulator job", label, "still listed" if label in labels else "absent", flush=True)
    return 0


class Progress:
    def __init__(self, now):
        self.last = now
        self.case = None
        self.connection_failed = False
        self.service_error = False
        self.ui_error = False
        self.failed = set()

    def observe(self, line, now):
        event = CASE.match(line)
        if event:
            if self.case is None:
                try:
                    print(f"Runner load at first case: {os.getloadavg()[0]:.2f}", file=sys.stderr, flush=True)
                except OSError:
                    print("Runner load at first case unavailable", file=sys.stderr, flush=True)
            self.case = f"{event[1]} {event[2]}"
            if event[2] == "failed":
                self.failed.add(event[1])
            elif event[2] == "passed":
                self.failed.discard(event[1])
            self.last = now
        if CONNECTION in line:
            self.connection_failed = True
        if SERVICE in line:
            self.service_error = True
        if self.case and not self.ui_error and "error: -[" in line and any(s in line for s in UI_ERRORS):
            self.ui_error = True
            print(f"::warning::XCTest could not control the app on the simulator. Last test event: {self.case}. "
                  "Check the runner load and test log.", file=sys.stderr, flush=True)

    def timeout(self, now):
        limit = BETWEEN_EVENTS if self.case else FIRST_CASE
        if now - self.last < limit:
            return None
        if self.case:
            return f"XCTest stalled for {limit} s. Last test event: {self.case}. The test run will not restart."
        if self.connection_failed or self.service_error:
            return f"the simulator hung, no test ran (XCTest did not connect in {limit} s)"
        return f"XCTest stalled before reporting a test in {limit} s. Check the simulator and test runner."

    def finish(self, status):
        if not self.case:
            if self.connection_failed:
                return error("the simulator hung, no test ran (XCTest could not connect)")
            if status == 0:
                return error("XCTest reported no test cases")
        if self.failed and status == 0:
            return error("XCTest reported a failed test case")
        return status


def watch(command):
    progress = Progress(time.monotonic())
    # Read even partial lines. Neither a silent child nor a stream of unrelated
    # simulator messages should hold the runner until the job loses its log.
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
        pending = b""
        try:
            while True:
                ready, _, _ = select.select([child.stdout], [], [], 1)
                if ready:
                    chunk = os.read(child.stdout.fileno(), 65536)
                    if not chunk:
                        progress.observe(pending.decode(errors="replace"), time.monotonic())
                        break
                    sys.stdout.buffer.write(chunk)
                    sys.stdout.buffer.flush()
                    lines = (pending + chunk).split(b"\n")
                    pending = lines.pop()
                    for line in lines:
                        progress.observe(line.decode(errors="replace"), time.monotonic())
                reason = progress.timeout(time.monotonic())
                if reason:
                    return error(reason)
            try:
                return progress.finish(child.wait(timeout=30))
            except subprocess.TimeoutExpired:
                return error("xcodebuild closed its log but did not exit")
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()


def main(args):
    sim = os.environ["SIM"]
    if args in (["boot"], ["boot", "ui"]):
        return boot(sim, "ui" in args)
    if args[:1] == ["test"]:
        return watch(["xcodebuild", "test-without-building", "-destination", f"id={sim}",
                      "-parallel-testing-enabled", "NO", *args[1:]])
    sys.exit("simulator.py boot [ui] | test <xcodebuild arguments>")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
