#!/usr/bin/env python3
"""What App Store Connect refuses a build without, looked at before it is sent.

Usage: python3 -I check_archive.py [--signed] <MOSS.xcarchive> <MOSSCode.xcarchive>

Each app of each archive: its id, version (the repository's), build number, icon, launch screen, device families and the four ways an iPad is held; the
sentence for every permission the binary can ask for; the answer on encryption; the privacy manifest, whose reasons must be those of what the binary uses, and
whose kinds of data must hold a report's once phone-release.json has an address for it; arm64 alone; and none of the sample engine in it. With --signed also the
entitlements a store build has. Exit 1 with every problem named, 0 with none.
"""
import json
from pathlib import Path
import plistlib
import subprocess
import sys

IOS = Path(__file__).resolve().parents[1]
RELEASE = IOS / "Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/phone-release.json"
APPS = {"MOSS": "com.waifucave.moss.ios", "MOSS Code": "com.waifucave.moss.code.ios"}
CATEGORY = "NSPrivacyAccessedAPICategory"
# Apple's list of APIs that need a reason, as they stand in a binary: a C function it imports, or a selector or class it names.
REASONED = {
    "UserDefaults": ({"_OBJC_CLASS_$_NSUserDefaults"}, set()),
    "FileTimestamp": ({"_stat", "_fstat", "_lstat", "_fstatat", "_getattrlist", "_fgetattrlist", "_getattrlistat", "_getattrlistbulk", "_NSFileModificationDate",
                       "_NSFileCreationDate", "_NSURLContentModificationDateKey", "_NSURLCreationDateKey"}, set()),
    "SystemBootTime": ({"_mach_absolute_time"}, {"systemUptime"}),
    "DiskSpace": ({"_statfs", "_fstatfs", "_statvfs", "_fstatvfs", "_NSURLVolumeAvailableCapacityKey", "_NSURLVolumeAvailableCapacityForImportantUsageKey",
                   "_NSURLVolumeAvailableCapacityForOpportunisticUsageKey", "_NSURLVolumeTotalCapacityKey", "_NSFileSystemFreeSize", "_NSFileSystemSize"}, set()),
    "ActiveKeyboards": (set(), {"activeInputModes"}),
}
# A class that asks for a permission, and the sentence the person is shown.
ASKS = {
    "AVCaptureDevice": "NSCameraUsageDescription", "SFSpeechRecognizer": "NSSpeechRecognitionUsageDescription", "AVAudioEngine": "NSMicrophoneUsageDescription",
    "PHAssetChangeRequest": "NSPhotoLibraryAddUsageDescription", "CLLocationManager": "NSLocationWhenInUseUsageDescription", "CNContactStore": "NSContactsUsageDescription",
    "EKEventStore": "NSCalendarsFullAccessUsageDescription", "CBCentralManager": "NSBluetoothAlwaysUsageDescription", "LAContext": "NSFaceIDUsageDescription",
    "CMMotionManager": "NSMotionUsageDescription", "ATTrackingManager": "NSUserTrackingUsageDescription",
}
SAMPLE = ["FakeEngineClient", "SampleData", "moss-pair:sample", "Quarterly report.pdf"]
WAYS = {"UIInterfaceOrientationPortrait", "UIInterfaceOrientationPortraitUpsideDown", "UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"}


def uses(imported, selectors):
    """The categories of Apple's list a binary uses: `imported`, the symbols it takes from the system; `selectors`, the names in its method table."""
    return {name for name, (symbols, names) in REASONED.items() if symbols & imported or names & selectors}


def privacy_problems(manifest, used, report_address, notifies=False):
    problems = []
    if manifest is None:
        return ["no PrivacyInfo.xcprivacy"]
    if manifest.get("NSPrivacyTracking") is not False or manifest.get("NSPrivacyTrackingDomains"):
        problems.append("the privacy manifest says it tracks")
    said = {t["NSPrivacyAccessedAPIType"].removeprefix(CATEGORY) for t in manifest.get("NSPrivacyAccessedAPITypes", []) if t.get("NSPrivacyAccessedAPITypeReasons")}
    problems += [f"the binary uses {name} and the privacy manifest gives no reason" for name in sorted(used - said)]
    kinds = {t.get("NSPrivacyCollectedDataType") for t in manifest.get("NSPrivacyCollectedDataTypes", [])}
    if report_address and "NSPrivacyCollectedDataTypeOtherUserContent" not in kinds:
        problems.append("phone-release.json has an address for reports: the privacy manifest needs NSPrivacyCollectedDataTypeOtherUserContent (and the shop's privacy label its row)")
    if notifies and "NSPrivacyCollectedDataTypeDeviceID" not in kinds:
        problems.append("it can get notifications, and the push service then holds the phone's push address: the privacy manifest needs NSPrivacyCollectedDataTypeDeviceID "
                        "(and the shop's privacy label its row)")
    return problems


