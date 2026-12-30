"""Check both arm64 Release simulator products, including the entitlements linked by Xcode."""
import argparse
import plistlib
import re
import subprocess
from pathlib import Path


def require(condition, message):
    if not condition:
        raise SystemExit(f"error: {message}")


def entitlements(binary):
    # Simulator entitlement plists live in the executable. The ad-hoc code
    # signature alone does not describe the capabilities the simulator uses.
    headers = subprocess.check_output(["xcrun", "otool", "-l", str(binary)], text=True)
    for section in headers.split("Section\n")[1:]:
        fields = dict(re.findall(r"^\s*(sectname|segname|offset|size)\s+(\S+)", section.partition("Load command")[0], re.M))
        if fields.get("sectname") == "__entitlements" and fields.get("segname") == "__TEXT":
            with binary.open("rb") as stream:
                stream.seek(int(fields["offset"], 0))
                return plistlib.loads(stream.read(int(fields["size"], 0)).rstrip(b"\0"))
    raise SystemExit(f"error: no simulator entitlement section in {binary.name}")


def check(products, name, bundle_id, push):
    app = products / (name + ".app")
    info = plistlib.loads((app / "Info.plist").read_bytes())
    require(info["CFBundleIdentifier"] == bundle_id, f"{name}: wrong bundle")
    signed = entitlements(app / info["CFBundleExecutable"])
    groups = signed.get("keychain-access-groups", [])
    require(any(g.endswith(bundle_id) for g in groups), f"{name}: missing app group")
    require(any(g.endswith("com.waifucave.moss.pairing") for g in groups), f"{name}: missing pairing group")
    extensions = list(app.rglob("*.appex"))
    if not push:
        require("aps-environment" not in signed, f"{name}: unexpected APNs entitlement")
        require(len(groups) == 2, f"{name}: unexpected keychain group")
        require(not extensions, f"{name}: unexpected embedded extension")
        require("remote-notification" not in info.get("UIBackgroundModes", []), f"{name}: unexpected quiet pushes")
        require("MossPushGroup" not in info and "MossPushEnvironment" not in info, f"{name}: unexpected push configuration")
        print(f"{name}: ordinary build, original groups, no APNs or extension")
        return

    require(signed.get("aps-environment") == "development", f"{name}: missing development APNs entitlement")
    require(info.get("MossPushEnvironment") == "sandbox", f"{name}: expected sandbox registration")
    require(sorted(info.get("UIBackgroundModes", [])) == ["audio", "remote-notification"], f"{name}: expected quiet pushes beside audio")
    group = info.get("MossPushGroup", "")
    require(group.endswith(bundle_id + ".push") and group in groups, f"{name}: wrong push group")
    require(len(extensions) == 1 and extensions[0].parent == app / "PlugIns", f"{name}: expected one embedded extension")
    ext = extensions[0]
    meta = plistlib.loads((ext / "Info.plist").read_bytes())
    require(meta["CFBundleIdentifier"] == bundle_id + ".notify", f"{name}: wrong extension")
    require(meta["NSExtension"]["NSExtensionPointIdentifier"] == "com.apple.usernotifications.service", f"{name}: wrong extension point")
    shared = entitlements(ext / meta["CFBundleExecutable"])["keychain-access-groups"]
    require(shared == [group] and meta["MossPushGroup"] == group, f"{name}: extension must share only its push group")
    print(f"{name}: opted in, APNs and matching notification extension present")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["off", "on"])
    parser.add_argument("products", type=Path)
    args = parser.parse_args()
    check(args.products, "MOSS", "com.waifucave.moss.ios", args.mode == "on")
    check(args.products, "MOSS Code", "com.waifucave.moss.code.ios", args.mode == "on")
