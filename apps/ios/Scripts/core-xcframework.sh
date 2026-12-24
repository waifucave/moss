#!/bin/bash
# Puts the phone core's three slices (ios-engine.yml's `core` jobs, each a folder under $1) together as the Swift packages read it:
# native/phone-core/apple/MossPhoneCoreFFI.xcframework and its Swift bindings.
set -euo pipefail
S="$(cd "$1" && pwd)"
cd "$(dirname "$0")/../../../native/phone-core"
mkdir -p "$S/headers" apple/Sources/MossPhoneCore
cp "$S/core-mac/MossPhoneCoreFFI.h" "$S/headers/"
cp "$S/core-mac/MossPhoneCoreFFI.modulemap" "$S/headers/module.modulemap"
cp "$S/core-mac/MossPhoneCore.swift" apple/Sources/MossPhoneCore/
rm -rf apple/MossPhoneCoreFFI.xcframework
xcodebuild -create-xcframework \
  -library "$S/core-ios/libmoss_phone_core.a" -headers "$S/headers" \
  -library "$S/core-ios-sim/libmoss_phone_core.a" -headers "$S/headers" \
  -library "$S/core-mac/libmoss_phone_core.a" -headers "$S/headers" \
  -output apple/MossPhoneCoreFFI.xcframework
