#!/bin/bash
# MOSS and MOSS Code for iPhone and iPad: archived, checked and, after a yes, sent to App Store Connect. For the owner's own terminal, on a Mac with Xcode 27;
# nobody else can answer the last question. TestFlight and the review are then opened by hand on appstoreconnect.apple.com.
#
#   apps/ios/Scripts/release.sh               all of it; stops and asks before an app leaves this Mac
#   apps/ios/Scripts/release.sh --check       the same without the sending: signed archives, looked at. No app leaves this Mac, but Xcode signs in to Apple and
#                                             may make certificates, identifiers and profiles in the team's account
#   apps/ios/Scripts/release.sh --unsigned    nothing goes to Apple: archives without a signature, looked at (what CI runs)
#   --push                                    with notifications (project-real-push.yml), once services/push is set up
# It works in a new folder under dist/, or in the one MOSS_IOS_WORK names, which must not be there yet: nothing is ever deleted.
#
# The team is services/site/site.json's phones.appleTeamId, or MOSS_APPLE_TEAM. Who signs: the account Xcode is signed in with (Settings, Accounts), or an App
# Store Connect key by MOSS_ASC_KEY (its .p8 file), MOSS_ASC_KEY_ID and MOSS_ASC_ISSUER. No key is kept or printed.
set -euo pipefail
IOS="$(cd "$(dirname "$0")/.." && pwd)"; ROOT="$(cd "$IOS/../.." && pwd)"
MODE=send SPEC=project-real.yml EXTRA=()
for a in "$@"; do
  case "$a" in
    --check) MODE=check ;;
    --unsigned) MODE=unsigned ;;
    --push) SPEC=project-real-push.yml; EXTRA=(MOSS_PUSH_ENV=production MOSS_APS_ENV=production) ;;
    *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
  esac
done
stop() { echo "Nothing was sent. $*" >&2; exit 1; }

TEAM="${MOSS_APPLE_TEAM:-$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["phones"]["appleTeamId"])' "$ROOT/services/site/site.json")}"
AUTH=()
if [ "$MODE" != unsigned ]; then
  [[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]] || stop "No Apple team: set MOSS_APPLE_TEAM to the ten letters and digits of your team."
  if [ -n "${MOSS_ASC_KEY:-}${MOSS_ASC_KEY_ID:-}${MOSS_ASC_ISSUER:-}" ]; then
    for v in MOSS_ASC_KEY MOSS_ASC_KEY_ID MOSS_ASC_ISSUER; do [ -n "${!v:-}" ] || stop "$v is missing: an App Store Connect key needs all three."; done
    [ -f "$MOSS_ASC_KEY" ] || stop "There is no file at MOSS_ASC_KEY."
    AUTH=(-authenticationKeyPath "$MOSS_ASC_KEY" -authenticationKeyID "$MOSS_ASC_KEY_ID" -authenticationKeyIssuerID "$MOSS_ASC_ISSUER")
  fi
fi
if [ "$MODE" = send ]; then
  [ -t 0 ] || stop "The last step asks for a yes: run it in a terminal, or with --check."
  [ -z "$(git -C "$ROOT" status --porcelain)" ] || stop "This checkout has changes: release from a clean copy of the approved commit."
