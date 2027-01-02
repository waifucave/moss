#!/bin/bash
# Draws every screen and state of both FAKE apps on one simulator, light and dark, and prints each PNG into the job log
# (@@BEGIN <label> <name> <size> <sha256>, "@@D " base64 lines, @@END <name>, then @@DONE). Run from CI by hand only.
# usage: pictures.sh <label> <apps/ios dir to build> <simulator udid> <derived data dir> <output dir>
set -uo pipefail
# Capture the public control declarations from the same SDK that builds the pictures.
if [ "$1" = after ] && [[ "${PICTURES_ONLY:-}" == *native-row* ]]; then
  HEADER="$(xcrun --sdk iphonesimulator --show-sdk-path)/System/Library/Frameworks/UIKit.framework/Headers/UISegmentedControl.h"
  grep -E 'initWithItems|selectedSegmentIndex|setImage:|imageForSegmentAtIndex|[Gg]lass|[Tt]racking' "$HEADER" | sed 's/^/IW SDK /'
fi
LABEL="$1"; IOS="$2"; SIM="$3"; DD="$4"; OUT="$5"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"
cd "$IOS"
if [ "${PICTURES_ONLY:-}" = '^code-approval-card-' ]; then
  [ "${GITHUB_ACTIONS:-}" = true ] || exit 2
  # The approval replaces the editor. For the keyboard pictures only, give -focus
  # a first responder behind the card in both simulator checkouts. The keyboard,
  # insets and card layout are the system's and the app's own.
  python3 -I - <<'PY' || exit 1
from pathlib import Path
host = Path("Packages/MossPhoneKit/Sources/MossPhoneKit/Views/ComposerView.swift")
source = host.read_text()
anchor = "                    .id(asking.id).transition(.opacity)"
assert source.count(anchor) == 1
host.write_text(source.replace(anchor, anchor + '''
                    .background {
                        if preset.focus {
                            TextField("", text: .constant("")).focused($focused)
                                .tint(.clear).frame(width: 1, height: 1).accessibilityHidden(true)
                        }
                    }'''))
PY
fi
if [ "$LABEL" = before ] && [ "${PICTURES_ONLY:-}" = '^moss-media-' ]; then
  # The same UI test operates the old player. No change to either app.
  cp "$SCRIPT_DIR/../UITests/MOSS/MediaUITests.swift" UITests/MOSS/MediaUITests.swift || exit 1
fi
readable=none
case "${PICTURES_ONLY:-}" in
  '^(moss|code)-readable-') readable=all ;;
  '^(moss|code)-readable-phone-conversation$') readable=conversation ;;
esac
if [ "$readable" != none ]; then
  # One UI-test driver, including its checks, for both revisions of the fake apps.
  cp "$SCRIPT_DIR/ReadablePictures.swift" UITests/Shared/ReadablePictures.swift || exit 1
fi
if [ "${PICTURES_ONLY:-}" = '^moss-wide-window$' ]; then
  [ "${GITHUB_ACTIONS:-}" = true ] || exit 2
  # Apply the same window constraint to both fake hosts, without touching either revision's package.
  # These checkout-only fixtures are never present in a normal build.
  cp "$SCRIPT_DIR/WindowPictures.swift" UITests/MOSS/WindowPictures.swift || exit 1
  python3 -I - <<'PY' || exit 1
from pathlib import Path
host = Path("Apps/MOSS/MOSSApp.swift")
source = host.read_text()
root = "MossRoot(engine: engine)"
assert source.count(root) == 1
host.write_text(source.replace(root, root + '.frame(width: ProcessInfo.processInfo.arguments.contains("-pictureNarrow") ? 640 : nil)'))
PY
fi
# The fan pictures exercise the live screen on its own. Keep the conversation out of the
# simulator's accessibility snapshots. Only this fake picture build has a different root.
if [ "$LABEL" = after ] && [ "${PICTURES_ONLY:-}" = '^moss-fan-' ]; then
  [ "${GITHUB_ACTIONS:-}" = true ] || exit 2
  python3 -I - <<'FAN' || exit 1
from pathlib import Path
host = Path("Apps/MOSS/MOSSApp.swift")
source = host.read_text()
root = "MossRoot(engine: engine)"
assert source.count(root) == 1
page = """NavigationStack {
            ScreenDisplaysScreen(model: ScreenDisplaysModel(client: FakeEngineClient(scenario: .screenShare)), computerName: "Studio")
        }.preferredColorScheme(ProcessInfo.processInfo.arguments.contains("-dark") ? .dark : .light)"""
host.write_text(source.replace(root, page))
FAN
fi
xcodegen generate || exit 1
# The apps resolve the shared package's dependencies as it pins them (OpenUI and swift-syntax), when it pins any.
if [ -f Packages/MossPhoneKit/Package.resolved ]; then
  mkdir -p MOSSPhone.xcodeproj/project.xcworkspace/xcshareddata/swiftpm
  cp Packages/MossPhoneKit/Package.resolved MOSSPhone.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved
fi
for S in MOSS MOSSCode; do
  xcodebuild -project MOSSPhone.xcodeproj -scheme "$S" -destination "id=$SIM" -derivedDataPath "$DD" -skipMacroValidation -clonedSourcePackagesDirPath "$DD-spm" CODE_SIGNING_ALLOWED=NO build 2>&1 | grep -E "error:|BUILD (SUCCEEDED|FAILED)"
  [ "${PIPESTATUS[0]}" -eq 0 ] || exit 1
done
xcrun simctl boot "$SIM" 2>/dev/null || true
xcrun simctl bootstatus "$SIM" -b >/dev/null
xcrun simctl status_bar "$SIM" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
# No first-run keyboard tips over the composer: mark the keyboard's introductions as seen (set before any app is launched).
# The keys are the keyboard's own "seen" flags; the domain is printed afterwards so the log shows what the device holds.
for K in KeyboardDidShowContinuousPathIntroduction DidShowContinuousPathIntroduction KeyboardContinuousPathIntroduction; do
  xcrun simctl spawn "$SIM" defaults write com.apple.keyboard.preferences "$K" -bool true || true
done
xcrun simctl spawn "$SIM" defaults write com.apple.keyboard.preferences KeyboardContinuousPathEnabled -bool false || true
echo "keyboard defaults:"; xcrun simctl spawn "$SIM" defaults read com.apple.keyboard.preferences 2>&1 | head -20
PROD="$DD/Build/Products/Debug-iphonesimulator"
xcrun simctl install "$SIM" "$PROD/MOSS.app" || exit 1
xcrun simctl install "$SIM" "$PROD/MOSS Code.app" || exit 1
MOSS=com.waifucave.moss.ios
CODE=com.waifucave.moss.code.ios
for B in $MOSS $CODE; do xcrun simctl privacy "$SIM" grant camera "$B" || true; done
LONG="Could you also write up what changed this week, with the numbers from the sheet, and send it to the whole team before Friday so nobody is surprised on Monday morning when the new schedule starts?"

# Native menu presentation requires a touch. Batch these states once per
# appearance and use only screenshots taken after XCTest sees the named view.
code_pictures() {
  local ap="$1" test runner container name log
  [ "${#picture_tests[@]}" -gt 0 ] || return 0
  local args=()
  for test in "${picture_tests[@]}"; do
    args+=("-only-testing:MOSSCodeUITests/CodeLayoutPictures/$test")
  done
  log="$DD/code-layout-$ap.log"
  # End the picture drawn last before XCTest takes over the app: it can't always end one that simctl started.
  xcrun simctl terminate "$SIM" "$CODE" 2>/dev/null || true
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSSCode -destination "id=$SIM" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO "${args[@]}" > "$log" 2>&1 || {
      grep -E "Test Case|error:|Executed [0-9]+ tests" "$log" | tail -25
      return 1
    }
  runner="$CODE.uitests.xctrunner"
  container="$(xcrun simctl get_app_container "$SIM" "$runner" data)" || return 1
  for name in "${picture_names[@]}"; do
    cp "$container/tmp/code-$name.png" "$OUT/code-$name-$ap.png" || return 1
    echo "@@SHOT code-$name-$ap $(date -u +%H:%M:%S)"
  done
}

shoot() { # appearance, prefix, bundle, name, args...
  local ap="$1" pre="$2" bid="$3" name="$4"; shift 4
  # PICTURES_ONLY (a regular expression over "<app>-<name>"): draw only those, to keep a lane's own run short.
  if [ -n "${PICTURES_ONLY:-}" ] && ! echo "$pre-$name" | grep -Eq "$PICTURES_ONLY"; then return; fi
  if [ "$pre" = code ] && [ -f UITests/MOSSCode/CodeLayoutPictures.swift ]; then
    local test=""
    case "$name" in
      layout-rest|layout-open|layout-session-menu) test=testSession ;;
      send-before|send-after) test=testSendMotion ;;
      layout-projects|layout-list-menu) test=testProjects ;;
      list-menu) test=testListMenu ;;
      list-menu-largest) test=testListMenuLargest ;;
      list-menu-view) test=testListMenuView ;;
      list-menu-more) test=testListMenuMore ;;
      list-menu-account) test=testListMenuAccount ;;
      routine-name) test=testRoutineName ;;
      routine-folder) test=testRoutineFolder ;;
      layout-effort|layout-advanced) test=testEffort ;;
      layout-plus) test=testPlus ;;
      chats-menu) test=testChat ;;
      chats-choose) test=testChatChoice ;;
      chats-move) test=testMove ;;
      chats-move-ready) test=testMove ;;
      chats-folders) test=testFolders ;;
      branch-list|branch-slash|branch-slash-off) ;;
      branch-*) test=testBranch ;;
      side-ask-slash-off) ;;
      side-ask-*) test=testSideAsk ;;
      nest-menu|nest-organize|nest-under|nest-put) test=testNest ;;
      full-menu|full-menu-organize|full-menu-more) test=testFullMenu ;;
      nest-menu-largest|nest-under-largest) test=testMenuLargest ;;
      layout-changes) test=testChanges ;;
      layout-files) test=testFiles ;;
      layout-options) test=testOptions ;;
      usage-largest|usage-*-largest) test=testUsageLargest ;;
      usage-ja|usage-*-ja) test=testUsageJapanese ;;
      usage|usage-*) test=testUsage ;;
      composer-picker) test=testCompactPicker ;;
      composer-plus) test=testExpandedPicker ;;
      model-menu|model-menu-other) test=testModelMenu ;;
      screen-watch-more|screen-watch-clipboard|screen-watch-pasted|screen-watch-sound-menu|screen-watch-sound-app) test=testScreenButtons ;;
      screen-watch-*) test=testScreen ;;
    esac
    if [ -n "$test" ]; then
      picture_names+=("$name")
      case " ${picture_tests[*]-} " in *" $test "*) ;; *) picture_tests+=("$test") ;; esac
      return 0
    fi
  fi
  xcrun simctl terminate "$SIM" "$bid" 2>/dev/null || true
  if [ "$ap" = dark ]; then set -- -dark "$@"; fi
  if ! xcrun simctl launch "$SIM" "$bid" -stillMotion "$@" >/dev/null; then echo "@@FAIL launch $pre-$name"; return; fi
  # Wait for the screen to settle: at least 10 s, then until two shots 2 s apart are the same picture (up to 15 s more).
  sleep 10
  local f="$OUT/$pre-$name-$ap.png" prev="" cur="" i
  for i in 1 2 3 4 5 6 7; do
    xcrun simctl io "$SIM" screenshot --type=png "$f" >/dev/null 2>&1 || { echo "@@FAIL shot $pre-$name-$ap"; return; }
    cur="$(shasum -a 256 "$f" | cut -d' ' -f1)"
    [ "$cur" = "$prev" ] && break
    prev="$cur"; sleep 2
  done
  [ "$cur" = "$prev" ] || echo "@@UNSETTLED $pre-$name-$ap"
  echo "@@SHOT $pre-$name-$ap $(date -u +%H:%M:%S)"
}

record() { # appearance, prefix (moss or code), bundle, name, seconds, args...: a screen recording (no -stillMotion: the motion is what it shows)
  local ap="$1" pre="$2" bundle="$3" name="$4" secs="$5"; shift 5
  if [ -n "${PICTURES_ONLY:-}" ] && ! echo "$pre-$name" | grep -Eq "$PICTURES_ONLY"; then return; fi
  xcrun simctl terminate "$SIM" "$bundle" 2>/dev/null || true
  echo "@@RECORDING $pre-$name-$ap $(date -u +%H:%M:%S)"
  if [ "$ap" = dark ]; then set -- -dark "$@"; fi
  if ! xcrun simctl launch "$SIM" "$bundle" "$@" >/dev/null; then echo "@@FAIL launch $pre-$name"; return; fi
  sleep 8
  local f="$OUT/$pre-$name-$ap.mp4"
  xcrun simctl io "$SIM" recordVideo --codec=h264 --force "$f" >/dev/null 2>&1 &
  local pid=$! i
  sleep "$secs"
  # The recorder finishes its file on an interrupt; if it has not exited 15 s later it is stopped hard (a wait with no end held
  # a whole run to its time limit once).
  kill -INT "$pid" 2>/dev/null
  for i in $(seq 1 15); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  if kill -0 "$pid" 2>/dev/null; then echo "@@STUCK record $pre-$name-$ap"; pkill -KILL -f "recordVideo.*$pre-$name-$ap" 2>/dev/null; kill -KILL "$pid" 2>/dev/null; fi
  wait "$pid" 2>/dev/null
  [ -s "$f" ] && echo "@@RECORDED $pre-$name-$ap" || echo "@@FAIL record $pre-$name-$ap"
}

