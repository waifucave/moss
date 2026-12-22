import plistlib
from pathlib import Path
import sys
import tempfile
import unittest

import release_icon as icons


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
        self.assertEqual(info["CFBundleVersion"], str(icons.build_number()))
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