fi
# Let Xcode finish writing both lines before reading the version.
xcode="$(xcodebuild -version)" || stop "Could not read the Xcode version."
first="${xcode%%$'\n'*}"
[[ "$first" =~ ^Xcode[[:space:]]+([0-9]+)(\.|$) ]] && (( 10#${BASH_REMATCH[1]} >= 27 )) || stop "Xcode 27 or later is needed ($first)."
command -v cargo >/dev/null || stop "Rust is needed for the phone core: https://rustup.rs"
VERSION="$(cat "$ROOT/VERSION")"
WORK="${MOSS_IOS_WORK:-$ROOT/dist/ios-release-$(date +%Y%m%d-%H%M%S)}"
[ ! -e "$WORK" ] || stop "$WORK is already there: name a new folder in MOSS_IOS_WORK."
mkdir -p "$WORK"
export RUNNER_TEMP="${RUNNER_TEMP:-$WORK}"
echo "MOSS and MOSS Code $VERSION for iPhone and iPad, $(git -C "$ROOT" rev-parse --short=8 HEAD). Working in $WORK."
[ "$MODE" = unsigned ] || echo "Xcode signs in to Apple as it signs, and may make certificates, identifiers and profiles for the team $TEAM. No app is sent before your yes."

echo "== The phone core"
for t in aarch64-apple-ios aarch64-apple-ios-sim; do rustup target list --installed | grep -qx "$t" || rustup target add "$t"; done
(
  cd "$ROOT/native/phone-core"
  for t in aarch64-apple-ios aarch64-apple-ios-sim; do
    cargo build --release --locked --lib --target "$t"
    mkdir -p "$WORK/slices/core-${t#aarch64-apple-}"; cp "target/$t/release/libmoss_phone_core.a" "$WORK/slices/core-${t#aarch64-apple-}/"
  done
  cargo build --release --locked --lib
  mkdir -p "$WORK/slices/core-mac"; cp target/release/libmoss_phone_core.a "$WORK/slices/core-mac/"
  cargo run --release --locked --features bindgen --bin uniffi-bindgen -- generate --library target/release/libmoss_phone_core.dylib --language swift --out-dir "$WORK/slices/core-mac"
)
"$IOS/Scripts/core-xcframework.sh" "$WORK/slices"

echo "== The project"
"$IOS/Scripts/real-project.sh" "$SPEC"
cd "$IOS"

SIGN=(CODE_SIGNING_ALLOWED=NO)
[ "$MODE" = unsigned ] || SIGN=(CODE_SIGN_STYLE=Automatic "CODE_SIGN_IDENTITY=Apple Development" DEVELOPMENT_TEAM="$TEAM" -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"})
for s in MOSS MOSSCode; do
  echo "== Archiving $s"
  xcodebuild archive -project MOSSPhone.xcodeproj -scheme "$s" -configuration Release -destination 'generic/platform=iOS' -archivePath "$WORK/$s.xcarchive" \
    -derivedDataPath "$WORK/dd" -clonedSourcePackagesDirPath "$WORK/spm" -skipMacroValidation -skipPackagePluginValidation "${SIGN[@]}" ${EXTRA[@]+"${EXTRA[@]}"} \
    > "$WORK/$s.log" 2>&1 || { grep -E "error:|ARCHIVE FAILED" "$WORK/$s.log" | sort -u | head -40; stop "$s wasn't archived; the whole log is $WORK/$s.log."; }
done

echo "== What App Store Connect asks for"
if [ "$MODE" = unsigned ]; then
  python3 -I Scripts/check_archive.py "$WORK/MOSS.xcarchive" "$WORK/MOSSCode.xcarchive"
  echo "Without a signature nothing can be sent: this is where the check ends."
  exit 0
fi
python3 -I Scripts/check_archive.py --signed "$WORK/MOSS.xcarchive" "$WORK/MOSSCode.xcarchive"

options() { # options <export|upload>
  cat > "$WORK/$1.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>$1</string>
<key>teamID</key><string>$TEAM</string>
<key>signingStyle</key><string>automatic</string>
<key>manageAppVersionAndBuildNumber</key><false/>
<key>uploadSymbols</key><true/>
</dict></plist>
PLIST
}
# What is sent, signed for the shop, stays on this Mac first.
options export
for s in MOSS MOSSCode; do
  xcodebuild -exportArchive -archivePath "$WORK/$s.xcarchive" -exportPath "$WORK/$s" -exportOptionsPlist "$WORK/export.plist" -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"}
done
ls -lh "$WORK"/MOSS/*.ipa "$WORK"/MOSSCode/*.ipa
[ "$MODE" = send ] || { echo "Both are signed for App Store Connect, and nothing was sent."; exit 0; }

echo
echo "This sends MOSS and MOSS Code $VERSION to App Store Connect for the team $TEAM. A build that was sent can't be taken back, only expired. Nobody sees it"
echo "before you open it in TestFlight."
read -r -p "Send both? Type yes: " answer
[ "$answer" = yes ] || stop "You didn't say yes."
options upload
for s in MOSS MOSSCode; do
  xcodebuild -exportArchive -archivePath "$WORK/$s.xcarchive" -exportPath "$WORK/$s-sent" -exportOptionsPlist "$WORK/upload.plist" -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"}
  echo "$s was sent."
done
echo "App Store Connect works on both for some minutes, then mails you. Next: docs/release-by-hand.md, \"The phones\"."
