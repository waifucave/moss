import contextlib
import importlib.util
import io
import pathlib
import re
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("ui_parts", pathlib.Path(__file__).with_name("ui-parts.py"))
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)


def async_stops(sources):
    """Find exception-based stopping in an async XCTest, including setup and helpers."""
    async_cases, stops, parents = set(), {}, {}
    for path, text in sources:
        # Ignore examples in comments and strings. Keep line numbers for the diagnostic.
        text = re.sub(r'//[^\n]*|/\*.*?\*/|""".*?"""|"(?:\\.|[^"\\\n])*"',
                      lambda m: " " + "\n" * m[0].count("\n"), text, flags=re.S)
        owner, plain_test = None, False
        for token in re.finditer(r'\b(?:class|extension)\s+(\w+)\s*(?::\s*(\w+))?\s*[{,]'
                                 r'|\bfunc\s+(\w+)\s*\([^)]*\)\s*(async\b)?'
                                 r'|\bcontinueAfterFailure\s*=\s*\(*\s*false\b', text):
            name, parent, function, asynchronous = token.groups()
            if name:
                owner, plain_test = name, False
                # XCTestCase extensions also contain unrelated, synchronous
                # picture helpers. Follow only the project's own base classes.
                if parent and parent != "XCTestCase":
                    parents[name] = parent
            elif function:
                plain_test = function.startswith("test") and not asynchronous
                if asynchronous and function.startswith(("test", "setUp", "tearDown")):
                    async_cases.add(owner)
            elif not plain_test:
                line = text.count("\n", 0, token.start()) + 1
                stops.setdefault(owner, []).append(f"{path}:{line}")
    issues = set()
    for case in async_cases | parents.keys():
        chain = set()
        while case and case not in chain:
            chain.add(case)
            case = parents.get(case)
        if chain & async_cases:
            for name in chain:
                issues.update(stops.get(name, []))
    return sorted(issues)


class AsyncTests(unittest.TestCase):
    def test_async_tests_throw_instead_of_stopping_with_an_exception(self):
        ios = pathlib.Path(__file__).resolve().parents[1]
        packages = list(ios.glob("Packages/*/Tests"))
        self.assertTrue(packages)
        roots = [ios / "UITests", ios / "EngineTests", ios / "Scripts", *packages]
        files = []
        for root in roots:
            found = list(root.rglob("*.swift"))
            self.assertTrue(found, root)
            files.extend(found)
        self.assertEqual(async_stops((p.relative_to(ios), p.read_text()) for p in files), [])

    def test_async_stop_examples(self):
        sources = [
            ("direct", "class A: XCTestCase { func testA()\nasync throws { self.continueAfterFailure = false } }"),
            ("setup", "class B: XCTestCase { override func setUp() { continueAfterFailure = false } }"),
            ("child", "class C: B { func testC() async {} }"),
            ("plain", "class D: XCTestCase { func testAsync() async {} func testD() { continueAfterFailure = false } }"),
            ("extension", "extension F { func testF() async throws {} }"),
            ("base", "class F: XCTestCase { override func setUp() { self.continueAfterFailure = false } }"),
            ("shared", "extension XCTestCase { func picture() { continueAfterFailure = false } }"),
            ("comment", 'class E: XCTestCase { func testE() async { /* continueAfterFailure = false */\n'
                        'print("continueAfterFailure = false") } }'),
        ]
        self.assertEqual(async_stops(sources), ["base:1", "direct:2", "setup:1"])


