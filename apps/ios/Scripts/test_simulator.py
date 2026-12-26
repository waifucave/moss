import contextlib
import importlib.util
import io
import pathlib
import subprocess
import sys
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("simulator", pathlib.Path(__file__).with_name("simulator.py"))
sim = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sim)

START = "Test Case '-[MOSSUITests.PhoneTabRowUITests testHoldTabLensForPicture]' started."
END = "Test Case '-[MOSSUITests.PhoneTabRowUITests testHoldTabLensForPicture]' passed (420.192 seconds)."


class Simulator(unittest.TestCase):
    def setUp(self):
        self.err = io.StringIO()
        stderr = contextlib.redirect_stderr(self.err)
        stderr.__enter__()
        self.addCleanup(stderr.__exit__, None, None, None)

    @patch.object(subprocess, "run")
    def test_a_slow_device_listing_cannot_hold_up_the_tests(self, run):
        run.side_effect = subprocess.TimeoutExpired("list", 30)
        self.assertEqual(sim.main(["devices"]), 0)
        run.assert_called_once_with(["xcrun", "simctl", "list", "devices", "booted"], timeout=30, check=True)
        self.assertIn("Could not list booted simulators", self.err.getvalue())

    @patch.object(subprocess, "run")
    def test_ui_boot_waits_for_the_keyboard_setting_on_the_chosen_phone(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, stdout=b"Finished")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(sim.boot("phone", True), 0)
        self.assertEqual([call.args[0] for call in run.call_args_list], [
            ["xcrun", "simctl", "bootstatus", "phone", "-b"],
            ["xcrun", "simctl", "spawn", "phone", "defaults", "write", "-g", "MossAttachedKeyboard", "none"],
        ])

    @patch.object(subprocess, "run")
    def test_an_unanswered_boot_fails_before_testing(self, run):
        run.side_effect = subprocess.TimeoutExpired("bootstatus", sim.BOOT)
        self.assertNotEqual(sim.boot("phone", False), 0)
        run.assert_called_once()
        self.assertIn("the simulator hung, no test ran", self.err.getvalue())

    @patch.object(subprocess, "run")
    def test_a_boot_error_is_not_lost(self, run):
        run.return_value = subprocess.CompletedProcess([], 1, stdout=b"")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertNotEqual(sim.boot("phone", True), 0)
        run.assert_called_once()
        self.assertIn("boot failed", self.err.getvalue())

    def test_a_service_warning_can_clear_before_the_first_case(self):
        p = sim.Progress(0)
        p.observe(sim.SERVICE, 45)
        p.observe(START, 172)
        self.assertIsNone(p.timeout(593))
        p.observe(END, 594)
        self.assertEqual(p.finish(0), 0)

    def test_a_lost_connection_before_testing_is_named_and_fails(self):
        p = sim.Progress(0)
        p.observe(sim.SERVICE, 248)
        p.observe("diagnostic output", 299)
        self.assertIn("the simulator hung, no test ran", p.timeout(300))
        p.observe(sim.CONNECTION, 301)
        self.assertNotEqual(p.finish(65), 0)
        self.assertIn("the simulator hung, no test ran", self.err.getvalue())

    def test_an_ordinary_error_before_testing_is_preserved(self):
        p = sim.Progress(0)
        p.observe("xcodebuild: error: missing test bundle", 5)
        self.assertEqual(p.finish(65), 65)
        self.assertNotIn("simulator hung", self.err.getvalue())
        self.assertNotEqual(p.finish(0), 0)

    def test_a_stalled_test_is_named_even_if_diagnostics_continue(self):
        p = sim.Progress(0)
        p.observe(START, 10)
        p.observe("<unknown>:0: error: -[T.U testCase] : Failed to terminate the app", 130)
        p.observe(sim.CONNECTION, 485)
        self.assertIn("could not control the app", self.err.getvalue())
        self.assertIsNone(p.timeout(489))
        self.assertIn("testHoldTabLensForPicture", p.timeout(490))
        self.assertNotIn("no test ran", p.timeout(490))
        self.assertEqual(p.finish(65), 65)

    def test_a_failure_stays_red_if_a_different_test_passes(self):
        p = sim.Progress(0)
        p.observe(END.replace("passed", "failed"), 10)
        p.observe(END.replace("testHoldTabLensForPicture", "testAnother"), 20)
        self.assertNotEqual(p.finish(0), 0)

    def test_a_second_iteration_can_pass_the_same_case_but_never_overrides_xcode(self):
        p = sim.Progress(0)
        p.observe(START.replace("started.", "started (Iteration 1 of 2)."), 1)
        p.observe(END.replace("passed", "failed"), 10)
        p.observe(START.replace("started.", "started (Iteration 2 of 2)."), 20)
        self.assertIsNone(p.timeout(495))
        p.observe(END, 496)
        self.assertEqual(p.finish(0), 0)
        self.assertEqual(p.finish(65), 65)
        self.assertEqual(self.err.getvalue().count("Runner load at first case"), 1)

    def test_one_invocation_uses_one_destination(self):
        with patch.dict("os.environ", SIM="phone"), patch.object(sim, "watch", return_value=65) as watch:
            self.assertEqual(sim.main(["test", "-xctestrun", "Package.xctestrun"]), 65)
        watch.assert_called_once_with(["xcodebuild", "test-without-building", "-destination", "id=phone",
                                       "-parallel-testing-enabled", "NO", "-xctestrun", "Package.xctestrun"])

    def test_the_child_log_and_exit_code_reach_the_workflow(self):
        output = io.TextIOWrapper(io.BytesIO())
        with contextlib.redirect_stdout(output):
            status = sim.watch([sys.executable, "-I", "-c", f"print({START!r}); print({END!r}); exit(65)"])
        self.assertEqual(output.buffer.getvalue().decode().splitlines(), [START, END])
        self.assertEqual(status, 65)

    def test_a_silent_child_is_stopped_even_with_an_unfinished_line(self):
        with patch.object(sim, "FIRST_CASE", 0), contextlib.redirect_stdout(io.TextIOWrapper(io.BytesIO())):
            status = sim.watch([sys.executable, "-I", "-c", "import time; print('partial', end='', flush=True); time.sleep(30)"])
        self.assertNotEqual(status, 0)
        self.assertIn("before reporting a test", self.err.getvalue())


if __name__ == "__main__":
    unittest.main()