# How long a frame takes when a message comes into a conversation of so many, and what the time went into: the app counts its own frames
# (`-frameTimes`) with nothing attached to it, while its main thread is sampled. Only when PICTURES_ONLY names it ("moss-message-frames").
message_frames() { # messages, args...
  local stacks="$DD/stacks-$1.txt" times pid
  times="$(xcrun simctl get_app_container "$SIM" "$MOSS" data)/tmp/moss-frame-times"
  xcrun simctl terminate "$SIM" "$MOSS" 2>/dev/null || true
  rm -f "$times"
  pid="$(xcrun simctl launch "$SIM" "$MOSS" -screen conversation -open alpha -scenario botStepsLong -messages "$1" -frameTimes "${@:2}" | sed -nE 's/^.*: ([0-9]+)$/\1/p')"
  sleep 14
  [ -n "$pid" ] && sample "$pid" 12 1 -mayDie -file "$stacks" >/dev/null 2>&1
  sleep 14
  echo "IW FRAMES $* messages: $(cat "$times" 2>/dev/null)"
  xcrun simctl terminate "$SIM" "$MOSS" 2>/dev/null || true
  [ -s "$stacks" ] || { echo "IW STACKS $1: none (pid ${pid:-unknown})"; return; }
  python3 -I - "$stacks" "$1" <<'PY'
import re, sys
# The main thread's calls that took the most samples, each with how deep it stands, and the busiest leaves.
text = open(sys.argv[1], errors="replace").read()
graph = text.split("Call graph:")[1].split("Total number in stack")[0]
main = re.split(r"\n    \d+ Thread_", graph)[1]
rows = []
for line in main.splitlines():
    m = re.match(r"^([\s+!:|]*)(\d+) (.*?)  \(in ([^)]*)\)", line)
    if m: rows.append((len(m[1]) // 2, int(m[2]), m[3], m[4]))
floor = max(20, rows[0][1] // 100) if rows else 0
for depth, n, name, lib in [r for r in rows if r[1] >= floor][:260]:
    print(f"IW STACK {sys.argv[2]} {depth:3} {n:6} {name[:150]} [{lib}]")
top = text.split("Sort by top of stack")[1].splitlines()[1:30]
for line in top: print(f"IW LEAF {sys.argv[2]} {line.strip()[:170]}")
PY
}
if [ -n "${PICTURES_ONLY:-}" ] && [ "$LABEL" = after ] && echo moss-message-frames | grep -Eq "$PICTURES_ONLY"; then
  for N in 20 240 1000; do message_frames "$N"; message_frames "$N" -allRows; done
fi

# Same conversations, app builds and text sizes on the phone and tablet, before and after.
title_pictures() {
  local SIM="$1" device="$2" look="$3"
  if [ "$LABEL" = after ]; then
    shoot "$look" moss "$MOSS" "private-entry-$device" -screen conversation -scenario privateEntry -open alpha
    shoot "$look" moss "$MOSS" "private-entry-$device-ja" -screen conversation -scenario privateEntry -open alpha -moss.phone.language system -AppleLanguages '(ja,en)'
    shoot "$look" moss "$MOSS" "private-entry-$device-largest" -screen conversation -scenario privateEntry -open alpha -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  fi
  shoot "$look" moss "$MOSS" "title-$device" -screen conversation -scenario longNames -open longbot -scrollTop
  shoot "$look" code "$CODE" "title-$device" -screen session -scenario longNames -open ln1 -scrollTop
  shoot "$look" moss "$MOSS" "title-$device-largest" -screen conversation -scenario longNames -open longbot -scrollTop -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot "$look" code "$CODE" "title-$device-largest" -screen session -scenario longNames -open ln1 -scrollTop -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
}

# A bot with a character: at the top of its chat, and its still picture in the panel.
character_pictures() {
  local SIM="$1" device="$2" look="$3"
  shoot "$look" moss "$MOSS" "character-$device" -screen conversation -scenario quiet -open alpha -character
  shoot "$look" moss "$MOSS" "character-$device-panel" -screen conversation -scenario quiet -open alpha -character -rail
  shoot "$look" moss "$MOSS" "character-$device-largest" -screen conversation -scenario quiet -open alpha -character -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # Her at the top and the card of the computer the bot uses at the foot.
  shoot "$look" moss "$MOSS" "character-$device-card" -screen conversation -scenario computer -open ember -character
  shoot "$look" moss "$MOSS" "character-$device-card-largest" -screen conversation -scenario computer -open ember -character -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
}

reply_pictures() {
  local SIM="$1" suffix="$2" look="$3"
  shoot "$look" moss "$MOSS" "reply-read$suffix" -screen conversation -scenario quiet -open alpha -settingsTab basic-reply-read
  shoot "$look" code "$CODE" "reply-read$suffix" -screen session -scenario quiet -open c2 -settingsTab answer-reply-read
}

# Code's own transcript, including the same release-note table as the desktop.
code_table_pictures() {
  local SIM="$1" device="$2" look="$3" part
  for part in normal seven writing; do
    shoot "$look" code "$CODE" "table-$device-$part" -screen session -scenario quiet -open c1 -scrollTop -settingsTab "code-table-$part"
  done
  shoot "$look" code "$CODE" "table-$device-largest" -screen session -scenario quiet -open c1 -scrollTop -settingsTab code-table-normal -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot "$look" code "$CODE" "table-$device-long" -screen session -scenario quiet -open c1 -scrollTop -scrollBy 460 -settingsTab code-table-thirty
}

picture_failure=0
# A row meant for the device it runs on may not be skipped there: right_device <log> <iPhone|iPad>. (The base's own scripts may not know the question.)
right_device() { [ "$LABEL" != after ] || python3 -I Scripts/ui-parts.py skips "$1" "$2" || { picture_failure=1; echo "@@FAIL a row was skipped on its own device"; }; }
for AP in light dark; do
  picture_tests=(); picture_names=()
  xcrun simctl ui "$SIM" appearance "$AP" || exit 1
  if [ "${PICTURES_ONLY:-}" = '^code-approval-card-' ]; then
    for size in default largest; do
      card_args=(-screen session -draft "A short note" -keyboard none)
      if [ "$size" = largest ]; then card_args+=(-UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL); fi
      shoot "$AP" code "$CODE" "approval-card-$size-down" "${card_args[@]}"
      shoot "$AP" code "$CODE" "approval-card-$size-up" "${card_args[@]}" -focus
    done
  fi
  if [ "$readable" = all ]; then
    shoot "$AP" moss "$MOSS" readable-cards -screen cards
    shoot "$AP" moss "$MOSS" readable-cardStates -screen cards -scenario cardStates
    shoot "$AP" moss "$MOSS" readable-providerConsent -screen cards -scenario providerConsent
    shoot "$AP" moss "$MOSS" readable-manyPaths -screen cards -scenario manyPaths
    shoot "$AP" moss "$MOSS" readable-settings -screen settings
    shoot "$AP" code "$CODE" readable-settings -screen settings
    shoot "$AP" code "$CODE" readable-newSession -screen newSession
    shoot "$AP" code "$CODE" readable-empty -screen sessions -scenario empty
    shoot "$AP" code "$CODE" readable-session -screen session
    shoot "$AP" code "$CODE" readable-newSession-largest -screen newSession -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  fi
  shoot $AP moss $MOSS daybreak-welcome -screen home -scenario unpaired
  shoot $AP moss $MOSS daybreak-pair -screen pairScan
  shoot $AP moss $MOSS daybreak-reaching -screen home -scenario threeHosts -settingsTab daybreak-reaching
  shoot $AP moss $MOSS daybreak-waiting -screen home -scenario threeHosts -settingsTab daybreak-waiting
  shoot $AP moss $MOSS daybreak-unavailable -screen home -scenario threeHosts -settingsTab daybreak-unavailable
  shoot $AP moss $MOSS daybreak-unpaired -screen home -scenario threeHosts -settingsTab daybreak-unpaired
  shoot $AP moss $MOSS daybreak-offline -screen home -scenario threeHosts -settingsTab daybreak-offline
  shoot $AP code $CODE daybreak-welcome -screen home -scenario unpaired
  shoot $AP code $CODE daybreak-pair -screen pairScan
  shoot $AP code $CODE daybreak-reaching -screen home -scenario threeHosts -settingsTab daybreak-reaching
  shoot $AP code $CODE daybreak-waiting -screen home -scenario threeHosts -settingsTab daybreak-waiting
  shoot $AP code $CODE daybreak-unavailable -screen home -scenario threeHosts -settingsTab daybreak-unavailable
  shoot $AP code $CODE daybreak-unpaired -screen home -scenario threeHosts -settingsTab daybreak-unpaired
  shoot $AP code $CODE daybreak-offline -screen home -scenario threeHosts -settingsTab daybreak-offline
  # The way from the connecting screen into the app: five held moments, and a film of the breathing and the whole leaving.
  if [ "$LABEL" = after ]; then
    for ms in 300 480 580 720 920; do
      shoot $AP moss $MOSS "daybreak-connect-$ms" -screen home -scenario quiet -settingsTab "daybreak-connect-$ms"
      shoot $AP code $CODE "daybreak-connect-$ms" -screen home -scenario quiet -settingsTab "daybreak-connect-$ms"
    done
    record $AP moss $MOSS daybreak-connect-film 13 -screen home -scenario quiet -settingsTab daybreak-connect
    record $AP code $CODE daybreak-connect-film 13 -screen home -scenario quiet -settingsTab daybreak-connect
  fi
  for part in choices choices-long answers links session photos map; do
    shoot "$AP" moss "$MOSS" "basic-$part" -screen conversation -scenario quiet -open alpha -settingsTab "basic-$part"
  done
  for part in two five taken held; do
    shoot "$AP" moss "$MOSS" "basic-options-$part" -screen conversation -scenario quiet -open alpha -settingsTab "basic-options-$part"
  done
  for part in choices all paragraphs report list table; do
    shoot "$AP" moss "$MOSS" "basic-words-$part" -screen conversation -scenario quiet -open alpha -settingsTab "basic-words-$part"
  done
  for part in table-two table-four table-seven table-seven-end table-words table-words-end table-writing table-card sessions-one sessions-three sessions-gone code-short code-long code-steps code-links; do
    shoot "$AP" moss "$MOSS" "basic-$part" -screen conversation -scenario quiet -open alpha -settingsTab "basic-$part"
  done
  for part in sessions-gone sessions-three code-short; do
    shoot "$AP" moss "$MOSS" "basic-$part-largest" -screen conversation -scenario quiet -open alpha -settingsTab "basic-$part" -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  done
  reply_pictures "$SIM" "" "$AP"
  # Formulas in a bot's answer and in MOSS Code's.
  for part in grid gridwide gridwriting gridlargest gridheadlargest; do
    table_page="formulas-${part%largest}"
    table_args=(-scrollTop)
    if [[ "$part" == *largest ]]; then table_args+=(-UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL); fi
    shoot "$AP" moss "$MOSS" "formulas-$part" -screen conversation -scenario quiet -open alpha -settingsTab "basic-$table_page" "${table_args[@]}"
    shoot "$AP" code "$CODE" "formulas-$part" -screen session -scenario quiet -open c2 -settingsTab "answer-$table_page" "${table_args[@]}"
  done
  for part in formulas formulas-wide; do
    shoot "$AP" moss "$MOSS" "basic-$part" -screen conversation -scenario quiet -open alpha -settingsTab "basic-$part"
    shoot "$AP" moss "$MOSS" "basic-$part-largest" -screen conversation -scenario quiet -open alpha -settingsTab "basic-$part" -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
    shoot "$AP" code "$CODE" "answer-$part" -screen session -scenario quiet -open c2 -settingsTab "answer-$part"
    shoot "$AP" code "$CODE" "answer-$part-largest" -screen session -scenario quiet -open c2 -settingsTab "answer-$part" -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  done
  # Moved sideways: more of it on both sides.
  shoot "$AP" moss "$MOSS" basic-formulas-wide-moved -screen conversation -scenario quiet -open alpha -settingsTab basic-formulas-wide-moved
  shoot "$AP" code "$CODE" answer-formulas-wide-moved-largest -screen session -scenario quiet -open c2 -settingsTab answer-formulas-wide-moved -scrollTop -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot "$AP" moss "$MOSS" basic-table-thirty -screen conversation -scenario quiet -open alpha -settingsTab basic-table-thirty -scrollTop
  shoot "$AP" moss "$MOSS" basic-table-thirty-middle -screen conversation -scenario quiet -open alpha -settingsTab basic-table-thirty -scrollBy -120
  shoot "$AP" moss "$MOSS" basic-table-largest -screen conversation -scenario quiet -open alpha -settingsTab basic-table-four -scrollBy -1060 -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot "$AP" moss "$MOSS" basic-words-all-top -screen conversation -scenario quiet -open alpha -settingsTab basic-words-all -scrollTop
  if [ "$LABEL" = after ]; then
    for part in controls progress calculator discovery draft mail study functions physics flow breakdown scatter markets time weather tracking places offers media reservation routes table compare gallery; do
      shoot "$AP" code "$CODE" "widgets-$part" -screen session -scenario quiet -open c2 -settingsTab "widgets-$part"
    done
  fi
  for part in report charts fields choices; do
    shoot "$AP" moss "$MOSS" "catalogue-$part" -screen conversation -scenario quiet -open alpha -settingsTab "catalogue-$part"
    shoot "$AP" code "$CODE" "catalogue-$part" -screen session -scenario quiet -open c2 -settingsTab "catalogue-$part"
  done
  for pin in coral custom; do
    for part in report charts fields choices; do
      shoot "$AP" moss "$MOSS" "reply-$pin-$part" -screen home -scenario quiet -settingsTab "reply-$pin-$part"
    done
  done
  # The neutral bot (black in light mode, white in dark): a card in its colour, and over its own conversation.
  if [ "$LABEL" = after ]; then
    for part in report choices; do shoot "$AP" moss "$MOSS" "reply-ink-$part" -screen home -scenario quiet -settingsTab "reply-ink-$part"; done
    shoot "$AP" moss "$MOSS" ink-chat -screen conversation -scenario paleRail -open juniper
  fi
  # MOSS
  # Fake metadata only. No value is entered and the secure field stays unfocused.
  shoot $AP moss $MOSS private-entry -screen conversation -scenario privateEntry -open alpha
  shoot $AP moss $MOSS private-rail -screen conversation -scenario privateEntry -open wren -rail
  shoot $AP moss $MOSS home -screen home
  shoot $AP moss $MOSS native-row -screen conversation -scenario quiet -open wren -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE native-row -screen home -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  if [ "$AP" = light ]; then
    shoot $AP moss $MOSS chat-spacing-largest -screen conversation -scenario seenSpacing -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  fi
  shoot $AP moss $MOSS seen-spacing -screen conversation -scenario seenSpacing
  shoot $AP code $CODE seen-spacing -screen session -open c1 -scenario seenSpacing
  shoot $AP moss $MOSS floating-short -screen conversation -scenario quiet -open wren
  shoot $AP moss $MOSS floating-end -screen conversation -scenario quiet
  # These fixtures live in the new Debug client only. The existing floating-middle
  # and seen-spacing shots compare the same states on both revisions.
  if [ "$LABEL" = after ]; then
    shoot "$AP" moss "$MOSS" seen-not-yet -screen conversation -scenario seenLater -stillMotion
    for target in long card user; do
      shoot "$AP" moss "$MOSS" "edge-$target" -screen conversation -scenario bottomEdge -scrollTo "edge-$target"
      shoot "$AP" code "$CODE" "edge-$target" -screen session -open c2 -scenario bottomEdge -scrollTo "edge-$target"
    done
    shoot "$AP" moss "$MOSS" edge-keyboard -screen conversation -scenario bottomEdge -scrollTo edge-long -focus
    shoot "$AP" code "$CODE" edge-keyboard -screen session -open c2 -scenario bottomEdge -scrollTo edge-long -focus
  fi
  shoot $AP moss $MOSS floating-middle -screen conversation -scenario visualReply -scrollTo v3
  shoot $AP moss $MOSS floating-question -screen conversation -open luna
  shoot $AP code $CODE floating-middle -screen session -scenario visualReply -open c2 -scrollTo v3
  shoot $AP code $CODE floating-environments -screen environments -scenario tabBarMany
  shoot $AP moss $MOSS chat-files -screen conversation -scenario replyFiles -open alpha -settingsTab files
  shoot $AP moss $MOSS chat-files-largest -screen conversation -scenario replyFiles -open alpha -settingsTab files -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS chat-keyboard -screen conversation -scenario quiet -focus
  shoot $AP code $CODE chat-shard -screen settings -settingsTab shard
  # The Account tab and what else the desktop's Settings has: after only, the pages are new.
  if [ "$LABEL" = after ]; then
    for page in "tab account" "setup account|setup" "file account|file" "others coding|others" "others-found coding|others|look" "plugins plugins" "relay devices" "about about"; do
      set -- $page
      shoot $AP code $CODE "own-$1" -screen settings -scenario work -settingsTab "$2"
      shoot $AP code $CODE "own-$1-ja" -screen settings -scenario work -settingsTab "$2" -moss.phone.language ja
      shoot $AP code $CODE "own-$1-largest" -screen settings -scenario work -settingsTab "$2" -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
    done
    # The session's panels: several open side by side, one a plugin's; and their list.
    for page in "plugin files,terminal,plugin" "files plugin,terminal,files" "list files,terminal,panels"; do
      set -- $page
      shoot $AP code $CODE "panels-$1" -screen session -open c3 -scenario work -panels "$2"
      shoot $AP code $CODE "panels-$1-ja" -screen session -open c3 -scenario work -panels "$2" -moss.phone.language ja
      shoot $AP code $CODE "panels-$1-largest" -screen session -open c3 -scenario work -panels "$2" -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
    done
  fi
  shoot $AP code $CODE shard-places -screen settings -settingsTab shard -scrollTo shard-places
  shoot $AP code $CODE layout-rest -screen session -open c1 -scenario codeLayout
  if grep -q 'func testSendMotion(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    shoot $AP code $CODE send-before
    shoot $AP code $CODE send-after
  fi
  shoot $AP code $CODE words-in-a-sentence -screen session -open c3 -scenario codeLayout
  shoot $AP code $CODE layout-open -screen session -open c1 -scenario codeLayout -focus
  # The plan's ring in the list's bar, nearly empty and full.
  for used in 5 100; do shoot $AP code $CODE ring-$used -screen sessions -scenario work -planUsed $used; done
  shoot $AP code $CODE ring-100-largest -screen sessions -scenario work -planUsed 100 -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # After only: the rows are new to the page and to the fake.
  if [ "$LABEL" = after ]; then for name in usage usage-chart usage-bots usage-ja usage-chart-ja usage-bots-ja usage-largest usage-chart-largest usage-shares-largest; do shoot $AP code $CODE $name; done; fi
  shoot $AP code $CODE layout-projects -screen sessions -scenario codeLayout
  if [ -f UITests/MOSSCode/CodeLayoutPictures.swift ]; then
    shoot $AP code $CODE layout-plus
    shoot $AP code $CODE layout-effort
    shoot $AP code $CODE layout-advanced
    shoot $AP code $CODE model-menu
    shoot $AP code $CODE model-menu-other
    shoot $AP code $CODE layout-session-menu
    shoot $AP code $CODE layout-list-menu
    # A comparison checkout can predate the two session panels.
    if [ "$LABEL" = after ] || grep -q 'func testChanges(' UITests/MOSSCode/CodeLayoutPictures.swift; then
      shoot $AP code $CODE layout-changes
    fi
    if [ "$LABEL" = after ] || grep -q 'func testFiles(' UITests/MOSSCode/CodeLayoutPictures.swift; then
      shoot $AP code $CODE layout-files
    fi
    if [ "$LABEL" = after ] || grep -q 'func testOptions(' UITests/MOSSCode/CodeLayoutPictures.swift; then
      shoot $AP code $CODE layout-options
    fi
  fi
  shoot $AP code $CODE chat-home -screen home
  shoot $AP code $CODE project-create -screen home -scenario projects -open create-project
  shoot $AP code $CODE project-list -screen sessions -scenario projects
  shoot $AP code $CODE project-lead -screen session -open c5 -scenario projects
  shoot $AP code $CODE project-approval -screen session -open c2 -scenario projects
  shoot $AP code $CODE project-canvas -screen canvas -scenario projects
  shoot $AP code $CODE card-held -screen session -open c1 -scenario heldCard
  shoot $AP code $CODE card-away -screen session -open c1 -scenario cardAway
  shoot $AP code $CODE card-there -screen session -open c1 -scenario answerThere
  shoot $AP code $CODE chats-list -screen sessions -scenario chats
  shoot $AP code $CODE chats-open -screen session -open chat1 -scenario chats
  shoot $AP code $CODE chats-start -screen home -scenario chats
  shoot $AP code $CODE chats-start-session -screen home
  shoot $AP code $CODE chats-level -screen session -open chat1 -scenario chats -controls permission
  shoot $AP code $CODE chats-menu
  shoot $AP code $CODE chats-choose
  if [ "$LABEL" = after ] || grep -q 'func testMove(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    shoot $AP code $CODE chats-move
    shoot $AP code $CODE chats-move-ready
  fi
  if [ "$LABEL" = after ] || grep -q 'func testFolders(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    shoot $AP code $CODE chats-folders
  fi
  if [ "$LABEL" = after ] || grep -q 'func testBranch(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    for part in answer menu where made held refused; do shoot $AP code $CODE branch-$part; done
    shoot $AP code $CODE branch-slash -screen session -open c2 -scenario branches -draft /fo -focus
    shoot $AP code $CODE branch-slash-off -screen session -open c5 -scenario branches -draft /fo -focus
  fi
  if [ "$LABEL" = after ] || grep -q 'func testSideAsk(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    for part in menu first held about begun list; do shoot $AP code $CODE side-ask-$part; done
    shoot $AP code $CODE side-ask-slash-off -screen session -open c5 -scenario branches -draft /bt -focus
  fi
  shoot $AP code $CODE sent-messages -screen session -open c3 -scenario quiet -sentMessages
  shoot $AP code $CODE agents-step -screen session -open c3 -scenario work -agentGroup
  shoot $AP code $CODE agents-step-largest -screen session -open c3 -scenario work -agentGroup -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE sent-messages-largest -screen session -open c3 -scenario quiet -sentMessages -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # The session list's menu with three environments, and the list's foot behind the message field and the tabs.
  if [ "$LABEL" = after ] || grep -q 'func testListMenu(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    shoot $AP code $CODE list-menu
    shoot $AP code $CODE list-menu-largest
  fi
  if [ "$LABEL" = after ] || grep -q 'func testListMenuView(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    for n in view more account; do shoot $AP code $CODE list-menu-$n; done
  fi
  if [ "$LABEL" = after ] || grep -q 'func testRoutineName(' UITests/MOSSCode/CodeLayoutPictures.swift; then for n in name folder; do shoot $AP code $CODE routine-$n; done; fi
  shoot $AP code $CODE list-foot -screen sessions -scenario threeHosts
  shoot $AP code $CODE list-foot-largest -screen sessions -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE nest-list -screen session -open c1 -scenario nested -sidebar
  if [ "$LABEL" = after ] || grep -q 'func testFullMenu(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    for n in nest-organize full-menu full-menu-organize full-menu-more; do shoot $AP code $CODE $n; done
  fi
  if [ "$LABEL" = after ] || grep -q 'func testNest(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    shoot $AP code $CODE nest-menu
    shoot $AP code $CODE nest-menu-largest
    shoot $AP code $CODE nest-under-largest
    shoot $AP code $CODE nest-under
    shoot $AP code $CODE nest-put
  fi
  shoot $AP code $CODE chats-environments -screen environments -scenario chats
  shoot $AP code $CODE chats-versions -screen session -open chat1b -scenario chatVersions
  shoot $AP code $CODE chats-versions-list -screen sessions -scenario chatVersions
  shoot $AP code $CODE questions-over -screen session -open c1 -scenario codeQuestionsOver -scrollTo 'c1#1'
  shoot $AP code $CODE plan -screen session -open c1 -scenario codePlan
  shoot $AP code $CODE closing-card -screen session -open c1 -scenario closingCard
  shoot $AP code $CODE closing-card-largest -screen session -open c1 -scenario closingCard -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE closing-card-ja -screen session -open c1 -scenario closingCardJa -moss.phone.language ja
  shoot $AP code $CODE closing-card-list -screen sessions -scenario closingCard
  shoot $AP code $CODE questions-over-end -screen session -open c1 -scenario codeQuestionsOver
  shoot $AP code $CODE new-replies-line -screen session -open c1 -scenario newRepliesDone
  shoot $AP code $CODE new-replies-count -screen session -open c1 -scenario newReplies -scrollTo 'c1#2'
  shoot $AP code $CODE new-replies-done -screen session -open c1 -scenario newRepliesDone -scrollTo 'c1#2'
  shoot $AP code $CODE side-chats-list -screen sessions -scenario sideChats
  shoot $AP code $CODE side-chats-session -screen session -open c1 -scenario sideChats
  shoot $AP code $CODE side-chats-open -screen session -open c1 -scenario sideChatOpen
  shoot $AP code $CODE box-hint -screen session -open c3 -scenario quiet
  shoot $AP code $CODE box-commands -screen session -open c3 -scenario quiet -draft / -focus
  shoot $AP code $CODE box-found -screen session -open c3 -scenario quiet -draft /re -focus
  shoot $AP code $CODE box-waiting -screen session -open c1 -scenario messageBox
  shoot $AP code $CODE box-working -screen session -open c1 -scenario messageBox -draft "Use the short name" -focus
  shoot $AP code $CODE chat-canvas -screen canvas -scenario tabBar
  shoot $AP code $CODE chat-environments -screen environments
  # An environment's screen: its row, one this phone isn't paired with, and which one when several are there.
  shoot $AP code $CODE environment-screen-row -screen environments -scenario codeLayout -open Studio
  for n in upright zoomed keys side side-keys; do shoot $AP code $CODE screen-watch-$n; done
  if [ "$LABEL" = after ] || grep -q 'func testScreenButtons(' UITests/MOSSCode/CodeLayoutPictures.swift; then
    for n in more clipboard pasted; do shoot $AP code $CODE screen-watch-$n; done
  fi
  # Which sound is heard: new with this, so there is none before.
  if [ "$LABEL" = after ]; then for n in menu app; do shoot $AP code $CODE screen-watch-sound-$n; done; fi
  shoot $AP code $CODE environment-screen-unpaired -screen environments -scenario codeLayout -environmentScreen Notebook
  shoot $AP moss $MOSS environment-screen-row -screen conversation -scenario quiet -open alpha -settingsTab files
  shoot $AP moss $MOSS environment-screen-which -screen conversation -scenario multiHost -open alpha -settingsTab files -environmentScreen '?'
  shoot $AP code $CODE chat-busy -screen session -open c1 -scenario midTurn
  record $AP moss $MOSS face-motion 8 -screen conversation
  record $AP code $CODE shard-motion 8 -screen session -open c1 -scenario tabBar
  shoot $AP code $CODE shard-top -screen session -open c1 -scenario tabBar
  # The opening transcript, the face rail, search, and a switch between bots.
  shoot $AP moss $MOSS first-bar -screen home
  shoot $AP moss $MOSS first-empty -screen home -scenario empty
  shoot $AP moss $MOSS pale-rail -screen home -scenario paleRail -rail
  shoot $AP moss $MOSS first-rail-one -screen home -rail
  shoot $AP moss $MOSS first-rail-three -screen home -scenario threeHosts -rail
  shoot $AP moss $MOSS first-search -screen home -searchOpen
  record $AP moss $MOSS first-rail-recording 12 -screen home -scenario threeHosts -cycleDrawer
  # The top row stays at the top while the list scrolls under it.
  shoot $AP moss $MOSS home-scrolled -screen home -scrollTo pip
  shoot $AP moss $MOSS home-unreachable -screen home -scenario unreachable
  shoot $AP moss $MOSS home-empty -screen home -scenario empty
  shoot $AP moss $MOSS conversation-resting -screen conversation
  shoot $AP moss $MOSS bot-voice -screen conversation -open alpha -scenario quiet -botVoiceSheet
  shoot $AP moss $MOSS bot-voice-largest -screen conversation -open alpha -scenario quiet -botVoiceSheet -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS provider-words -screen conversation -scenario quiet -open alpha -settingsTab provider-words
  shoot $AP moss $MOSS provider-words-long -screen conversation -scenario quiet -open alpha -settingsTab provider-words-long
  shoot $AP moss $MOSS reply-quote -screen conversation -scenario quiet -draft "I can check that." -controls reply
  shoot $AP moss $MOSS conversation-top -screen conversation -scrollTop
  shoot $AP moss $MOSS conversation-top-reconnecting -screen conversation -scrollTop -reconnecting
  shoot $AP moss $MOSS conversation-midturn -screen conversation -scenario midTurn
  record $AP moss $MOSS message-motion 14 -screen conversation -open alpha -scenario botSteps
  record $AP moss $MOSS message-motion-step 38 -screen conversation -open alpha -scenario botStepStands
  record $AP moss $MOSS message-motion-code 24 -screen conversation -open alpha -scenario botSteps -coded YES
  record $AP moss $MOSS message-motion-long 14 -screen conversation -open alpha -scenario botStepsLong
  shoot $AP moss $MOSS tool-activity -screen conversation -open alpha -scenario toolActivity
  shoot $AP moss $MOSS conversation-question -screen conversation -scenario questionSwitch
  shoot $AP moss $MOSS conversation-card-inline -screen conversation -scenario longCardChat
  shoot $AP moss $MOSS card-draft -screen conversation -open alpha -draft "Could you also write up what changed this week"
  shoot $AP code $CODE question-draft -screen session -open c4 -draft "Could you also write up what changed this week"
  shoot $AP moss $MOSS composer-expanded -screen conversation -draft "$LONG" -focus
  shoot $AP moss $MOSS composer-picker -screen conversation -picker
  shoot $AP moss $MOSS needs-you -screen cards
  shoot $AP moss $MOSS needs-you-states -screen cards -scenario cardStates
  shoot $AP moss $MOSS needs-you-provider -screen cards -scenario providerConsent
  shoot $AP moss $MOSS loose-card -screen conversation -open alpha -scenario looseCard
  shoot $AP code $CODE loose-card -screen home -scenario looseCard
  shoot $AP moss $MOSS no-internet -screen conversation -open alpha -scenario noInternet
  shoot $AP moss $MOSS model-refused -screen conversation -open alpha -scenario modelRefused
  shoot $AP moss $MOSS picture-card -screen conversation -open alpha -scenario pictureCard
  shoot $AP moss $MOSS picture-card-ja -screen conversation -open alpha -scenario pictureCard -moss.phone.language ja
  shoot $AP moss $MOSS card-start-old -screen conversation -scenario startAgentOld
  if [ "$LABEL" = after ]; then
    shoot $AP moss $MOSS card-start -screen conversation -scenario startAgent
    shoot $AP moss $MOSS card-start-model -screen conversation -scenario startAgentModel
    shoot $AP moss $MOSS card-connect -screen conversation -scenario connect
    shoot $AP moss $MOSS card-connect-history -screen conversation -scenario connectHistory
    shoot $AP moss $MOSS card-connect-service -screen conversation -scenario connectService
    shoot $AP moss $MOSS card-connect-set-up -screen conversation -scenario connectSetUp
    shoot $AP moss $MOSS card-connect-set-up-canva -screen conversation -scenario connectSetUpCanva
    shoot $AP moss $MOSS card-connect-more -screen conversation -scenario connectHistory -moreOptions
    shoot $AP moss $MOSS card-connect-all -screen cards -scenario connectAll
    shoot $AP moss $MOSS card-app -screen conversation -scenario appAccess
    shoot $AP moss $MOSS card-app-more -screen conversation -scenario appAccess -moreOptions
    shoot $AP moss $MOSS card-app-all -screen cards -scenario appAccessAll
    shoot $AP moss $MOSS card-unlock -screen conversation -scenario unlockScreen
    shoot $AP moss $MOSS card-unlock-kept -screen conversation -scenario unlockKept
    shoot $AP moss $MOSS card-unlock-wrong -screen conversation -scenario unlockWrong
    shoot $AP moss $MOSS card-macos -screen conversation -scenario macosAsks
    shoot $AP moss $MOSS card-macos-ja -screen conversation -scenario macosAsks -moss.phone.language ja
    shoot $AP moss $MOSS card-macos-largest -screen conversation -scenario macosAsks -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
    shoot $AP moss $MOSS card-macos-stays -screen conversation -scenario macosStays
    shoot $AP moss $MOSS card-browser -screen conversation -scenario browserAsks
    shoot $AP moss $MOSS card-browser-refused -screen conversation -scenario browserRefused
    shoot $AP moss $MOSS card-browser-permissions -screen conversation -scenario browserPermissions
    shoot $AP moss $MOSS settings-telemetry -screen settings -settingsTab telemetry
    shoot $AP code $CODE settings-telemetry -screen settings -settingsTab telemetry
    shoot $AP moss $MOSS settings-opensky -screen settings -settingsTab opensky
    shoot $AP code $CODE settings-opensky -screen settings -settingsTab opensky
    shoot $AP moss $MOSS settings-opensky-ja -screen settings -settingsTab opensky -moss.phone.language ja
    shoot $AP moss $MOSS settings-opensky-largest -screen settings -settingsTab opensky -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
    for look in "-ja -moss.phone.language ja" "-largest -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL"; do
      shoot $AP moss $MOSS settings-tab-alpha$look -screen conversation -open alpha -settingsTab bot
    done
    shoot $AP moss $MOSS card-invented -screen conversation -scenario inventedCard
    shoot $AP moss $MOSS card-invented-list -screen cards -scenario inventedCard
    shoot $AP moss $MOSS card-wanted -screen conversation -scenario wantedBy
    shoot $AP code $CODE card-wanted -screen cards -scenario wantedBy
    shoot $AP code $CODE card-proposal -screen cards -scenario proposal
    shoot $AP code $CODE card-proposal-largest -screen cards -scenario proposal -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
    shoot $AP code $CODE card-device-away -screen cards -scenario deviceAway
  fi
  shoot $AP moss $MOSS pair-scan -screen pairScan
  shoot $AP moss $MOSS pair-words -screen pairWords
  shoot $AP moss $MOSS pair-words-largest -screen pairWords -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # The app opened by the phone's own Camera link (the same call as the system's open): the words, as after a scan, then the other app's link.
  shoot $AP moss $MOSS pair-link -screen pairWords -pairLink
  shoot $AP moss $MOSS pair-link-other -screen pairWords -pairLinkOther
  shoot $AP moss $MOSS settings -screen settings
  shoot $AP moss $MOSS settings-largest -screen settings -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS settings-switch -screen settings -scenario threeHosts
  shoot $AP moss $MOSS settings-version -screen settings -scenario quiet -settingsTab phone
  for PAGE in about licences licence; do
    shoot $AP moss $MOSS "licences-$PAGE" -screen settings -scenario quiet -settingsTab "$PAGE"
    shoot $AP code $CODE "licences-$PAGE" -screen settings -scenario quiet -settingsTab "$PAGE"
    shoot $AP moss $MOSS "licences-$PAGE-ja" -screen settings -scenario quiet -settingsTab "$PAGE" -moss.phone.language system -AppleLanguages '(ja,en)'
    shoot $AP moss $MOSS "licences-$PAGE-largest" -screen settings -scenario quiet -settingsTab "$PAGE" -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  done
  shoot $AP moss $MOSS settings-language-ja -screen settings -scenario quiet -settingsTab phone -moss.phone.language system -AppleLanguages '(fr,ja,en)'
  shoot $AP moss $MOSS settings-hosts -screen settings -scenario multiHost -settingsTab phone
  # The local model's download, its one line in Settings, Models.
  for STATE in waiting coming paused no-room proxy folder tight; do
    shoot $AP moss $MOSS "settings-local-$STATE" -screen settings -scenario quiet -settingsTab models -localModel "$STATE"
  done
  shoot $AP moss $MOSS settings-local-folder-ja -screen settings -scenario quiet -settingsTab models -localModel folder -moss.phone.language ja
  shoot $AP moss $MOSS settings-local-folder-largest -screen settings -scenario quiet -settingsTab models -localModel folder -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # Settings as a first page of tabs, and two tabs' pages.
  shoot $AP moss $MOSS icon-appearance -screen settings -settingsTab appearance
  shoot $AP moss $MOSS settings-tab-devices -screen settings -settingsTab devices
  shoot $AP moss $MOSS settings-tab-devices-largest -screen settings -settingsTab devices -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS host-plugins -screen settings -scenario quiet -settingsTab 'plugins'
  shoot $AP moss $MOSS host-plugin -screen settings -scenario quiet -settingsTab 'plugins|weather'
  shoot $AP moss $MOSS host-plugin-remove-card -screen settings -scenario quiet -settingsTab 'plugins|weather|remove'
  # A connector of 25 tools on its own page, from the start and at what can change things; one that isn't connected yet; and on the Tools tab.
  for APP in "moss $MOSS" "code $CODE"; do
    shoot $AP $APP host-connector -screen settings -scenario quiet -settingsTab 'plugins|mcp-notes'
    shoot $AP $APP host-connector-changes -screen settings -scenario quiet -settingsTab 'plugins|mcp-notes' -scrollTo create_page
    shoot $AP $APP host-connector-end -screen settings -scenario quiet -settingsTab 'plugins|mcp-notes' -scrollTo update_row
  done
  shoot $AP moss $MOSS set-up-empty -screen settings -scenario connectToken -settingsTab 'plugins|moss/github'
  shoot $AP moss $MOSS set-up-empty-field -screen settings -scenario connectToken -settingsTab 'plugins|moss/github' -scrollTo plugin:moss/github.token
  shoot $AP moss $MOSS set-up-saved -screen settings -scenario connectTokenKept -settingsTab 'plugins|moss/github' -scrollTo plugin:moss/github.token
  shoot $AP moss $MOSS set-up-sign-in -screen settings -scenario connectToken -settingsTab 'plugins|moss/slack' -scrollTo sign-in
  shoot $AP moss $MOSS set-up-mac-asks -screen settings -scenario connectToken -settingsTab 'plugins|moss/mac-calendar'
  # Claude on Google Cloud: its key's page with the one kept for Gemini, its own page at its settings, and the models with what its place doesn't have.
  for APP in "moss $MOSS" "code $CODE"; do
    shoot $AP $APP claude-google-key -screen settings -scenario claudeOnGoogle -settingsTab 'keys|provider|moss/model-vertex-anthropic#0'
    shoot $AP $APP claude-google-page -screen settings -scenario claudeOnGoogle -settingsTab 'plugins|moss/model-vertex-anthropic'
    shoot $AP $APP claude-google-place -screen settings -scenario claudeOnGoogle -settingsTab 'plugins|moss/model-vertex-anthropic' -scrollTo plugin:moss/model-vertex-anthropic.claudeLocation
    shoot $AP $APP claude-google-models -screen settings -scenario claudeOnGoogle -settingsTab 'keys|models'
    shoot $AP $APP claude-google-page-ja -screen settings -scenario claudeOnGoogle -settingsTab 'plugins|moss/model-vertex-anthropic' -moss.phone.language ja
    shoot $AP $APP claude-google-models-ja -screen settings -scenario claudeOnGoogle -settingsTab 'keys|models' -moss.phone.language ja
  done
  shoot $AP moss $MOSS set-up-there -screen conversation -scenario connectThere -open alpha -settingsTab 'there|Laptop|moss/github'
  shoot $AP moss $MOSS settings-loading -screen settings -scenario settingsWait
  shoot $AP moss $MOSS settings-off -screen settings -scenario settingsOff
  shoot $AP moss $MOSS host-connector-unmarked -screen settings -scenario quiet -settingsTab 'plugins|mcp-billing'
  shoot $AP moss $MOSS host-connector-waiting -screen settings -scenario quiet -settingsTab 'plugins|moss/slack'
  shoot $AP moss $MOSS host-connector-largest -screen settings -scenario quiet -settingsTab 'plugins|mcp-notes' -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS host-connector-tools -screen settings -scenario quiet -settingsTab 'tools|notes'
  shoot $AP moss $MOSS host-model-plugins -screen settings -scenario quiet -settingsTab 'plugins|models'
  shoot $AP moss $MOSS host-tools -screen settings -scenario quiet -settingsTab 'tools'
  shoot $AP moss $MOSS host-tools-plugin -screen settings -scenario quiet -settingsTab 'tools|web'
  shoot $AP moss $MOSS host-tool -screen settings -scenario quiet -settingsTab 'tools|web|WebFetch'
  shoot $AP moss $MOSS host-privacy -screen settings -scenario quiet -settingsTab 'privacy'
  shoot $AP moss $MOSS host-keys -screen settings -scenario quiet -settingsTab 'keys'
  shoot $AP moss $MOSS host-add-provider -screen settings -scenario quiet -settingsTab 'keys|provider'
  shoot $AP moss $MOSS host-secret-new -screen settings -scenario quiet -settingsTab 'keys|new'
  shoot $AP moss $MOSS host-secret -screen settings -scenario quiet -settingsTab 'keys|calendar'
  # The README's three, and the card beside its words (assets/readme/).
  if [ "$LABEL" = after ]; then
    # Neither app runs before the next opens, so that no "back to the other app" stands under the clock.
    both_closed() { for app in $MOSS $CODE; do xcrun simctl terminate "$SIM" "$app" 2>/dev/null || true; done; sleep 1; }
    both_closed; shoot $AP moss $MOSS readme-bot -screen conversation -scenario readme -open juniper
    both_closed; shoot $AP moss $MOSS readme-card -screen conversation -scenario readmeCard -open juniper
    both_closed; shoot $AP moss $MOSS readme-library -screen conversation -scenario readme -open juniper -settingsTab library
    both_closed; shoot $AP code $CODE readme-session -screen session -scenario readme -open c2
  fi
  # The files the library keeps: one that opens, one on an environment that is off, one deleted.
  shoot $AP moss $MOSS files-kept -screen conversation -scenario keptFiles -open alpha
  # A file's card in each of its states, and every kind of permission card with bots of three colours (after only: the states are new to the fake).
  if [ "$LABEL" = after ]; then
    shoot $AP moss $MOSS file-states -screen conversation -scenario fileStates -open alpha
    shoot $AP moss $MOSS look-chat-ember -screen conversation -open ember
    shoot $AP moss $MOSS look-chat-luna -screen conversation -open luna
    shoot $AP moss $MOSS look-blocks -screen conversation -open ember -settingsTab more
    shoot $AP moss $MOSS look-blocks-largest -screen conversation -open ember -settingsTab more -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
    shoot $AP moss $MOSS look-settings -screen settings
    shoot $AP moss $MOSS look-app-access -screen conversation -scenario appAccess -open alpha
    KIND_COLOURS=(ember mint ink)
    for kind in $(seq 0 17); do
      shoot $AP moss $MOSS "card-kind-$kind-${KIND_COLOURS[$((kind % 3))]}" -screen conversation -scenario cardKinds -open alpha -kind "$kind" -kindColour "${KIND_COLOURS[$((kind % 3))]}"
    done
    for colour in mint ink; do shoot $AP moss $MOSS "card-kind-0-$colour" -screen conversation -scenario cardKinds -open alpha -kind 0 -kindColour "$colour"; done
  fi
  shoot $AP moss $MOSS files-kept-largest -screen conversation -scenario keptFiles -open alpha -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS library -screen conversation -scenario keptFiles -open alpha -settingsTab library
  shoot $AP moss $MOSS library-largest -screen conversation -scenario keptFiles -open alpha -settingsTab library -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # More files than a screen holds: they fade under the tab row, and the last one comes free of it.
  shoot $AP moss $MOSS library-many -screen conversation -scenario keptFiles -open alpha -settingsTab library -libraryMany
  shoot $AP moss $MOSS library-many-end -screen conversation -scenario keptFiles -open alpha -settingsTab library -libraryMany -scrollTo o.many.30
  shoot $AP moss $MOSS library-many-largest -screen conversation -scenario keptFiles -open alpha -settingsTab library -libraryMany -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS library-many-end-largest -screen conversation -scenario keptFiles -open alpha -settingsTab library -libraryMany -scrollTo o.many.30 -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS host-device -screen settings -scenario quiet -settingsTab 'devices|laptop0000000002'
  shoot $AP moss $MOSS host-device-main -screen settings -scenario quiet -settingsTab 'devices|studio0000000001'
  shoot $AP moss $MOSS host-device-phone -screen settings -scenario quiet -settingsTab 'devices|phone00000000003'
  # Every environment by one pairing: the phone's page leaves them together.
  shoot $AP moss $MOSS settings-joined -screen settings -scenario joinedHosts -settingsTab phone
  shoot $AP moss $MOSS host-voice -screen settings -scenario quiet -settingsTab 'plugin:moss/voice'
  shoot $AP moss $MOSS settings-tab-alpha -screen conversation -open alpha -settingsTab bot
  for sample in idle-a idle-b thinking-a thinking-b asleep-a asleep-b idle-ink asleep-ink done-ink; do
    shoot $AP moss $MOSS "materials-$sample" -screen conversation -open alpha -settingsTab bot -materialSheet "$sample"
  done
  shoot $AP moss $MOSS settings-look-glow -screen conversation -open alpha -settingsTab bot-glow
  shoot $AP moss $MOSS bot-routines -screen conversation -open alpha -settingsTab routines
  shoot $AP moss $MOSS bot-routines-largest -screen conversation -open alpha -settingsTab routines -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS bot-routine-edit -screen conversation -open alpha -settingsTab routine-edit
  shoot $AP moss $MOSS bot-routine-edit-largest -screen conversation -open alpha -settingsTab routine-edit -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # A name that is longer than its field.
  shoot $AP moss $MOSS bot-routine-edit-long -screen conversation -scenario everything -open juniper -settingsTab routine-edit:juniper-ferry
  shoot $AP moss $MOSS bot-routine-new -screen conversation -open alpha -settingsTab routine-new
  # What starts a new one: each kind, one whose service isn't connected with its page, one of the Mac's own apps, a check that goes on and a refusal.
  N="-screen conversation -scenario quiet -open alpha -settingsTab"; LARGEST="-UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL"; JA="-moss.phone.language ja"
  if [ "$LABEL" = after ]; then
    shoot $AP moss $MOSS routine-starts-slack $N routine-new:slack
    shoot $AP moss $MOSS routine-starts-page $N routine-new:page
    shoot $AP moss $MOSS routine-starts-page-ja $N routine-new:page $JA
    shoot $AP moss $MOSS routine-starts-page-largest $N routine-new:page $LARGEST
    shoot $AP moss $MOSS routine-starts-address $N routine-new:webhook
    shoot $AP moss $MOSS routine-starts-unconnected $N routine-new:gmail
    shoot $AP moss $MOSS routine-starts-unconnected-ja $N routine-new:gmail $JA
    shoot $AP moss $MOSS routine-starts-unconnected-largest $N routine-new:gmail $LARGEST
    shoot $AP moss $MOSS routine-starts-connect $N routine-new-connect:gmail
    shoot $AP moss $MOSS routine-starts-calendar $N routine-new:calendar
    shoot $AP moss $MOSS routine-starts-asks $N routine-new-asks:slack -slowCheck
    shoot $AP moss $MOSS routine-starts-refused $N routine-new-refused:slack
  fi
  # One whose time is in another zone, and one that didn't run.
  shoot $AP moss $MOSS bot-routine-zone -screen conversation -scenario everything -open juniper -settingsTab routine-edit:juniper-prices
  shoot $AP moss $MOSS bot-routine-didnt-run -screen conversation -scenario everything -open ember -settingsTab routine-edit:ember-cake
  # One that a Slack message starts: its fields, a change that is still checked, one that was refused, and one whose trigger can only be read.
  T="-screen conversation -scenario everything -open tansy -settingsTab"; LARGEST="-UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL"
  shoot $AP moss $MOSS bot-routine-trigger $T routine-edit:tansy-anna
  shoot $AP moss $MOSS bot-routine-trigger-ja $T routine-edit:tansy-anna -moss.phone.language ja
  shoot $AP moss $MOSS bot-routine-trigger-largest $T routine-edit:tansy-anna $LARGEST
  shoot $AP moss $MOSS bot-routine-trigger-asks $T routine-edit-asks:tansy-anna -slowCheck
  shoot $AP moss $MOSS bot-routine-trigger-asks-ja $T routine-edit-asks:tansy-anna -slowCheck -moss.phone.language ja
  shoot $AP moss $MOSS bot-routine-trigger-refused $T routine-edit-refused:tansy-anna
  shoot $AP moss $MOSS bot-routine-trigger-refused-largest $T routine-edit-refused:tansy-anna $LARGEST
  shoot $AP moss $MOSS bot-routine-trigger-read $T routine-edit:tansy-tickets
  # One a call of its web address starts, and one that has no address yet.
  P="-screen conversation -scenario everything -open pip -settingsTab"
  shoot $AP moss $MOSS bot-routine-address $P routine-edit:pip-orders
  shoot $AP moss $MOSS bot-routine-address-ja $P routine-edit:pip-orders -moss.phone.language ja
  shoot $AP moss $MOSS bot-routine-address-largest $P routine-edit:pip-orders $LARGEST
  shoot $AP moss $MOSS bot-routine-address-none $P routine-edit:pip-door
  shoot $AP moss $MOSS agents -screen conversation -open alpha -settingsTab agents
  shoot $AP moss $MOSS agents-largest -screen conversation -open alpha -settingsTab agents -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS films -screen conversation -scenario everything -open tansy
  shoot $AP moss $MOSS library-films -screen conversation -scenario everything -open tansy -settingsTab library
  shoot $AP moss $MOSS new-bot -screen home -newBot
  shoot $AP moss $MOSS new-bot-task -screen home -newBot -newBotTask "Plan our meals for the week and write the shopping list. We don't eat fish."
  shoot $AP moss $MOSS bot-instructions -screen conversation -open alpha -settingsTab bot -botTab instructions
  shoot $AP moss $MOSS bot-conversation -screen conversation -open alpha -settingsTab bot -botTab conversation
  shoot $AP moss $MOSS new-bot-try -screen home -newBotTry
  # Replies with interface (openui-lang blocks): the phone's own choice (also at the largest text size), the desktop
  # gallery's table and chart, form, calculator, and a block that can't be drawn (shown as its code).
  shoot $AP moss $MOSS visual-reply -screen conversation -scenario visualReply
  shoot $AP moss $MOSS visual-reply-largest -screen conversation -scenario visualReply -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS visual-trip -screen conversation -scenario visualReply -scrollTo v2
  shoot $AP moss $MOSS visual-tip -screen conversation -scenario visualReply -scrollTo v4
  # A user's bubble (Alpha's coral) put under the bot's top (its bottom edge at about 176, 150, 120 and 60 pt) and under the composer.
  shoot $AP moss $MOSS under-top-176 -screen conversation -scenario visualReply -scrollTo v2
  shoot $AP moss $MOSS under-top-150 -screen conversation -scenario visualReply -scrollTo v2 -scrollBy 26
  shoot $AP moss $MOSS under-top-120 -screen conversation -scenario visualReply -scrollTo v2 -scrollBy 56
  shoot $AP moss $MOSS under-top-60 -screen conversation -scenario visualReply -scrollTo v2 -scrollBy 116
  shoot $AP moss $MOSS under-composer-above -screen conversation -scenario visualReply -scrollTo v5 -scrollBy -560
  shoot $AP moss $MOSS under-composer-half -screen conversation -scenario visualReply -scrollTo v5 -scrollBy -600
  shoot $AP moss $MOSS under-composer-behind -screen conversation -scenario visualReply -scrollTo v5 -scrollBy -640
  shoot $AP moss $MOSS visual-fallback -screen conversation -scenario visualReply -scrollTo v6
  # Cards in colour: the trip card for three bots (coral, sky, violet), a chart in a bot's colours, a text card with formatted words.
  shoot $AP moss $MOSS colours-trip-coral -screen conversation -scenario cardColours -scrollTo t2
  shoot $AP moss $MOSS colours-trip-sky -screen conversation -scenario cardColours -open wren -scrollTo t2
  shoot $AP moss $MOSS colours-trip-violet -screen conversation -scenario cardColours -open ember -scrollTo t2
  shoot $AP moss $MOSS colours-lines -screen conversation -scenario cardColours -open wren -scrollTo l2
  shoot $AP moss $MOSS colours-text -screen conversation -scenario cardColours -scrollTo x2
  # Commands that waited for the person: allowed, finished (exit 0, exit 2, a long command cut), declined; in their words.
  shoot $AP moss $MOSS approvals -screen conversation -scenario approvals
  # What a bot can't say itself: a card of every kind, the lower ones, the upper ones, and at the largest letters.
  shoot $AP moss $MOSS warnings -screen conversation -scenario warnings
  shoot $AP moss $MOSS warnings-bell -screen cards -scenario warnings
  shoot $AP moss $MOSS warnings-ja -screen conversation -scenario warnings -moss.phone.language ja
  shoot $AP moss $MOSS warnings-ja-bell -screen cards -scenario warnings -moss.phone.language ja
  shoot $AP moss $MOSS warnings-top -screen conversation -scenario warnings -scrollTop
  shoot $AP moss $MOSS warnings-largest -screen conversation -scenario warnings -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # A message waiting for the next turn ("Queued"), one dropped ("Not delivered: why"), one the person's Stop dropped ("Not run").
  shoot $AP moss $MOSS delivery -screen conversation -scenario delivery
  # The engine's notices: the row at the top of the list, and the From MOSS list.
  shoot $AP moss $MOSS notices-row -scenario notices
  shoot $AP moss $MOSS notices -screen notices -scenario notices
  # MOSS Code
  shoot $AP code $CODE sessions -screen sessions
  shoot $AP code $CODE sessions-scrolled -screen sessions -scrollTo c3
  shoot $AP code $CODE sessions-unreachable -screen sessions -scenario unreachable
  shoot $AP code $CODE sessions-unreachable-largest -screen sessions -scenario unreachable -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE sessions-empty -screen sessions -scenario empty
  shoot $AP code $CODE session-resting -screen session -open c3
  shoot $AP code $CODE tool-activity -screen session -open c1 -scenario toolActivity
  shoot $AP code $CODE session-waiting -screen session
  shoot $AP code $CODE session-running -screen session -open c1
  # A long session (the visual replies) read from its top, its newest message far below.
  shoot $AP code $CODE session-top-reconnecting -screen session -open c2 -scenario visualReply -scrollTop -reconnecting
  shoot $AP code $CODE session-question -screen session -open c4
  shoot $AP code $CODE session-long-question -screen session -open c5
  shoot $AP code $CODE session-long-question-largest -screen session -open c5 -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE composer-expanded -screen session -open c3 -draft "$LONG" -focus
  shoot $AP code $CODE composer-picker -screen session -open c3 -picker
  shoot $AP code $CODE needs-you -screen cards
  shoot $AP code $CODE pair-scan -screen pairScan
  shoot $AP code $CODE pair-words -screen pairWords
  shoot $AP code $CODE pair-link -screen pairWords -pairLink
  shoot $AP code $CODE pair-link-other -screen pairWords -pairLinkOther
  shoot $AP code $CODE settings -screen settings
  shoot $AP code $CODE settings-version -screen settings -scenario quiet -settingsTab phone
  shoot $AP code $CODE settings-hosts -screen settings -scenario multiHost -settingsTab phone
  shoot $AP code $CODE settings-tab-appearance -screen settings -settingsTab appearance
  shoot $AP code $CODE settings-tab-levels -screen settings -settingsTab levels
  shoot $AP code $CODE settings-tab-levels-largest -screen settings -settingsTab levels -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS settings-tab-levels -screen settings -settingsTab levels
  shoot $AP moss $MOSS settings-tab-levels-largest -screen settings -settingsTab levels -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE settings-tab-devices -screen settings -settingsTab devices
  shoot $AP code $CODE host-plugins -screen settings -scenario quiet -settingsTab 'plugins'
  shoot $AP code $CODE host-plugin -screen settings -scenario quiet -settingsTab 'plugins|weather'
  shoot $AP code $CODE host-plugin-remove-card -screen settings -scenario quiet -settingsTab 'plugins|weather|remove'
  shoot $AP code $CODE host-model-plugins -screen settings -scenario quiet -settingsTab 'plugins|models'
  shoot $AP code $CODE host-tools -screen settings -scenario quiet -settingsTab 'tools'
  shoot $AP code $CODE host-tools-plugin -screen settings -scenario quiet -settingsTab 'tools|web'
  shoot $AP code $CODE host-tool -screen settings -scenario quiet -settingsTab 'tools|web|WebFetch'
  shoot $AP code $CODE host-privacy -screen settings -scenario quiet -settingsTab 'privacy'
  shoot $AP code $CODE host-keys -screen settings -scenario quiet -settingsTab 'keys'
  shoot $AP code $CODE host-add-provider -screen settings -scenario quiet -settingsTab 'keys|provider'
  shoot $AP code $CODE host-device -screen settings -scenario quiet -settingsTab 'devices|laptop0000000002'
  shoot $AP code $CODE host-device-main -screen settings -scenario quiet -settingsTab 'devices|studio0000000001'
  shoot $AP code $CODE host-device-phone -screen settings -scenario quiet -settingsTab 'devices|phone00000000003'
  shoot $AP code $CODE host-voice -screen settings -scenario quiet -settingsTab 'plugin:moss/voice'
  shoot $AP code $CODE new-session -screen newSession
  shoot $AP code $CODE new-session-largest -screen newSession -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE visual-reply -screen session -scenario visualReply
  if [ "$AP" = light ]; then shoot $AP code $CODE visual-reply-largest -screen session -scenario visualReply -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL; fi
  shoot $AP code $CODE visual-trip -screen session -scenario visualReply -scrollTo v2
  shoot $AP code $CODE under-composer-half -screen session -scenario visualReply -scrollTo v5 -scrollBy -600
  shoot $AP code $CODE colours-lines-picked -screen session -scenario cardColours -open c2 -scrollTo l2
  shoot $AP code $CODE delivery -screen session -scenario delivery -open c2
  shoot $AP code $CODE notices-row -screen sessions -scenario notices
  shoot $AP code $CODE notices -screen notices -scenario notices
  # MOSS Code's tab bar (the system's own: at most four session tabs and the search tab): four sessions; the list with it; a
  # session not on the bar (shown in the search tab); the open tabs with their agents; and the shard editor.
  shoot $AP code $CODE bar-four -screen session -open c2 -scenario tabBar
  shoot $AP code $CODE bar-home -screen sessions -scenario tabBar
  shoot $AP code $CODE bar-seven-scrolled -screen session -open m2 -scenario tabBarMany
  shoot $AP code $CODE bar-icons -screen barIcons -open c2 -scenario tabBar
  shoot $AP code $CODE bar-icons-largest -screen barIcons -open c2 -scenario tabBar -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE bar-edit -screen barEdit -scenario tabBarMany
  # The system's glass selection and the sessions sidebar: the selection on each of the tabs in turn; a session not on the bar
  # (in the search tab); the app opened plainly (on the latest session); the sidebar slid out over a session; no session at
  # all (the search tab's list); and a recording of the selection moving from tab to tab.
  shoot $AP code $CODE gate-bar-c1 -screen session -open c1 -scenario tabBar
  shoot $AP code $CODE gate-bar-c3 -screen session -open c3 -scenario tabBar
  shoot $AP code $CODE gate-bar-c4 -screen session -open c4 -scenario tabBar
  shoot $AP code $CODE gate-off-bar-m2 -screen session -open m2 -scenario tabBarMany
  shoot $AP code $CODE gate-opens-latest -scenario tabBar
  shoot $AP code $CODE gate-sidebar -screen session -open c2 -scenario tabBar -sidebar
  shoot $AP code $CODE gate-sidebar-largest -screen session -open c2 -scenario tabBar -sidebar -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE gate-empty -scenario empty
  shoot $AP code $CODE first-panel -screen sessions -scenario threeHosts
  shoot $AP code $CODE first-panel-scrolled -screen sessions -scenario tabBarMany -scrollTo m9
  shoot $AP code $CODE first-search -screen sessions -scenario tabBar -searchOpen
  record $AP code $CODE first-panel-recording 12 -screen session -open c1 -scenario threeHosts -cycleDrawer
  record $AP code $CODE gate-recording 16 -screen session -open c1 -scenario tabBar -cycleTabs
  # The composer's controls in MOSS Code: the model and effort label and the approval shield in the composer, the effort slider over
  # the blurred screen (the keyboard up), the model and effort sheet, the approval levels and the confirmation before fully automatic
  # (a mock). The sheet's three menus open are drawn by the UI test ComposerShapeUITests (a menu opens only on a touch).
  shoot $AP code $CODE controls-resting -screen session -open c2 -scenario composerControls
  shoot $AP code $CODE controls-resting-ask -screen session -open c3 -scenario composerControls
  shoot $AP code $CODE controls-resting-accept-edits -screen session -open c1 -scenario composerControls
  shoot $AP code $CODE controls-focused -screen session -open c2 -scenario composerControls -focus
  # MOSS Code's composer at rest (the bots' compact pill) and opened (its two rows).
  shoot $AP code $CODE composer-rest-draft -screen session -open c2 -scenario composerControls -draft "Save my changes"
  shoot $AP code $CODE composer-rest -screen session -open c2 -scenario composerControls
  shoot $AP code $CODE composer-open -screen session -open c2 -scenario composerControls -focus
  # Opened with text (the send button shows), with a file, the plus menu over the keyboard, the widest level's amber shield, and the
  # largest accessibility text size opened.
  shoot $AP code $CODE composer-open-text -screen session -open c2 -scenario composerControls -draft "Run the tests again" -focus
  shoot $AP code $CODE composer-open-file -screen session -open c2 -scenario composerControls -file -focus
  shoot $AP code $CODE composer-plus -screen session -open c2 -scenario composerControls -focus -picker
  shoot $AP code $CODE composer-automatic -screen session -open c2 -scenario composerControls -focus -controls automatic
  shoot $AP code $CODE composer-open-largest -screen session -open c2 -scenario composerControls -focus -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE controls-slider -screen session -open c2 -scenario composerControls -focus -controls slider
  shoot $AP code $CODE controls-model -screen session -open c2 -scenario composerControls -controls model
  shoot $AP code $CODE controls-permission -screen session -open c2 -scenario composerControls -controls permission
  shoot $AP code $CODE controls-confirm -screen session -open c2 -scenario composerControls -controls confirm
  shoot $AP code $CODE controls-largest -screen session -open c2 -scenario composerControls -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # The largest accessibility text size (AX5): the last answer is above the composer, which is above the bar.
  shoot $AP code $CODE bar-largest -screen session -open c2 -scenario tabBar -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS composer-largest -screen conversation -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # Names longer than their rows fade out at their ends: the lists, a bot's conversation, a session's, and Edit bar.
  title_pictures "$SIM" phone "$AP"
  if [ "$LABEL" = after ]; then character_pictures "$SIM" phone "$AP"; fi
  code_table_pictures "$SIM" phone "$AP"
  shoot $AP moss $MOSS names-home-largest -screen home -scenario longNames -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP moss $MOSS names-home -screen home -scenario longNames
  shoot $AP moss $MOSS names-conversation -screen conversation -scenario longNames -open longbot
  if [ "$LABEL" = after ]; then
    shoot $AP code $CODE arabic-title -screen session -scenario longNames -open ln-ar -scrollTop
    shoot $AP code $CODE arabic-title-largest -screen session -scenario longNames -open ln-ar -scrollTop -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  fi
  shoot $AP code $CODE names-sessions-largest -screen sessions -scenario longNames -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE names-sessions -screen sessions -scenario longNames
  shoot $AP code $CODE names-session -screen session -scenario longNames -open ln1
  shoot $AP code $CODE names-edit -screen barEdit -scenario longNames -open ln1
  # MOSS Code answers run the reading width with no bubble: a table and chart take it all, a small card is as wide as its content.
  shoot $AP code $CODE fullwidth-tip -screen session -scenario visualReply -scrollTo v4
  shoot $AP code $CODE fullwidth-choice -screen session -scenario visualReply -scrollTo v8
  # MOSS Code's reasoning rows: titled and done, done with no title, hidden, one still running (a title longer than its row);
  # then every row that opens, opened; both again at the largest text.
  shoot $AP code $CODE thinking-rows -screen session -open c1 -scenario thinking
  shoot $AP code $CODE thinking-open -screen session -open c1 -scenario thinking -thinkingOpen -scrollTop
  shoot $AP code $CODE thinking-largest -screen session -open c1 -scenario thinking -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE thinking-open-largest -screen session -open c1 -scenario thinking -thinkingOpen -scrollTop -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  # MOSS Code's quiet lines: a compaction, the model out of reach, background tasks that ended and a request tried again; then what can be opened,
  # opened; both again at the largest text.
  shoot $AP code $CODE quiet-lines -screen session -open c1 -scenario quietLines
  shoot $AP code $CODE quiet-lines-open -screen session -open c1 -scenario quietLines -quietOpen
  shoot $AP code $CODE quiet-lines-largest -screen session -open c1 -scenario quietLines -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE quiet-lines-open-largest -screen session -open c1 -scenario quietLines -quietOpen -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL
  shoot $AP code $CODE quiet-lines-ja -screen session -open c1 -scenario quietLines -moss.phone.language ja
  code_pictures "$AP" || picture_failure=1
done

# XCTest's press is synchronous. Sample it with simctl while the finger is held,
# only for explicitly requested simulator pictures and only on the new build.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *native-row* ]]; then
  xcrun simctl ui "$SIM" appearance light
  for scheme in MOSS MOSSCode; do
    prefix=moss; bid="$MOSS"
    if [ "$scheme" = MOSSCode ]; then prefix=code; bid="$CODE"; fi
    runner="$bid.uitests.xctrunner"
    # End the earlier simctl picture scenario before XCTest takes over the app.
    xcrun simctl terminate "$SIM" "$bid" 2>/dev/null || true
    xcodebuild test -project MOSSPhone.xcodeproj -scheme "$scheme" -destination "id=$SIM" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
      -parallel-testing-enabled NO "-only-testing:${scheme}UITests/PhoneTabRowUITests/testHoldTabLensForPicture" \
      > "$DD/row-hold-$prefix.log" 2>&1 &
    pid=$!
    for appearance in light dark; do
      while kill -0 "$pid" 2>/dev/null; do
        container="$(xcrun simctl get_app_container "$SIM" "$runner" data 2>/dev/null || true)"
        marker="$container/tmp/moss-native-row-hold-$appearance"
        if [ -n "$container" ] && [ -f "$marker" ]; then
          cp "$container/tmp/moss-native-rest-$appearance.png" "$OUT/$prefix-native-rest-$appearance.png" || picture_failure=1
          # Start independently of the still captures. On a busy runner
          # simctl can take the entire hold to return from a screenshot.
          if [[ "$PICTURES_ONLY" == *tab-motion* ]]; then
            clip="$OUT/$prefix-tab-motion-$appearance.mp4"
            (
              xcrun simctl io "$SIM" recordVideo --codec=h264 --force "$clip" >/dev/null 2>&1 &
              video_pid=$!
              while [ -f "$marker" ] && kill -0 "$pid" 2>/dev/null; do sleep 0.1; done
              kill -INT "$video_pid" 2>/dev/null || true
              wait "$video_pid" || true
              [ -s "$clip" ]
            ) &
            recorder=$!
          fi
          sleep 1.5
          if [ -f "$marker" ]; then
            xcrun simctl io "$SIM" screenshot --type=png "$OUT/$prefix-native-hold-$appearance.png" || picture_failure=1
            sleep 2
            if [ -f "$marker" ]; then
              xcrun simctl io "$SIM" screenshot --type=png "$OUT/$prefix-native-held-$appearance.png" || picture_failure=1
            fi
          fi
          if [[ "$PICTURES_ONLY" == *tab-motion* ]]; then
            wait "$recorder" || picture_failure=1
          fi
          break
        fi
        sleep 0.5
      done
      if [[ "$PICTURES_ONLY" == *tab-motion* ]] && [ ! -s "$OUT/$prefix-tab-motion-$appearance.mp4" ]; then
        echo "IW $prefix $appearance motion not captured"
        picture_failure=1
      fi
      if [ ! -s "$OUT/$prefix-native-hold-$appearance.png" ]; then
        echo "IW $prefix $appearance hold not captured"
        picture_failure=1
      fi
    done
    wait "$pid" || picture_failure=1
    grep -E "Test Case|error:|Executed [0-9]+ tests" "$DD/row-hold-$prefix.log" | tail -10
  done
fi

# Record the same real tap and interactive dismissal measured by the UI test.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *keyboard-motion* ]]; then
  xcrun simctl ui "$SIM" appearance light
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$SIM" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO -only-testing:MOSSUITests/KeyboardMotionUITests/testMessageAndComposerMoveTogether \
    > "$DD/keyboard-motion.log" 2>&1 &
  test_pid=$!
  while kill -0 "$test_pid" 2>/dev/null; do
    container="$(xcrun simctl get_app_container "$SIM" "$MOSS.uitests.xctrunner" data 2>/dev/null || true)"
    flag="$container/tmp/moss-keyboard-measurement"
    if [ -n "$container" ] && [ -f "$flag" ]; then
      xcrun simctl io "$SIM" recordVideo --codec=h264 --force "$OUT/moss-keyboard-motion-light.mp4" >/dev/null 2>&1 &
      video_pid=$!
      for i in $(seq 1 60); do
        [ -f "$flag" ] && kill -0 "$test_pid" 2>/dev/null || break
        sleep 1
      done
      kill -INT "$video_pid" 2>/dev/null || true
      wait "$video_pid" || true
      break
    fi
    sleep 0.5
  done
  wait "$test_pid" || echo "IW keyboard motion test failed"
  grep -E 'IW keyboard |IW frame |Test Case|error:' "$DD/keyboard-motion.log" | cut -c1-400
fi

# The bots of the side panel live, one is dragged to its place, and a hold opens its menu.
if [[ "${PICTURES_ONLY:-}" == *rail-order* ]]; then
  xcrun simctl ui "$SIM" appearance light
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$SIM" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO -only-testing:MOSSUITests/RailOrderUITests/testFilm \
    > "$DD/rail-order.log" 2>&1 &
  test_pid=$!
  while kill -0 "$test_pid" 2>/dev/null; do
    container="$(xcrun simctl get_app_container "$SIM" "$MOSS.uitests.xctrunner" data 2>/dev/null || true)"
    flag="$container/tmp/moss-rail-order"
    if [ -n "$container" ] && [ -f "$flag" ]; then
      xcrun simctl io "$SIM" recordVideo --codec=h264 --force "$OUT/moss-rail-order-light.mp4" >/dev/null 2>&1 &
      video_pid=$!
      for i in $(seq 1 60); do
        [ -f "$flag" ] && kill -0 "$test_pid" 2>/dev/null || break
        sleep 1
      done
      kill -INT "$video_pid" 2>/dev/null || true
      wait "$video_pid" || true
      break
    fi
    sleep 0.5
  done
  wait "$test_pid" || echo "IW rail order film test failed"
  grep -E 'Test Case|error:' "$DD/rail-order.log" | cut -c1-400
fi

# One simulator at a time: with two the runner's memory (7 GB) was full, and MOSS stood still for minutes while the system read its own code from the disk.
alone() {
  xcrun simctl shutdown "$1" 2>/dev/null || true
  xcrun simctl boot "$2" 2>/dev/null || true
  xcrun simctl bootstatus "$2" -b >/dev/null
}

if [ "$readable" != none ]; then
  devices=(phone)
  test_path=ReadablePictures/testConversation
  if [ "$readable" = all ]; then
    PAD="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")" || exit 1
    devices+=(pad)
    test_path=ReadablePictures
  fi
  for device in "${devices[@]}"; do
    if [ "$device" = pad ]; then
      alone "$SIM" "$PAD"
      target="$PAD"
    else
      target="$SIM"
    fi
    xcrun simctl ui "$target" appearance light || exit 1
    xcrun simctl status_bar "$target" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
    for S in MOSS MOSSCode; do
      if [ "$S" = MOSS ]; then bid="$MOSS"; prefix=moss; else bid="$CODE"; prefix=code; fi
      log="$DD/readable-$S-$device.log"
      xcrun simctl terminate "$target" "$bid" 2>/dev/null || true
      xcodebuild test -project MOSSPhone.xcodeproj -scheme "$S" -destination "id=$target" \
        -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
        -parallel-testing-enabled NO "-only-testing:${S}UITests/$test_path" > "$log" 2>&1 || picture_failure=1
      grep -E "Test Case|error:|Executed [0-9]+ tests|IW READ" "$log" | cut -c1-1200
      container="$(xcrun simctl get_app_container "$target" "$bid.uitests.xctrunner" data)" || { picture_failure=1; continue; }
      if [ "$S" = MOSS ]; then pages=(waiting); else pages=(steps command output); fi
      if [ "$readable" = all ]; then
        pages+=(settings library routines)
        if [ "$S" = MOSS ]; then pages+=(notifications); else pages+=(notices); fi
      fi
      for page in "${pages[@]}"; do
        cp "$container/tmp/readable-$page.png" "$OUT/$prefix-readable-$device-$page-largest.png" || picture_failure=1
      done
    done
  done
  if [ "$readable" = all ]; then alone "$PAD" "$SIM"; fi
fi

if [[ "${PICTURES_ONLY:-}" == *private-entry* || "${PICTURES_ONLY:-}" == *title-pad* || "${PICTURES_ONLY:-}" == *table-pad* || "${PICTURES_ONLY:-}" == *reply-read* || "${PICTURES_ONLY:-}" == *moss-character* ]]; then
  PAD="$(Scripts/pick-sim.sh "iPad Pro 11-inch (M5)" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")" || exit 1
  alone "$SIM" "$PAD"
  xcrun simctl status_bar "$PAD" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  xcrun simctl install "$PAD" "$PROD/MOSS.app" || exit 1
  xcrun simctl install "$PAD" "$PROD/MOSS Code.app" || exit 1
  for AP in light dark; do
    xcrun simctl ui "$PAD" appearance "$AP" || exit 1
    title_pictures "$PAD" pad "$AP"
    if [ "$LABEL" = after ]; then character_pictures "$PAD" pad "$AP"; fi
    code_table_pictures "$PAD" pad "$AP"
    reply_pictures "$PAD" -pad "$AP"
  done
  alone "$PAD" "$SIM"
fi

# A bot with a character on the smallest iPhone.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *moss-character* ]]; then
  SMALL="$(Scripts/pick-sim.sh smallest)" || exit 1
  alone "$SIM" "$SMALL"
  xcrun simctl status_bar "$SMALL" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  xcrun simctl install "$SMALL" "$PROD/MOSS.app" || exit 1
  for AP in light dark; do xcrun simctl ui "$SMALL" appearance "$AP" || exit 1; character_pictures "$SMALL" small "$AP"; done
  alone "$SMALL" "$SIM"
fi

# A routine's form on an iPad: a page starts it, and a service that isn't connected.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *routine-starts* ]]; then
  PAD="$(Scripts/pick-sim.sh "iPad Pro 11-inch (M5)" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")" || exit 1
  alone "$SIM" "$PAD"
  xcrun simctl status_bar "$PAD" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  xcrun simctl install "$PAD" "$PROD/MOSS.app" || exit 1
  for AP in light dark; do
    xcrun simctl ui "$PAD" appearance "$AP" || exit 1
    SIM="$PAD" shoot $AP moss $MOSS routine-starts-pad-page -screen conversation -scenario quiet -open alpha -settingsTab routine-new:page
    SIM="$PAD" shoot $AP moss $MOSS routine-starts-pad-unconnected -screen conversation -scenario quiet -open alpha -settingsTab routine-new:gmail
  done
  alone "$PAD" "$SIM"
