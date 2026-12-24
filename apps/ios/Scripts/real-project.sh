#!/bin/bash
# Generates the project of the apps on the real core from the spec $1 (project-real.yml, project-real-push.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
GEN="$RUNNER_TEMP/xcodegen/xcodegen/bin/xcodegen"
if [ ! -x "$GEN" ]; then
  # xcodegen at a fixed release, checked against the release asset's own SHA-256 (GitHub's digest for it).
  curl -fsSL -o "$RUNNER_TEMP/xcodegen.zip" https://github.com/yonaskolb/XcodeGen/releases/download/2.47.0/xcodegen.zip
  echo "6ef12a3ef5327c2c713397f46d9160550f8b1cdc5c925cd884d65c77c9f696cd  $RUNNER_TEMP/xcodegen.zip" | shasum -a 256 -c -
  unzip -q "$RUNNER_TEMP/xcodegen.zip" -d "$RUNNER_TEMP/xcodegen"
fi
"$GEN" generate --spec "$1"
# The apps resolve the shared package's dependencies (OpenUI, swift-syntax) as it pins them.
mkdir -p MOSSPhone.xcodeproj/project.xcworkspace/xcshareddata/swiftpm
cp Packages/MossPhoneKit/Package.resolved MOSSPhone.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved
