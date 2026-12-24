import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("ui_parts", pathlib.Path(__file__).with_name("ui-parts.py"))
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)


class UIParts(unittest.TestCase):
    TESTS = ["U/A/test%d" % i for i in range(23)] + ["U/B/testLong", "U/B/testNew"]
    TIMES = {**{"U/A/test%d" % i: 10.0 + i for i in range(23)}, "U/B/testLong": 190.0, "U/C/testGone": 900.0}

    def test_every_test_is_in_exactly_one_part_and_the_parts_are_even(self):
        for of in (1, 2, 3, 4):
            parts, load = ui.deal(self.TESTS, self.TIMES, of)
            self.assertEqual(sorted(t for p in parts for t in p), sorted(self.TESTS))
            self.assertLess(max(load) - min(load), 60)

    def test_the_audits_have_the_first_part_to_themselves(self):
        audits = ["U/UAudits/test%d" % i for i in range(9)]
        parts, _ = ui.deal(self.TESTS + audits, self.TIMES, 4)
        self.assertEqual(parts[0], sorted(audits))
        self.assertEqual(sorted(t for p in parts[1:] for t in p), sorted(self.TESTS))
        self.assertEqual(ui.deal(self.TESTS + audits, self.TIMES, 1)[0], [sorted(self.TESTS + audits)])

    def test_the_order_the_tests_are_listed_in_changes_nothing(self):
        self.assertEqual(ui.deal(self.TESTS, self.TIMES, 4), ui.deal(list(reversed(self.TESTS)), self.TIMES, 4))

    def test_xcodebuilds_list_is_read_and_an_empty_or_failed_one_is_an_error(self):
        listed = {"errors": [], "values": [{"testPlan": "MOSS", "enabledTests": [{"identifier": "U/A/testOne()"}, {"identifier": "U/A/testTwo"}], "disabledTests": []}]}
        self.assertEqual(ui.enumerated(listed), ["U/A/testOne", "U/A/testTwo"])
        for bad in ({"errors": ["no bundle"], "values": []}, {"errors": [], "values": []}):
            with self.assertRaises(SystemExit):
                ui.enumerated(bad)

    LOG = """Test Case '-[U.A testOne]' failed (4.0 seconds).
Test Case '-[U.A testOne]' passed (31.4 seconds).
Test Case '-[U.A testOne]' passed (30.2 seconds).
Test Case '-[U.A testRed]' failed (9.6 seconds).
Test Case '-[U.A testCut]' started.
"""

    def test_a_test_with_no_result_is_named(self):
        self.assertEqual(ui.missing(["U/A/testOne", "U/A/testRed", "U/A/testCut", "U/A/testNever"], self.LOG), ["U/A/testCut", "U/A/testNever"])

    def test_a_test_that_began_and_never_ended_is_told_from_one_that_never_began(self):
        self.assertEqual(ui.hung(["U/A/testOne", "U/A/testHangs", "U/A/testNever"], self.LOG + "Test Case '-[U.A testOne]' started.\nTest Case '-[U.A testHangs]' started (Iteration 1 of 2).\n"), ["U/A/testHangs"])

    def test_the_times_are_a_tests_shortest_pass(self):
        self.assertEqual(ui.times_of([self.LOG]), {"U/A/testOne": 30, "U/A/testRed": 10})


if __name__ == "__main__":
    unittest.main()
