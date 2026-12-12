"""Rows for release_doors.py. Run: python3 -I -m unittest discover -v -s . -p "test_release_doors.py" (from this folder; -I keeps the folder off the path, discover adds it)."""
import os
import tempfile
import unittest

import release_doors


def todays_line_match(data, arg):
    """The check as it was: `strings -a | grep -qx` (whole printable runs of 4 or more characters)."""
    runs, cur = [], bytearray()
    for b in data + b"\x00":
        if release_doors.printable(b) or b == 0x09:
            cur.append(b)
        else:
            if len(cur) >= 4:
                runs.append(bytes(cur))
            cur = bytearray()
    return arg.encode() in runs


class ReleaseDoorRows(unittest.TestCase):
    def found(self, data):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "App")
            with open(p, "wb") as f:
                f.write(data)
            return release_doors.scan([p, os.path.join(d, "missing.dylib")], ["-screen"]) == ["-screen"]

    def test_c_string_is_found(self):
        self.assertTrue(self.found(b"\x00-screen\x00"))

    def test_whole_inline_string_is_found(self):
        self.assertTrue(self.found(b"\x48\xb8-screen\x00"))

    def test_tail_of_a_15_byte_inline_string_is_not_found(self):
        self.assertFalse(self.found(b"\x48\xba-screen\xef"))

    def test_a_longer_word_is_not_found(self):
        self.assertFalse(self.found(b"\x00-screenshot\x00"))

    def test_a_prefixed_word_is_not_found(self):
        self.assertFalse(self.found(b"\x00share-screen\x00"))

    def test_main_prints_and_exits_1(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "MOSS")
            with open(p, "wb") as f:
                f.write(b"\x00-screen\x00")
            self.assertEqual(release_doors.main([p, "--", "-screen", "-draft"]), 1)
            self.assertEqual(release_doors.main([p, "--", "-draft"]), 0)

    def test_contrast_todays_line_match_finds_the_tail(self):
        # The old check calls row 3's bytes a launch argument: the reason for the script.
        tail = b"\x48\xba-screen\xef"
        self.assertTrue(todays_line_match(tail, "-screen"))
        self.assertFalse(release_doors.is_whole(tail, b"-screen"))


if __name__ == "__main__":
    unittest.main()
