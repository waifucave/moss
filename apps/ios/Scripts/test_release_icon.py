import plistlib
from pathlib import Path
import sys
import tempfile
import unittest

import release_icon as icons
import stamp


class StampTests(unittest.TestCase):
    def test_the_build_number_only_grows(self):
        early = stamp.lines(1_798_000_000, "0.124.0", "abc12345")
        self.assertEqual(early, ["MARKETING_VERSION = 0.124.0", "CURRENT_PROJECT_VERSION = 512906", "MOSS_BUILT_AT = 1798000000", "MOSS_COMMIT = abc12345"])
        self.assertEqual(stamp.lines(1_798_000_060, "0.124.0", "")[1], "CURRENT_PROJECT_VERSION = 512907")

    def test_it_carries_the_repos_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "Stamp.xcconfig"
            stamp.write(target)
            self.assertIn("MARKETING_VERSION = " + (stamp.IOS.parents[1] / "VERSION").read_text().strip(), target.read_text().splitlines())


class ReleaseIconTests(unittest.TestCase):
    def test_builds_rotate_and_wrap(self):
        self.assertEqual([icons.face_for_build(n) for n in range(1, 14)],
                         [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6, 1])
        with self.assertRaises(ValueError):
            icons.face_for_build(0)

    def test_each_primary_uses_the_matching_three_appearances(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / icons.PRIMARY
            for number in range(1, 8):
                icons.stage(number, target)
                face = (number - 1) % 6 + 1
                source = icons.ASSETS / ("AppIcon.appiconset" if face == 1 else f"AppIcon{face}.appiconset")
                for name in ("Contents.json", "icon-light.png", "icon-dark.png", "icon-tinted.png"):
                    self.assertEqual((target / name).read_bytes(), (source / name).read_bytes())

    def test_built_catalog(self):
        if not bundle:
            self.skipTest("Pass a built MOSS.app to check its compiled catalog")
        with (bundle / "Info.plist").open("rb") as stream:
            info = plistlib.load(stream)
        stamped = dict(line.split(" = ") for line in stamp.STAMP.read_text().splitlines() if " = " in line)
        self.assertEqual((info["CFBundleShortVersionString"], info["CFBundleVersion"], info["MossCommit"], info["MossBuiltAt"]),
                         (stamped["MARKETING_VERSION"], stamped["CURRENT_PROJECT_VERSION"], stamped["MOSS_COMMIT"], stamped["MOSS_BUILT_AT"]))
        catalog = info["CFBundleIcons"]
        self.assertEqual(catalog["CFBundlePrimaryIcon"]["CFBundleIconName"], "MossRelease")
        pinned = catalog["CFBundleAlternateIcons"]
        self.assertEqual(set(pinned), {"AppIcon", "AppIcon2", "AppIcon3", "AppIcon4", "AppIcon5", "AppIcon6"})
        for key, entry in pinned.items():
            self.assertEqual(entry["CFBundleIconName"], key)
        with tempfile.TemporaryDirectory() as tmp:
            icons.stage(icons.build_number(), Path(tmp))
            for expected in Path(tmp).iterdir():
                self.assertEqual((icons.ASSETS / icons.PRIMARY / expected.name).read_bytes(), expected.read_bytes())


bundle = None
if __name__ == "__main__":
    if len(sys.argv) == 2:
        bundle = Path(sys.argv.pop())
    unittest.main(verbosity=2)
