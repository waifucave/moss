import importlib.util
import json
import os
import pathlib
import stat
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("ui_run", pathlib.Path(__file__).with_name("ui-run.py"))
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)

# Stands in for xcodebuild: each test's results in order, from a file; "left" is an audit that was left running, after which it waits to be ended.
FAKE = r"""#!/usr/bin/env python3
import json, os, sys, time
here = os.path.dirname(os.path.abspath(__file__))
plan = json.load(open(here + "/plan.json"))
tests = [a[len("-only-testing:"):] for a in sys.argv if a.startswith("-only-testing:")]
tries = int(sys.argv[sys.argv.index("-test-iterations") + 1]) if "-test-iterations" in sys.argv else 1
with open(here + "/runs.txt", "a") as f: f.write("%d %s\n" % (tries, " ".join(tests)))
red = False
for t in tests:
    b, c, m = t.split("/")
    name = "-[%s.%s %s]" % (b, c, m)
    for _ in range(tries):
        print("Test Case '%s' started." % name, flush=True)
        what = plan[t].pop(0)
        json.dump(plan, open(here + "/plan.json", "w"))
        if what == "nothing": sys.exit(65)
        if what == "left": print("<unknown>:0: error: %s : failed: caught error: Code=-56 \"Audit failed to complete in time\"" % name, flush=True)
        print("Test Case '%s' %s (1.0 seconds)." % (name, "passed" if what == "passed" else "failed"), flush=True)
        if what == "left": time.sleep(30)
        if what == "passed": break
    else: red = True
sys.exit(65 if red else 0)
"""


class UIRun(unittest.TestCase):
    def go(self, plan):
        with tempfile.TemporaryDirectory() as d:
            here = pathlib.Path(d)
            for name, text in (("xcodebuild", FAKE), ("simctl", "#!/bin/sh\necho \"$1\" >> " + d + "/simctl.txt\n")):
                (here / name).write_text(text)
                (here / name).chmod(0o700)
            (here / "plan.json").write_text(json.dumps(plan))
            os.environ.update(XCODEBUILD=str(here / "xcodebuild"), SIMCTL=str(here / "simctl"))
            with open(here / "log", "w", encoding="utf-8") as log:
                green = ui.run("x", "sim", sorted(plan), log, d)
            asked = (here / "simctl.txt").read_text().split() if (here / "simctl.txt").exists() else []
            return green, (here / "runs.txt").read_text().splitlines(), asked

    def test_without_such_an_audit_it_is_one_run(self):
        self.assertEqual(self.go({"U/A/a": ["passed"], "U/A/b": ["failed", "passed"]}), (True, ["2 U/A/a U/A/b"], []))
        self.assertEqual(self.go({"U/A/a": ["passed"], "U/A/b": ["failed", "failed"]}), (False, ["2 U/A/a U/A/b"], []))

    def test_an_audit_left_running_starts_the_simulator_again_and_its_second_attempt_comes_first(self):
        green, runs, asked = self.go({"U/A/a": ["passed"], "U/A/b": ["left", "passed"], "U/A/c": ["passed"], "U/A/d": ["failed", "passed"]})
        self.assertEqual((green, runs, asked), (True, ["2 U/A/a U/A/b U/A/c U/A/d", "1 U/A/b", "2 U/A/c U/A/d"], ["shutdown", "bootstatus"]))

    def test_a_second_attempt_that_fails_is_red_and_the_others_still_run(self):
        for second in ("failed", "left"):
            green, runs, _ = self.go({"U/A/a": ["left", second], "U/A/b": ["passed"]})
            self.assertEqual((green, runs), (False, ["2 U/A/a U/A/b", "1 U/A/a", "2 U/A/b"]))

    def test_an_audit_left_running_in_the_second_attempt_is_red(self):
        green, runs, _ = self.go({"U/A/a": ["failed", "left"], "U/A/b": ["passed"]})
        self.assertEqual((green, runs), (False, ["2 U/A/a U/A/b", "2 U/A/b"]))

    def test_a_failure_after_the_restart_is_red(self):
        self.assertFalse(self.go({"U/A/a": ["left", "passed"], "U/A/b": ["failed", "failed"]})[0])

    def test_a_test_without_a_result_is_red(self):
        self.assertFalse(self.go({"U/A/a": ["passed"], "U/A/b": ["nothing"]})[0])

    def test_it_stops_when_it_goes_on_and_on(self):
        plan = {"U/A/t%d" % i: ["left", "passed"] for i in range(8)}
        green, _, asked = self.go(plan)
        self.assertFalse(green)
        self.assertEqual(asked.count("shutdown"), ui.RESTARTS)


if __name__ == "__main__":
    unittest.main()
