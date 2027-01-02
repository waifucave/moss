import contextlib
import importlib.util
import io
import json
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("app_crashes", pathlib.Path(__file__).with_name("app-crashes.py"))
crashes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(crashes)


def report(name="MOSS", bundle="com.waifucave.moss.ios", **more):
    return json.dumps({"app_name": name, "bundleID": bundle}) + "\n" + json.dumps({
        "procName": name, "procPath": "/Users/somebody/Library/MOSS.app/MOSS", "captureTime": "2026-12-30 22:23:25.1234 +0000",
        "bundleInfo": {"CFBundleIdentifier": bundle}, "crashReporterKey": "DEVICE-KEY",
        "exception": {"type": "EXC_BREAKPOINT", "signal": "SIGTRAP"}, "termination": {"namespace": "SIGNAL", "indicator": "Trace/BPT trap: 5"},
        "asi": {"libswiftCore.dylib": ["MOSS/Menu.swift:7: Fatal error: read /Users/somebody/x"]},
        "faultingThread": 1, "threads": [{"frames": [{"symbol": "elsewhere", "imageIndex": 0}]}, {"queue": "com.apple.main-thread", "frames": [
            {"symbol": "Menu.open()", "symbolLocation": 12, "imageIndex": 0, "sourceFile": "/Users/somebody/Menu.swift", "sourceLine": 7},
            {"imageOffset": 99, "imageIndex": 1}]}],
        "usedImages": [{"name": "MOSS.debug.dylib"}, {"name": "SwiftUI"}], **more})


class AppCrashes(unittest.TestCase):
    def said(self, files, log=""):
        with tempfile.TemporaryDirectory() as home:
            for name, text in files.items():
                pathlib.Path(home, name).write_text(text)
            pathlib.Path(home, "ui.log").write_text(log)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(crashes.main(pathlib.Path(home), [str(pathlib.Path(home, "ui.log"))], wait=0), 0)
            return out.getvalue()

    def test_a_crash_of_ours_says_what_the_last_words_and_the_crashed_thread(self):
        said = self.said({"a.ips": report()})
        for part in ("EXC_BREAKPOINT SIGTRAP", "Fatal error", "Menu.open() + 12 (Menu.swift:7)", "SwiftUI  + 99", "2026-12-30 22:23:25"):
            self.assertIn(part, said)
        for part in ("somebody", "DEVICE-KEY", "elsewhere"):
            self.assertNotIn(part, said)

    def test_another_programs_report_and_one_that_is_no_report_are_left_out(self):
        said = self.said({"a.ips": report("Notes", "com.apple.mobilenotes"), "b.ips": "half", "c.ips": "{}\n[]"})
        self.assertEqual(said, "APP CRASH: no report of our apps\n")

    def test_moss_code_an_extension_and_the_tests_own_program_are_ours(self):
        for name, bundle in (("MOSSCode", "com.waifucave.moss.code.ios"), ("Share", "com.waifucave.moss.ios.share"), ("MOSSUITests-Runner", "")):
            self.assertIn(f"APP CRASH {name}, 1x", self.said({"a.ips": report(name, bundle)}))

    def test_the_same_crash_is_printed_once_with_its_count(self):
        said = self.said({"a.ips": report(), "b.ips": report()})
        self.assertIn("APP CRASH MOSS, 2x", said)
        self.assertEqual(said.count("Fatal error"), 1)

    def test_a_test_without_a_result_or_with_its_app_gone_is_named(self):
        log = "\n".join(["Test Case '-[U.A testDone]' started.", "Test Case '-[U.A testDone]' passed (1.000 seconds).",
                         "Test Case '-[U.A testLost]' started (Iteration 2 of 2).", "Test Case '-[U.A testGone]' started.",
                         "<unknown>:0: error: -[U.A testGone] : Application 'x' does not have a process ID", "Test Case '-[U.A testGone]' failed (1.000 seconds)."])
        said = self.said({}, log)
        self.assertIn("-[U.A testLost]", said)
        self.assertIn("-[U.A testGone]", said)
        self.assertNotIn("testDone", said)
        self.assertIn("without one", said)


if __name__ == "__main__":
    unittest.main()
