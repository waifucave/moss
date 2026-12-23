#!/bin/bash
# What macOS lets moss-voice do on a hosted runner, one `[voice] row=value` line each: which languages it writes down, whether a model has to come first,
# what it hears in a sentence the Mac itself says, how long that takes, and whether macOS wants a permission for it. No microphone is opened; the sentence is this
# script's own. Run on a runner only: it has macOS fetch a language's model.
set -u
cd "$(dirname "$0")/.."
T=$(mktemp -d)
say() { echo "[voice] $1"; }
say "macos=$(sw_vers -productVersion) xcode=$(xcodebuild -version | sed -n 1p)"
# Built as the release builds it: from the plugin's own build file.
rm -rf bin
bun -e 'const { stagePluginArtifacts } = await import("../../../../scripts/release/plugin-staging.ts"); const r = await stagePluginArtifacts(process.cwd(), "darwin-arm64"); console.log("[voice] built_by_the_release=" + JSON.stringify(r));' || exit 1
V="$PWD/bin/moss-voice"
say "ready_at_first=$("$V" ready --language en-US | cut -c1-600)"
s=$(date +%s); say "install=$("$V" install --language en-US | cut -c1-600)"; say "install_seconds=$(($(date +%s) - s))"
words="Please rename the function and run the tests again. The build takes four minutes."
echo "$words" | "$V" speak --language en-US > "$T/said.pcm"; say "speak_exit=$? speak_bytes=$(stat -f %z "$T/said.pcm")"
echo "$words $words $words" | "$V" speak --language en-US | head -c 100 > /dev/null; say "speak_stopped_midway_exit=${PIPESTATUS[1]}"
# The listener takes 16 kHz: the sentence said by the Mac's own `say`.
say_file() { /usr/bin/say -o "$T/$1.wav" --data-format=LEI16@16000 --file-format=WAVE "$2" && tail -c +4097 "$T/$1.wav" > "$T/$1.pcm"; }
say_file a "$words"
for i in 1 2; do
  s=$(perl -MTime::HiRes=time -e 'print time'); r=$("$V" listen --language en-US < "$T/a.pcm"); e=$(perl -MTime::HiRes=time -e 'print time')
  say "listen_$i=$r seconds=$(perl -e "printf '%.2f', $e - $s")"
done
head -c 64000 /dev/zero > "$T/quiet.pcm"; say "listen_to_nothing=$("$V" listen --language en-US < "$T/quiet.pcm")"
say "listen_without_a_model=$("$V" listen --language de-DE < "$T/a.pcm")"
# The same as an app of its own that macOS has never seen, started by Launch Services: nothing it may do comes from the runner's shell.
for usage in without with; do
  A="$T/Voice $usage.app"; mkdir -p "$A/Contents/MacOS"
  cat > "$A/Contents/MacOS/run" <<S
#!/bin/bash
"\$(dirname "\$0")/moss-voice" install --language en-US > /dev/null 2>&1
"\$(dirname "\$0")/moss-voice" listen --language en-US < "$T/a.pcm" > "$T/app-$usage.txt" 2>&1
echo "exit \$?" >> "$T/app-$usage.txt"
S
  chmod +x "$A/Contents/MacOS/run"; cp "$V" "$A/Contents/MacOS/moss-voice"
  k=""; [ "$usage" = with ] && k="<key>NSSpeechRecognitionUsageDescription</key><string>Writes down what you say.</string>"
  echo "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>com.waifucave.moss.voiceprobe.$usage</string><key>CFBundleExecutable</key><string>run</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/>$k</dict></plist>" > "$A/Contents/Info.plist"
  codesign --force --deep -s - "$A" 2>/dev/null
  /usr/bin/open -g -n "$A"
  for _ in $(seq 1 40); do grep -q '^exit' "$T/app-$usage.txt" 2>/dev/null && break; sleep 1; done
  say "as_an_app_${usage}_a_usage_line=$(tr '\n' ' ' < "$T/app-$usage.txt" 2>/dev/null)"
done
say "speech_allowed_before_on_this_runner=$(sqlite3 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "select count(*) from access where service='kTCCServiceSpeechRecognition'" 2>&1 | head -1)"
say "asked_macos_for_speech=$(log show --last 10m --style compact --predicate 'process == "tccd" AND eventMessage CONTAINS "kTCCServiceSpeechRecognition"' 2>/dev/null | grep -c kTCCServiceSpeechRecognition)"
say "asked_macos_for_the_microphone=$(log show --last 10m --style compact --predicate 'process == "tccd" AND eventMessage CONTAINS "kTCCServiceMicrophone"' 2>/dev/null | grep -c voiceprobe)"
# The plugin's own host half and its program inside the fence the engine puts around them: no network, none of the person's folders.
# Under a name of its own macOS has never met, so that the model's first fetch happens in there too, as at a person's first press.
codesign --force -s - -i "com.waifucave.moss.voiceprobe.first$RANDOM" bin/moss-voice || exit 1
bun test/fenced.proof.ts "$T/a.pcm" || exit 1
say done