def info_problems(info, bundle_id, version, classes):
    problems = []
    def want(ok, words):
        if not ok:
            problems.append(words)
    want(info.get("CFBundleIdentifier") == bundle_id, f"its id is {info.get('CFBundleIdentifier')}, not {bundle_id}")
    want(info.get("CFBundleShortVersionString") == version, f"its version is {info.get('CFBundleShortVersionString')}, not {version}")
    want(str(info.get("CFBundleVersion", "")).isdigit() and int(info["CFBundleVersion"]) > 1, f"its build number is {info.get('CFBundleVersion')}")
    want("UILaunchScreen" in info, "no launch screen")
    want(sorted(info.get("UIDeviceFamily", [])) == [1, 2], f"its device families are {info.get('UIDeviceFamily')}")
    want(set(info.get("UISupportedInterfaceOrientations~ipad", [])) == WAYS, "an iPad app needs all four orientations")
    icons = info.get("CFBundleIcons", {}).get("CFBundlePrimaryIcon", {})
    want(bool(icons.get("CFBundleIconName")), "no app icon")
    want(info.get("ITSAppUsesNonExemptEncryption") is True, "no answer on encryption (ITSAppUsesNonExemptEncryption)")
    want(info.get("DTPlatformName") == "iphoneos", f"it is built for {info.get('DTPlatformName')}")
    for asks, key in ASKS.items():
        if asks in classes:
            want(bool(info.get(key)), f"it can use {asks} and has no {key}")
    return problems


def run(*command):
    return subprocess.run(command, capture_output=True, text=True, check=True).stdout


def look(archive, version, report_address, signed):
    found = list((archive / "Products/Applications").glob("*.app"))
    if len(found) != 1:
        return [f"{archive.name}: {len(found)} apps in it"]
    app = found[0]
    info = plistlib.loads((app / "Info.plist").read_bytes())
    binary = app / info["CFBundleExecutable"]
    imported = set(run("xcrun", "nm", "-u", "-j", str(binary)).split())
    classes = {s.removeprefix("_OBJC_CLASS_$_") for s in imported if s.startswith("_OBJC_CLASS_$_")}
    raw = binary.read_bytes()
    selectors = {n for _, names in REASONED.values() for n in names if n.encode() + b"\0" in raw}
    manifest = app / "PrivacyInfo.xcprivacy"
    used = uses(imported, selectors)
    problems = info_problems(info, APPS.get(app.stem, "?"), version, classes)
    problems += privacy_problems(plistlib.loads(manifest.read_bytes()) if manifest.exists() else None, used, report_address, "remote-notification" in info.get("UIBackgroundModes", []))
    arches = run("xcrun", "lipo", "-archs", str(binary)).split()
    if arches != ["arm64"]:
        problems.append(f"built for {' '.join(arches)}")
    problems += [f"it holds the sample engine's \"{w}\"" for w in SAMPLE if w.encode() in raw]
    if not (archive / "dSYMs").is_dir() or not any((archive / "dSYMs").iterdir()):
        problems.append("no symbols for its crash reports (dSYMs)")
    if signed:
        rights = plistlib.loads(subprocess.run(["codesign", "-d", "--entitlements", "-", "--xml", str(app)], capture_output=True, check=True).stdout)
        groups = rights.get("keychain-access-groups", [])
        if not any(g.endswith(".com.waifucave.moss.pairing") for g in groups):
            problems.append("the two apps can't share a pairing: no keychain group com.waifucave.moss.pairing")
        if "applinks:moss.waifucave.com" not in rights.get("com.apple.developer.associated-domains", []):
            problems.append("a pairing link won't open it: no applinks:moss.waifucave.com")
    size = sum(f.stat().st_size for f in app.rglob("*") if f.is_file())
    print(f"{app.stem} {info.get('CFBundleShortVersionString')} ({info.get('CFBundleVersion')}), iOS {info.get('MinimumOSVersion')} and later, {size / 1e6:.0f} MB; "
          f"uses {', '.join(sorted(used))}; can ask for {', '.join(sorted(k for c, k in ASKS.items() if c in classes)) or 'nothing'}")
    return [f"{app.stem}: {p}" for p in problems]


def main(argv):
    signed = "--signed" in argv
    archives = [Path(a) for a in argv if a != "--signed"]
    if len(archives) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    version = (IOS.parents[1] / "VERSION").read_text().strip()
    address = json.loads(RELEASE.read_text())["reportAddress"]
    problems = [p for a in archives for p in look(a, version, address, signed)]
    for p in problems:
        print(f"error: {p}")
    if not problems:
        print("Both apps have what App Store Connect asks for before it takes a build.")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