class UIParts(unittest.TestCase):
    TESTS = ["U/A/test%d" % i for i in range(23)] + ["U/B/testLong", "U/B/testNew"]
    TIMES = {**{"U/A/test%d" % i: 10.0 + i for i in range(23)}, "U/B/testLong": 190.0, "U/C/testGone": 900.0}

    def test_every_test_is_in_exactly_one_part_and_the_parts_are_even(self):
        for of in (1, 2, 3, 4):
            parts, load = ui.deal(self.TESTS, self.TIMES, of)
            self.assertEqual(sorted(t for p in parts for t in p), sorted(self.TESTS))
            self.assertLess(max(load) - min(load), 60)

    def test_the_audits_have_the_first_parts_to_themselves_by_their_share_of_the_time(self):
        audits = ["U/UAudits/test%d" % i for i in range(9)]
        # (The others are 751 s with what lies between them, nine audits 288 s: a bit more than a quarter.)
        for of, own in ((2, 1), (4, 1), (6, 2), (12, 3)):
            parts, _ = ui.deal(self.TESTS + audits, self.TIMES, of)
            self.assertEqual(len(parts), of)
            self.assertEqual(sorted(t for p in parts[:own] for t in p), sorted(audits))
            self.assertEqual(sorted(t for p in parts[own:] for t in p), sorted(self.TESTS))
            self.assertTrue(all(parts))
        self.assertEqual(ui.deal(self.TESTS + audits, self.TIMES, 1)[0], [sorted(self.TESTS + audits)])

    def test_mostly_audits_still_leave_the_others_a_part(self):
        audits = ["U/UAudits/test%d" % i for i in range(40)]
        parts, _ = ui.deal(audits + ["U/A/testOne"], self.TIMES, 3)
        self.assertEqual(parts[2], ["U/A/testOne"])
        self.assertEqual(sorted(parts[0] + parts[1]), sorted(audits))

    def test_the_order_the_tests_are_listed_in_changes_nothing(self):
        self.assertEqual(ui.deal(self.TESTS, self.TIMES, 4), ui.deal(list(reversed(self.TESTS)), self.TIMES, 4))

    def test_xcodebuilds_list_is_read_and_an_empty_or_failed_one_is_an_error(self):
        listed = {"errors": [], "values": [{"testPlan": "MOSS", "enabledTests": [{"identifier": "U/A/testOne()"}, {"identifier": "U/A/testTwo"}], "disabledTests": []}]}
        self.assertEqual(ui.enumerated(listed), ["U/A/testOne", "U/A/testTwo"])
        # The rows for the smallest iPhone run on that phone, in a job of their own.
        listed["values"][0]["enabledTests"].append({"identifier": "U/SmallestPhoneUITests/testThePlus()"})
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

    def ran(self, tests, log, device="iPhone"):
        """What `ran` answers and prints."""
        with tempfile.TemporaryDirectory() as d:
            part, text = pathlib.Path(d, "part"), pathlib.Path(d, "log")
            part.write_text("\n".join(tests)); text.write_text(log)
            said = io.StringIO()
            with contextlib.redirect_stdout(said):
                return ui.main(["ran", str(part), str(text), device]), said.getvalue()

    @staticmethod
    def line(name):
        return "Test Case '-[%s.%s %s]' skipped (0.010 seconds).\n" % tuple(name.split("/"))

    def test_a_row_for_one_device_may_be_skipped_on_the_other_and_not_on_its_own(self):
        for row, own, other in (("MOSSCodeUITests/CodePadPictures/testWork", "iPad", "iPhone"), ("MOSSUITests/RemoteScreenUITests/testWhatIsTypedInStaysInSight", "iPhone", "iPad")):
            code, said = self.ran([row], self.line(row), other)
            self.assertEqual(code, 0, said)
            self.assertIn("only on an " + own, said)
            code, said = self.ran([row], self.line(row), own)
            self.assertEqual(code, 1)
            self.assertIn("::error::%s was skipped on an %s" % (row, own), said)

    def test_a_picture_runs_log_is_asked_the_same(self):
        with tempfile.TemporaryDirectory() as d:
            log = pathlib.Path(d, "log")
            log.write_text(self.LOG + self.line("MOSSUITests/WidePictures/testPictures"))
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual([ui.main(["skips", str(log), device]) for device in ("iPhone", "iPad")], [0, 1])

    def test_only_a_named_test_may_be_skipped_and_its_reason_is_said(self):
        named, why = next(iter(ui.SKIPS.items()))
        line = self.line
        code, said = self.ran(["U/A/testOne", named], self.LOG + line(named))
        self.assertEqual(code, 0, said)
        self.assertIn(why, said)
        code, said = self.ran(["U/A/testOne", "U/A/testQuiet"], self.LOG + line("U/A/testQuiet"))
        self.assertEqual(code, 1)
        self.assertIn("::error::U/A/testQuiet was skipped", said)
        # One that failed and was skipped the second time has its result: the failure.
        self.assertEqual(ui.skipped(self.LOG + line("U/A/testRed")), [])

    def test_the_list_of_skips_and_the_tests_that_skip_are_the_same(self):
        ios = pathlib.Path(__file__).resolve().parents[1]
        found, only = {}, {}
        for path in (ios / "UITests").rglob("*.swift"):
            text = path.read_text()
            if path.stem == ui.ELSEWHERE:
                continue
            for part in re.split(r"(?=\bfunc )", text):
                skip = re.search(r'XCTSkip(If|Unless)\(code, "([^"]+)"\)', part)
                if skip:
                    app = "MOSSCodeUITests" if skip[1] == "If" else "MOSSUITests"
                    found["%s/%s/%s" % (app, path.stem, re.match(r"func (\w+)", part)[1])] = skip[2]
                device = re.search(r'XCTSkip(?:Unless\(UIDevice\.current\.userInterfaceIdiom == \.pad|If\(pad), "only on an (iPad|iPhone)"\)', part)
                if device:
                    self.assertEqual(device[1] == "iPad", "Unless" in device[0], path.name)
                    for app in ("MOSSUITests", "MOSSCodeUITests") if path.parent.name == "Shared" else (path.parent.name + "UITests",):
                        only["%s/%s" % (app, path.stem)] = device[1]
                self.assertEqual(part.count("XCTSkip"), 1 if skip or device else 0, "%s: skip by the app or the device alone, once, with its reason" % path.name)
                self.assertNotRegex(part, r"func test[^\n]*\n\s*guard [^\n]*(pad|code) else \{ return \}", path.name + ": skip with a reason instead")
        self.assertEqual(found, ui.SKIPS)
        self.assertEqual(only, ui.ONLY_ON)

    def test_the_times_are_a_tests_shortest_pass(self):
        self.assertEqual(ui.times_of([self.LOG]), {"U/A/testOne": 30, "U/A/testRed": 10})


if __name__ == "__main__":
    unittest.main()
