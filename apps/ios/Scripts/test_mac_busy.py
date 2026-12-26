import importlib.util
import pathlib
import time
import unittest

spec = importlib.util.spec_from_file_location("mac_busy", pathlib.Path(__file__).with_name("mac-busy.py"))
busy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(busy)


def at(clock):
    return time.mktime(time.strptime("2026-12-26 " + clock, "%Y-%m-%d %H:%M:%S"))


class MacBusy(unittest.TestCase):
    def test_processor_time_is_read_in_every_shape(self):
        self.assertEqual([busy.seconds(t) for t in ("0:01.50", "12:03.00", "1:02:03.00", "2-00:00:01.00")], [1.5, 723, 3723, 172801])

    def test_a_program_counts_with_what_it_took_since_the_look_before(self):
        before = busy.programs("  10   0:05.00 /usr/libexec/mds stores\n  11   0:01.00 /A/MOSS\n")
        now = busy.programs("  10   0:09.00 /usr/libexec/mds stores\n  11   0:01.00 /A/MOSS\n  12   0:02.00 /A/MOSS\n")
        self.assertEqual(busy.took(before, now), {"mds stores": 4.0, "MOSS": 2.0})

    def test_the_wallpaper_programs_are_known_and_the_home_screens_own_are_not_among_them(self):
        root = "/x/iOS 27.2.simruntime/Contents/Resources/RuntimeRoot"
        self.assertEqual(busy.wallpapers("\n".join([
            "  71 %s/Applications/EmojiPoster.app/Extensions/EmojiPosterExtension.appex/EmojiPosterExtension" % root,
            "  72 %s/System/Library/ExtensionKit/Extensions/PhotosPosterProvider.appex/PhotosPosterProvider" % root,
            "  73 %s/System/Library/CoreServices/PosterBoard.app/PosterBoard" % root,
            "  74 %s/System/Library/CoreServices/SpringBoard.app/SpringBoard" % root,
            "  75 %s/Applications/MobileCal.app/PlugIns/CalendarWidgetExtension.appex/CalendarWidgetExtension" % root,
        ])), {71: "EmojiPosterExtension", 72: "PhotosPosterProvider"})

    def test_the_tests_that_failed_or_have_no_result_are_found_with_their_times(self):
        log = "\n".join([
            "Test Case '-[U.A testGood]' started.", "    t =     0.00s Start Test at 2026-12-26 10:00:00.100", "Test Case '-[U.A testGood]' passed (5.000 seconds).",
            "Test Case '-[U.A testBad]' started (Iteration 1 of 2).", "    t =     0.00s Start Test at 2026-12-26 10:00:06.000", "Test Case '-[U.A testBad]' failed (30.000 seconds).",
            "Test Case '-[U.B testGone]' started.", "    t =     0.00s Start Test at 2026-12-26 10:01:00.000",
            "Test Case '-[U.B testLast]' started.", "    t =     0.00s Start Test at 2026-12-26 10:03:00.000",
        ])
        self.assertEqual(busy.tests(log), [["A testBad", "failed", at("10:00:06"), at("10:00:36")], ["B testGone", "no result", at("10:01:00"), at("10:03:00")], ["B testLast", "no result", at("10:03:00"), None]])

    def test_the_report_names_what_took_the_mac_during_a_failed_test(self):
        def look(clock, name):
            return {"at": at(clock), "for": 5.0, "all": 10.0, "top": [[name, 10.0]], "swap": 100.0, "swapins": 1, "swapouts": 2}
        log = "Test Case '-[U.A testBad]' started.\n    t =     0.00s Start Test at 2026-12-26 10:00:06.000\nTest Case '-[U.A testBad]' failed (10.000 seconds).\n"
        lines = busy.report([look("10:00:05", "MOSS"), look("10:00:10", "indexer"), look("10:00:15", "indexer"), look("10:02:00", "MOSS")], log)
        said = "\n".join(lines[lines.index("MAC BUSY at A testBad, failed:"):])
        self.assertIn("indexer 200 %", said)
        self.assertNotIn("MOSS", said)


if __name__ == "__main__":
    unittest.main()
