"""Rows for check_archive.py. Run: python3 -I -m unittest discover -v -s apps/ios/Scripts -p "test_check_archive.py"."""
from pathlib import Path
import plistlib
import unittest

import check_archive as c

MANIFEST = plistlib.loads((c.IOS / "Apps/PrivacyInfo.xcprivacy").read_bytes())
ALL = set(c.REASONED)
GOOD = {
    "CFBundleIdentifier": "com.waifucave.moss.ios", "CFBundleShortVersionString": "0.124.0", "CFBundleVersion": "522000", "UILaunchScreen": {}, "UIDeviceFamily": [1, 2],
    "UISupportedInterfaceOrientations~ipad": sorted(c.WAYS), "CFBundleIcons": {"CFBundlePrimaryIcon": {"CFBundleIconName": "MossRelease"}},
    "ITSAppUsesNonExemptEncryption": True, "DTPlatformName": "iphoneos", "NSCameraUsageDescription": "To read the code.",
}


class Archive(unittest.TestCase):
    def info(self, **change):
        return c.info_problems({k: v for k, v in {**GOOD, **change}.items() if v is not None}, "com.waifucave.moss.ios", "0.124.0", {"AVCaptureDevice"})

    def test_a_whole_app_has_no_problem(self):
        self.assertEqual(self.info(), [])

    def test_what_is_missing_is_named(self):
        for key, words in {"UILaunchScreen": "launch screen", "ITSAppUsesNonExemptEncryption": "encryption", "UISupportedInterfaceOrientations~ipad": "four orientations",
                           "CFBundleIcons": "app icon", "NSCameraUsageDescription": "NSCameraUsageDescription"}.items():
            found = self.info(**{key: None})
            self.assertEqual(len(found), 1, key)
            self.assertIn(words, found[0])

    def test_the_version_is_the_repositorys(self):
        self.assertIn("not 0.124.0", self.info(CFBundleShortVersionString="0")[0])

    def test_both_apps_say_it_in_their_info(self):
        for app in ("MOSS", "MOSSCode"):
            info = plistlib.loads((c.IOS / f"Apps/{app}/Info.plist").read_bytes())
            self.assertIs(info["ITSAppUsesNonExemptEncryption"], True)
            self.assertEqual(set(info["UISupportedInterfaceOrientations~ipad"]), c.WAYS)

    def test_the_manifest_gives_a_reason_for_all_that_is_used(self):
        self.assertEqual(c.privacy_problems(MANIFEST, ALL, ""), [])
        self.assertEqual(len(c.privacy_problems({**MANIFEST, "NSPrivacyAccessedAPITypes": []}, {"DiskSpace"}, "")), 1)
        self.assertEqual(c.privacy_problems(None, ALL, ""), ["no PrivacyInfo.xcprivacy"])

    def test_reports_need_their_kind_of_data(self):
        self.assertIn("OtherUserContent", c.privacy_problems(MANIFEST, ALL, "https://reports.example/")[0])

    def test_notifications_need_the_push_address(self):
        self.assertIn("DeviceID", c.privacy_problems(MANIFEST, ALL, "", notifies=True)[0])
        self.assertEqual(c.privacy_problems({**MANIFEST, "NSPrivacyCollectedDataTypes": [{"NSPrivacyCollectedDataType": "NSPrivacyCollectedDataTypeDeviceID"}]}, ALL, "", True), [])

    def test_uses_are_read_from_symbols_and_selectors(self):
        self.assertEqual(c.uses({"_fstat", "_malloc"}, {"systemUptime"}), {"FileTimestamp", "SystemBootTime"})


if __name__ == "__main__":
    unittest.main()