fi

# MOSS on an iPad. The window and thread comparisons use the same picture case before and after.
thread_pictures='^moss-(wide-|tall-)thread$'
if { [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *wide-* ]]; } || [ "${PICTURES_ONLY:-}" = '^moss-wide-window$' ] || [ "${PICTURES_ONLY:-}" = "$thread_pictures" ]; then
  WIDE="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  alone "$SIM" "$WIDE"
  xcrun simctl status_bar "$WIDE" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  wide_test=MOSSUITests/WidePictures
  wide_args=()
  if [ "$PICTURES_ONLY" = "$thread_pictures" ]; then
    wide_test=MOSSUITests/WidePictures/testThreads
    wide_args+=("TARGETED_DEVICE_FAMILY=1,2")
    if [ "$LABEL" = after ]; then wide_args+=("-only-testing:MOSSUITests/ReplyThreadUITests/testOnlyTheThreadAndItsComposerAreReachable"); fi
    xcrun simctl ui "$WIDE" appearance light
  fi
  if [ "$PICTURES_ONLY" = '^moss-wide-window$' ]; then wide_test=MOSSUITests/WindowPictures; wide_args+=("TARGETED_DEVICE_FAMILY=1,2"); fi
  if [ "$PICTURES_ONLY" = '^moss-(wide-)?provider-words' ]; then wide_test="$wide_test/testProviderWords"; fi
  if [[ "$PICTURES_ONLY" == *wide-formulas* ]]; then wide_test="$wide_test/testFormulas"; fi
  if [ "$PICTURES_ONLY" = '^moss-wide-say-' ]; then wide_test=MOSSUITests/SayingUITests; wide_args+=("TARGETED_DEVICE_FAMILY=1,2"); fi
  if [ "$PICTURES_ONLY" = '^moss-(wide-)?warnings' ]; then wide_test="$wide_test/testWarnings"; fi
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$WIDE" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO "-only-testing:$wide_test" ${wide_args[@]+"${wide_args[@]}"} > "$DD/wide.log" 2>&1 || { picture_failure=1; echo "@@FAIL wide pictures"; tail -40 "$DD/wide.log" | cut -c1-400; }
  grep -E "Test Case|error:" "$DD/wide.log" | cut -c1-300 | tail -20
  right_device "$DD/wide.log" iPad
  container="$(xcrun simctl get_app_container "$WIDE" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-wide-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL wide copy"; }
  alone "$WIDE" "$SIM"
