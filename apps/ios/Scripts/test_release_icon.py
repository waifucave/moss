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
    def test_each_version_wears_another_face_than_the_one_before(self):
        before, worn = {}, []
        # The same remainder three times, then others, and one without a commit.
        for commit in ("0000000a", "00000010", "00000016", "abc12345", "5a25dc7e", ""):
            face = icons.face_for(commit, before)
            self.assertIn(face, range(1, 7))
            self.assertNotEqual(face, worn[-1] if worn else None)
            before = {"MOSS_COMMIT": commit, "MOSS_FACE": str(face)}
            self.assertEqual(icons.face_for(commit, before), face)
            worn.append(face)
        self.assertEqual(worn[:3], [5, 6, 5])

    def test_the_stamp_remembers_the_face(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "Stamp.xcconfig"
            self.assertEqual(stamp.read(target), {})
            stamp.write(target, face=4)
            self.assertEqual((stamp.read(target)["MOSS_FACE"], stamp.read(target)["MOSS_COMMIT"]), ("4", stamp.commit()))

    def test_each_primary_uses_the_matching_three_appearances(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / icons.PRIMARY
            for face in range(1, 7):
                icons.stage(face, target)
                source = icons.ASSETS / ("AppIcon.appiconset" if face == 1 else f"AppIcon{face}.appiconset")
                for name in ("Contents.json", "icon-light.png", "icon-dark.png", "icon-tinted.png"):
                    self.assertEqual((target / name).read_bytes(), (source / name).read_bytes())

    def test_built_catalog(self):
        if not bundle:
            self.skipTest("Pass a built MOSS.app to check its compiled catalog")
        with (bundle / "Info.plist").open("rb") as stream:
            info = plistlib.load(stream)
        stamped = stamp.read()
        self.assertEqual((info["CFBundleShortVersionString"], info["CFBundleVersion"], info["MossCommit"], info["MossBuiltAt"]),
                         (stamped["MARKETING_VERSION"], stamped["CURRENT_PROJECT_VERSION"], stamped["MOSS_COMMIT"], stamped["MOSS_BUILT_AT"]))
        catalog = info["CFBundleIcons"]
        self.assertEqual(catalog["CFBundlePrimaryIcon"]["CFBundleIconName"], "MossRelease")
        pinned = catalog["CFBundleAlternateIcons"]
        self.assertEqual(set(pinned), {"AppIcon", "AppIcon2", "AppIcon3", "AppIcon4", "AppIcon5", "AppIcon6"})
        for key, entry in pinned.items():
            self.assertEqual(entry["CFBundleIconName"], key)
        with tempfile.TemporaryDirectory() as tmp:
            icons.stage(int(stamped["MOSS_FACE"]), Path(tmp))
            for expected in Path(tmp).iterdir():
                self.assertEqual((icons.ASSETS / icons.PRIMARY / expected.name).read_bytes(), expected.read_bytes())


bundle = None
if __name__ == "__main__":
    if len(sys.argv) == 2:
        bundle = Path(sys.argv.pop())
    unittest.main(verbosity=2)