fi

# Print every PNG that isn't in the log yet, in the format decode-pictures.py reads. (A long part prints its own as it goes: a job stopped at its limit keeps them.)
N=0; PRINTED=" "
print_new() {
  local F NAME
  for F in "$OUT"/*.png "$OUT"/*.mp4; do
    [ -f "$F" ] || continue
    NAME="$(basename "$F")"
    case "$PRINTED" in *" $NAME "*) continue ;; esac
    echo "@@BEGIN $LABEL $NAME $(stat -f%z "$F") $(shasum -a 256 "$F" | cut -d' ' -f1)"
    base64 -i "$F" | fold -w 200 | sed 's/^/@@D /'
    echo "@@END $NAME"
    N=$((N+1)); PRINTED="$PRINTED$NAME "
  done
}

# Hold each end of the fan for a picture. Record the actual slide to Search on the phone.
if [ "$LABEL" = after ] && [ "${PICTURES_ONLY:-}" = '^moss-fan-' ]; then
  TABLET="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")" || exit 1
  for on in "iphone:$SIM" "ipad:$TABLET"; do
    device="${on%%:*}"; udid="${on#*:}"
    if [ "$device" = ipad ]; then alone "$SIM" "$TABLET"; fi
    xcrun simctl ui "$udid" appearance light
    # Show the mark at rest as well. Launch the fake host before XCTest requests its first accessibility tree.
    xcrun simctl install "$udid" "$PROD/MOSS.app" || exit 1
    ( SIM="$udid"; shoot light moss "$MOSS" "fan-$device-closed" )
    [ -s "$OUT/moss-fan-$device-closed-light.png" ] || picture_failure=1
    xcrun simctl terminate "$udid" "$MOSS" || exit 1
    log="$DD/fan-$device.log"
    TEST_RUNNER_MOSS_FAN_DEVICE="$device" xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$udid" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO -only-testing:MOSSUITests/ScreenFanUITests > "$log" 2>&1 &
    test_pid=$!
    container=""
    while [ "$device" = iphone ] && kill -0 "$test_pid" 2>/dev/null; do
      if [ -z "$container" ] || [ ! -d "$container" ]; then
        container="$(xcrun simctl get_app_container "$udid" "$MOSS.uitests.xctrunner" data 2>/dev/null || true)"
      fi
      if [ -n "$container" ] && [ -f "$container/tmp/fan-film" ]; then
        xcrun simctl io "$udid" recordVideo --codec=h264 --force "$OUT/moss-fan-slide.mp4" >/dev/null 2>&1 &
        video_pid=$!
        while [ -f "$container/tmp/fan-film" ] && kill -0 "$test_pid" 2>/dev/null; do sleep 0.5; done
        kill -INT "$video_pid" 2>/dev/null || true
        wait "$video_pid" || true
        break
      fi
      sleep 0.5
    done
    wait "$test_pid" || picture_failure=1
    grep -E 'Test Case|error:|Executed' "$log" | cut -c1-500 | tail -30
    container="$(xcrun simctl get_app_container "$udid" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-fan-"$device"-*.png "$OUT/" || picture_failure=1
    # XCTest can return the panel's native portrait pixels even after a turn to landscapeLeft.
    for image in "$OUT"/moss-fan-"$device"-side-*.png; do
      [ -f "$image" ] || continue
      if sips -g pixelWidth -g pixelHeight "$image" | awk '/pixelWidth:/ {w=$2} /pixelHeight:/ {h=$2} END {exit !(h>w)}'; then
        sips -r 270 "$image" >/dev/null || picture_failure=1
      fi
    done
    print_new
  done
  alone "$TABLET" "$SIM"
fi

# A computer's screen in both apps (UITests/Shared/RemoteScreenUITests.swift): on the phone, on the largest one, whose width is a tablet's to iOS once it is
# turned (there also the turning itself), and on an iPad.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *remote-screen* ]]; then
  xcrun simctl ui "$SIM" appearance light
  BIG="$(Scripts/pick-sim.sh "iPhone 17 Pro Max")"
  TABLET="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  before="$SIM"
  for on in "iphone:$SIM" "promax:$BIG" "ipad:$TABLET"; do
    device="${on%%:*}"; udid="${on#*:}"
    if ! echo "remote-screen-$device" | grep -Eq "${PICTURES_ONLY}"; then continue; fi
    [ "$udid" = "$before" ] || { alone "$before" "$udid"; before="$udid"; }
    xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
    for S in MOSS MOSSCode; do
      log="$DD/remote-screen-$device-$S.log"
      only=("-only-testing:${S}UITests/RemoteScreenUITests/testPictures")
      # What is another thing there: the turning on the widest phone, the touches on a tablet.
      case "$device" in
        promax) only+=("-only-testing:${S}UITests/RemoteScreenUITests/testItTurnsWithTheHandAndByItsButtonAndComesBackUpright") ;;
        ipad) only+=("-only-testing:${S}UITests/RemoteScreenUITests/testItOpensFromSettingsAsAPageOfItsOwn" "-only-testing:${S}UITests/RemoteScreenUITests/testTrackpadTouchesDoWhatTheLineSays") ;;
      esac
      TEST_RUNNER_MOSS_SCREEN_PICTURES=1 TEST_RUNNER_MOSS_SCREEN_DEVICE="$device" xcodebuild test -project MOSSPhone.xcodeproj -scheme "$S" -destination "id=$udid" \
        -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO "${only[@]}" > "$log" 2>&1 \
        || { picture_failure=1; echo "@@FAIL $S's screen on $device"; }
      grep -E "Test Case|error:|Executed|^REMOTE " "$log" | cut -c1-600 | tail -40
      if [ "$device" = ipad ]; then right_device "$log" iPad; else right_device "$log" iPhone; fi
      bundle="$MOSS"; [ "$S" = MOSS ] || bundle="$CODE"
      container="$(xcrun simctl get_app_container "$udid" "$bundle.uitests.xctrunner" data)" && cp "$container"/tmp/*-remote-screen-"$device"-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL $S's screen on $device: no pictures"; }
      print_new
    done
  done
  [ "$before" = "$SIM" ] || alone "$before" "$SIM"
fi

if [ "${PICTURES_ONLY:-}" = '^moss-media-' ]; then
  TABLET="$(Scripts/pick-sim.sh "iPad Pro 11-inch (M5)" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  for device in iphone ipad; do
    udid="$SIM"
    if [ "$device" = ipad ]; then udid="$TABLET"; alone "$SIM" "$udid"; fi
    xcrun simctl ui "$udid" appearance light
    xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
    log="$DD/media-$device.log"
    TEST_RUNNER_MOSS_MEDIA_PICTURES="$LABEL" xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$udid" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO \
      -only-testing:MOSSUITests/MediaUITests > "$log" 2>&1 || { picture_failure=1; echo "@@FAIL media on $device"; }
    grep -E "Test Case|error:|Executed" "$log" | cut -c1-500 | tail -40
    container="$(xcrun simctl get_app_container "$udid" "$MOSS.uitests.xctrunner" data)" || { picture_failure=1; continue; }
    cp "$container"/tmp/moss-media-"$device"-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL missing media pictures"; }
    print_new
  done
  alone "$TABLET" "$SIM"
fi

# Exercise the real call controls with the fake's silent device, including the largest Dynamic Type.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *bot-voice-live* ]]; then
  TABLET="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  for device in iphone ipad; do
    udid="$SIM"
    if [ "$device" = ipad ]; then udid="$TABLET"; alone "$SIM" "$udid"; fi
    xcrun simctl ui "$udid" appearance light
    xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
    log="$DD/bot-voice-$device.log"
    TEST_RUNNER_MOSS_VOICE_PICTURES="$device" xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$udid" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO \
      -only-testing:MOSSUITests/BotVoiceUITests/testLiveBotCallShowsEndAndCanMute > "$log" 2>&1 || { picture_failure=1; echo "@@FAIL voice on $device"; }
    grep -E "Test Case|error:|Executed" "$log" | cut -c1-600 | tail -40
    container="$(xcrun simctl get_app_container "$udid" "$MOSS.uitests.xctrunner" data)" || { picture_failure=1; continue; }
    for name in moss-bot-voice-"$device"-{connected,muted}-{normal,largest}-{light,dark}.png; do
      cp "$container/tmp/$name" "$OUT/" || { picture_failure=1; echo "@@FAIL missing $name"; }
    done
    print_new
  done
  alone "$TABLET" "$SIM"
fi

# A bot's Screen page, and its screen taken over (UITests/MOSS/BotScreenUITests.swift), on the phone and on an iPad.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *bot-screen* ]]; then
  xcrun simctl ui "$SIM" appearance light
  TABLET="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  before="$SIM"
  for on in "iphone:$SIM" "ipad:$TABLET"; do
    device="${on%%:*}"; udid="${on#*:}"
    [ "$udid" = "$before" ] || { alone "$before" "$udid"; before="$udid"; }
    xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
    log="$DD/bot-screen-$device.log"
    TEST_RUNNER_MOSS_SCREEN_PICTURES=1 TEST_RUNNER_MOSS_SCREEN_DEVICE="$device" xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$udid" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO -only-testing:MOSSUITests/BotScreenUITests > "$log" 2>&1 \
      || { picture_failure=1; echo "@@FAIL a bot's screen on $device"; }
    grep -E "Test Case|error:|Executed" "$log" | cut -c1-600 | tail -40
    container="$(xcrun simctl get_app_container "$udid" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-bot-screen-"$device"-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL a bot's screen on $device: no pictures"; }
  done
  [ "$before" = "$SIM" ] || alone "$before" "$SIM"
fi

# What moves when a question is answered, and the thinking bubble closing round a computer's first picture (UITests/MOSS/AnsweredQuestionUITests.swift): filmed on the phone and on
# an iPad while the test says so, with a picture of the bubble and of the message in its place.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *answer-film* ]]; then
  TABLET="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  before="$SIM"
  for on in "iphone:$SIM" "ipad:$TABLET"; do
    device="${on%%:*}"; udid="${on#*:}"
    [ "$udid" = "$before" ] || { alone "$before" "$udid"; before="$udid"; }
    xcrun simctl ui "$udid" appearance light
    log="$DD/answer-film-$device.log"
    TEST_RUNNER_MOSS_ANSWER_FILMS=1 TEST_RUNNER_MOSS_ANSWER_DEVICE="$device" xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$udid" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO -only-testing:MOSSUITests/AnsweredQuestionUITests/testFilms > "$log" 2>&1 &
    test_pid=$!
    while kill -0 "$test_pid" 2>/dev/null; do
      container="$(xcrun simctl get_app_container "$udid" "$MOSS.uitests.xctrunner" data 2>/dev/null || true)"; flag="$container/tmp/answer-film"
      if [ -n "$container" ] && [ -f "$flag" ]; then
        name="$(tr -cd 'a-z-' < "$flag")"
        xcrun simctl io "$udid" recordVideo --codec=h264 --force "$OUT/moss-answer-film-$name.mp4" >/dev/null 2>&1 &
        video_pid=$!
        for i in $(seq 1 240); do [ -f "$flag" ] && kill -0 "$test_pid" 2>/dev/null || break; sleep 0.25; done
        kill -INT "$video_pid" 2>/dev/null || true
        wait "$video_pid" || true
        # A third of its size: a film goes into the log whole.
        small="$DD/answer-film-$name.mp4"
        avconvert --preset Preset960x540 --source "$OUT/moss-answer-film-$name.mp4" --output "$small" --replace >/dev/null 2>&1 && [ -s "$small" ] && mv "$small" "$OUT/moss-answer-film-$name.mp4"
        [ -s "$OUT/moss-answer-film-$name.mp4" ] || { picture_failure=1; echo "@@FAIL the film $name"; }
      fi
      sleep 0.3
    done
    wait "$test_pid" || { picture_failure=1; echo "@@FAIL the answers' films on $device"; }
    grep -E "Test Case|error:|Executed" "$log" | cut -c1-600 | tail -20
    container="$(xcrun simctl get_app_container "$udid" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-answer-"$device"-*.png "$OUT/" || picture_failure=1
    print_new
  done
  [ "$before" = "$SIM" ] || alone "$before" "$SIM"
fi

# The screen of a computer in use (UITests/Shared/ComputerCardUITests.swift), in both apps, on the phone and on an iPad.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *computer-card* ]]; then
  xcrun simctl ui "$SIM" appearance light
  TABLET="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  before="$SIM"
  for on in "iphone:$SIM" "ipad:$TABLET"; do
    device="${on%%:*}"; udid="${on#*:}"
    [ "$udid" = "$before" ] || { alone "$before" "$udid"; before="$udid"; }
    xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
    for one in "MOSS:$MOSS" "MOSSCode:$CODE"; do
      scheme="${one%%:*}"; log="$DD/computer-card-$device-$scheme.log"
      TEST_RUNNER_MOSS_CARD_PICTURES=1 TEST_RUNNER_MOSS_CARD_DEVICE="$device" xcodebuild test -project MOSSPhone.xcodeproj -scheme "$scheme" -destination "id=$udid" \
        -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO -only-testing:"${scheme}UITests/ComputerCardUITests" > "$log" 2>&1 \
        || { picture_failure=1; echo "@@FAIL the computer card, $scheme on $device"; }
      grep -E "Test Case|error:|Executed" "$log" | cut -c1-600 | tail -40
      container="$(xcrun simctl get_app_container "$udid" "${one#*:}.uitests.xctrunner" data)" && cp "$container"/tmp/moss-computer-card-*-"$device"-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL the computer card, $scheme on $device: no pictures"; }
    done
  done
  [ "$before" = "$SIM" ] || alone "$before" "$SIM"
fi

# The photos in the keyboard's place (UITests/Shared/PhotoKeysUITests.swift), in both apps, on the phone and on the smallest iPhone. One of them alone, or the
# largest iPhone: photo-keys-iphone, photo-keys-smallest, photo-keys-largest (two in one go can reach the job's limit on a busy Mac).
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *photo-keys* ]]; then
  xcrun simctl ui "$SIM" appearance light
  phones=()
  [[ "$PICTURES_ONLY" == *photo-keys-smallest* || "$PICTURES_ONLY" == *photo-keys-largest* ]] || phones+=("iphone:$SIM")
  [[ "$PICTURES_ONLY" == *photo-keys-iphone* || "$PICTURES_ONLY" == *photo-keys-largest* ]] || phones+=("smallest:$(Scripts/pick-sim.sh smallest)")
  [[ "$PICTURES_ONLY" != *photo-keys-largest* ]] || phones+=("largest:$(Scripts/pick-sim.sh "iPhone 17 Pro Max")")
  before="$SIM"
  for on in "${phones[@]}"; do
    device="${on%%:*}"; udid="${on#*:}"
    [ "$udid" = "$before" ] || { print_new; alone "$before" "$udid"; before="$udid"; }
    xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
    for one in "MOSS:$MOSS" "MOSSCode:$CODE"; do
      scheme="${one%%:*}"; log="$DD/photo-keys-$device-$scheme.log"
      TEST_RUNNER_MOSS_PHOTO_PICTURES=1 TEST_RUNNER_MOSS_PHOTO_DEVICE="$device" xcodebuild test -project MOSSPhone.xcodeproj -scheme "$scheme" -destination "id=$udid" \
        -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO -parallel-testing-enabled NO -only-testing:"${scheme}UITests/PhotoKeysUITests/testPictures" > "$log" 2>&1 \
        || { picture_failure=1; echo "@@FAIL the photos, $scheme on $device"; }
      grep -E "Test Case|error:|Executed" "$log" | cut -c1-600 | tail -40
      container="$(xcrun simctl get_app_container "$udid" "${one#*:}.uitests.xctrunner" data)" && cp "$container"/tmp/*-photo-keys-"$device"-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL the photos, $scheme on $device: no pictures"; }
    done
  done
  [ "$before" = "$SIM" ] || alone "$before" "$SIM"
fi

# MOSS Code on an iPad (the same way).
if [[ "${PICTURES_ONLY:-}" == *code-ipad-ring* ]] || { [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *code-ipad-* ]]; }; then
  PAD="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  # (What the iPhone drew is in the log before the iPad begins: a job stopped at its limit keeps it.)
  print_new
  alone "$SIM" "$PAD"
  # Only those asked for by name: the whole set takes half an hour.
  pad_tests=()
  [[ "$PICTURES_ONLY" == *code-ipad-agents* ]] && pad_tests+=("-only-testing:MOSSCodeUITests/CodePadPictures/testAgents" "-only-testing:MOSSCodeUITests/CodePadPictures/testAgentSummary")
  [[ "$PICTURES_ONLY" == *code-ipad-usage* ]] && pad_tests+=("-only-testing:MOSSCodeUITests/CodePadPictures/testUsage")
  [[ "$PICTURES_ONLY" == *code-ipad-ring* ]] && pad_tests+=("-only-testing:MOSSCodeUITests/CodePadPictures/testPlanRing")
  [[ "$PICTURES_ONLY" == *code-ipad-panels* ]] && pad_tests+=("-only-testing:MOSSCodeUITests/CodePadPictures/testPanelsBesideTheChat" "-only-testing:MOSSCodeUITests/CodePadPictures/testSpeakingGoesOnBesideThePanel")
  [[ "$PICTURES_ONLY" == *code-ipad-window* ]] && pad_tests+=("-only-testing:MOSSCodeUITests/CodePadPictures/testWindowOfASession")
  # The page's size alone, or everything of that class.
  if [[ "$PICTURES_ONLY" == *code-ipad-rest-page* ]]; then pad_tests+=("-only-testing:MOSSCodeUITests/CodeRestUITests/testAPageIsShownAsAPhones" "-only-testing:MOSSCodeUITests/CodeRestUITests/testASessionIsRenamed")
  elif [[ "$PICTURES_ONLY" == *code-ipad-rest* ]]; then pad_tests+=("-only-testing:MOSSCodeUITests/CodeRestUITests"); fi
  [ "${#pad_tests[@]}" -gt 0 ] || pad_tests=("-only-testing:MOSSCodeUITests/CodePadPictures")
  xcrun simctl status_bar "$PAD" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSSCode -destination "id=$PAD" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO "${pad_tests[@]}" > "$DD/code-ipad.log" 2>&1 || { picture_failure=1; echo "@@FAIL MOSS Code's iPad pictures"; tail -40 "$DD/code-ipad.log" | cut -c1-400; }
  grep -E "Test Case|error:" "$DD/code-ipad.log" | cut -c1-300 | tail -20
  grep -E "swift:[0-9]+: error:" "$DD/code-ipad.log" | cut -c1-400
  right_device "$DD/code-ipad.log" iPad
  container="$(xcrun simctl get_app_container "$PAD" "$CODE.uitests.xctrunner" data)" && cp "$container"/tmp/code-ipad-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL MOSS Code's iPad copy"; }
  alone "$PAD" "$SIM"
fi

if { [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *tall-* ]]; } || [ "${PICTURES_ONLY:-}" = "$thread_pictures" ]; then
  # (The simulator is left dark by what was drawn before; the test asks only for dark.)
  xcrun simctl ui "$SIM" appearance light
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$SIM" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO -only-testing:MOSSUITests/WidePictures/testThreads > "$DD/tall.log" 2>&1 || { picture_failure=1; echo "@@FAIL tall pictures"; tail -40 "$DD/tall.log" | cut -c1-400; }
  grep -E "Test Case|error:" "$DD/tall.log" | cut -c1-300 | tail -20
  container="$(xcrun simctl get_app_container "$SIM" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-tall-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL tall copy"; }
fi

# The MOSS Code block pressed: without that app a note says so, with it that app comes to the front.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *look-blocks* ]]; then
  xcrun simctl ui "$SIM" appearance light
  for part in Missing There; do
    if [ $part = Missing ]; then xcrun simctl uninstall "$SIM" "$CODE"; else xcrun simctl install "$SIM" "$PROD/MOSS Code.app"; fi
    TEST_RUNNER_MOSS_CODE=$part xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$SIM" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
      -parallel-testing-enabled NO "-only-testing:MOSSUITests/WidePictures/testMossCode$part" > "$DD/code-block.log" 2>&1 || { picture_failure=1; echo "@@FAIL MOSS Code block $part"; tail -40 "$DD/code-block.log" | cut -c1-400; }
    grep -E "Test Case|error:|IW " "$DD/code-block.log" | cut -c1-300 | tail -20
    container="$(xcrun simctl get_app_container "$SIM" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-tall-code-block*.png "$OUT/" || { picture_failure=1; echo "@@FAIL MOSS Code block copy"; }
  done
fi

# The bot's name before its face, measured on the iPad; and on both devices over the person's own long messages, as it was before too (there the numbers are
# what is asked for: a name that didn't read is the reason to look).
if [[ "${PICTURES_ONLY:-}" == *pad-name* ]]; then
  WIDE="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  own=-only-testing:MOSSUITests/NameContrastUITests/testOverThePersonsOwnLongMessages
  for on in "$SIM" "$WIDE"; do
    if [ "$on" = "$WIDE" ]; then alone "$SIM" "$WIDE"; echo "IW NAME on the iPad, $LABEL"; else echo "IW NAME on the iPhone, $LABEL"; fi
    xcrun simctl ui "$on" appearance light
    rows=("$own"); if [ "$LABEL" = after ] && [ "$on" = "$WIDE" ]; then rows+=(-only-testing:MOSSUITests/NameContrastUITests/testOnTheIPad); fi
    xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$on" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
      -parallel-testing-enabled NO "${rows[@]}" > "$DD/pad-name.log" 2>&1 || { echo "@@FAIL the name, $LABEL"; if [ "$LABEL" = after ]; then picture_failure=1; tail -40 "$DD/pad-name.log" | cut -c1-400; fi; }
    grep -E "Test Case|error:|IW |^@@" "$DD/pad-name.log"
    if [ "$on" = "$WIDE" ]; then right_device "$DD/pad-name.log" iPad; else right_device "$DD/pad-name.log" iPhone; fi
  done
  alone "$WIDE" "$SIM"
fi

# The same in the iPad's right sidebar, on its side and upright.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *pad-code-row* ]]; then
  WIDE="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  alone "$SIM" "$WIDE"
  xcrun simctl status_bar "$WIDE" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  for part in Missing There; do
    if [ $part = Missing ]; then xcrun simctl uninstall "$WIDE" "$CODE" 2>/dev/null || true; else xcrun simctl install "$WIDE" "$PROD/MOSS Code.app" || picture_failure=1; fi
    TEST_RUNNER_MOSS_CODE=$part xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$WIDE" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
      -parallel-testing-enabled NO "-only-testing:MOSSUITests/WidePictures/testMossCodePad$part" > "$DD/code-row.log" 2>&1 || { picture_failure=1; echo "@@FAIL MOSS Code row $part"; tail -40 "$DD/code-row.log" | cut -c1-400; }
    grep -E "Test Case|error:|IW " "$DD/code-row.log" | cut -c1-300 | tail -20
    container="$(xcrun simctl get_app_container "$WIDE" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-wide-code-row*.png "$OUT/" || { picture_failure=1; echo "@@FAIL MOSS Code row copy"; }
  done
  alone "$WIDE" "$SIM"
fi

# A film that was swiped to from a photo of the library: that needs a finger.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *photo-swipe* ]]; then
  xcrun simctl ui "$SIM" appearance light
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$SIM" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO -only-testing:MOSSUITests/WidePictures/testSwipe > "$DD/swipe.log" 2>&1 || { picture_failure=1; echo "@@FAIL swipe pictures"; tail -40 "$DD/swipe.log" | cut -c1-400; }
  grep -E "Test Case|error:" "$DD/swipe.log" | cut -c1-300 | tail -20
  container="$(xcrun simctl get_app_container "$SIM" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-*-swiped*.png "$OUT/" || { picture_failure=1; echo "@@FAIL swipe copy"; }
fi

# The pictures of one message in their row, on an iPhone and on an iPad.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *photo-row* ]]; then
  PAD="$(Scripts/pick-sim.sh "${PICTURES_IPAD:-iPad Pro 11-inch (M5)}" || Scripts/pick-sim.sh "iPad Pro 11-inch (M4)")"
  for on in "$SIM" "$PAD"; do
    if [ "$on" = "$PAD" ]; then alone "$SIM" "$PAD"; xcrun simctl status_bar "$PAD" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 || true; fi
    xcrun simctl ui "$on" appearance light
    xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$on" \
      -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
      -parallel-testing-enabled NO -only-testing:MOSSUITests/WidePictures/testPhotoRow > "$DD/photo-row.log" 2>&1 || { picture_failure=1; echo "@@FAIL photo row pictures"; tail -40 "$DD/photo-row.log" | cut -c1-400; }
    grep -E "Test Case|error:" "$DD/photo-row.log" | cut -c1-300 | tail -20
    container="$(xcrun simctl get_app_container "$on" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-*-photo-row-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL photo row copy"; }
  done
  alone "$PAD" "$SIM"
fi

# A report in several bubbles with one of them held, and the thread a reply to it opens: both need a finger.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *report-held* ]]; then
  xcrun simctl ui "$SIM" appearance light
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$SIM" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO -only-testing:MOSSUITests/WidePictures/testReport > "$DD/report.log" 2>&1 || { picture_failure=1; echo "@@FAIL report pictures"; tail -40 "$DD/report.log" | cut -c1-400; }
  grep -E "Test Case|error:" "$DD/report.log" | cut -c1-300 | tail -20
  container="$(xcrun simctl get_app_container "$SIM" "$MOSS.uitests.xctrunner" data)" && cp "$container"/tmp/moss-*-report-*.png "$OUT/" || { picture_failure=1; echo "@@FAIL report copy"; }
fi

# Inspect the actual installed primary as well as the two Appearance screens.
if [ "$LABEL" = after ] && [[ "${PICTURES_ONLY:-}" == *moss-icon* ]]; then
  python3 -B Scripts/test_release_icon.py "$PROD/MOSS.app" || picture_failure=1
  xcrun simctl ui "$SIM" appearance light
  xcodebuild test -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=$SIM" \
    -derivedDataPath "$DD" -clonedSourcePackagesDirPath "$DD-spm" -skipMacroValidation CODE_SIGNING_ALLOWED=NO \
    -parallel-testing-enabled NO -only-testing:MOSSUITests/AppIconPictures/testReleaseIconOnHomeScreen \
    > "$DD/icon-home.log" 2>&1 || picture_failure=1
  grep -E "Test Case|error:" "$DD/icon-home.log" | tail -10
  container="$(xcrun simctl get_app_container "$SIM" "$MOSS.uitests.xctrunner" data)"
  cp "$container/tmp/moss-icon-home.png" "$OUT/moss-icon-home.png" || picture_failure=1
fi

# A connector's page, drawn and used by touch.
if [ -x Scripts/connector-page-pictures.sh ] && [[ "${PICTURES_ONLY:-}" == *connector-page* ]]; then Scripts/connector-page-pictures.sh "$SIM" "$DD" "$OUT" || picture_failure=1; fi

print_new
echo "@@MANIFEST $LABEL $N pictures"
echo "@@DONE"
exit "$picture_failure"
