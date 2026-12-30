#!/bin/bash
# The simulator beside the engine (.github/workflows/ios-engine.yml). CI only.
#
#   engine-sim.sh begin   starts it in the background, first thing in a job, so that much of its first start is over when the engine starts
#   engine-sim.sh ready   waits for that, then for a calm Mac (six minutes at most), and says how it went
#   engine-sim.sh died    after a failure: whether it went down by itself, and then what the Mac wrote of it
#
# A new simulator's first start fills the runner's 7 GB. When it then draws all of iOS's wallpapers (some minutes after every start, a second one's too:
# shutting it down and starting it again only has them drawn again) 2.4 GB more can't be moved out of memory, the Mac swaps, and the engine stood still for
# 14 to 88 s with next to no processor time, in the midst of a test (runs 52493862838 to 52522975247). None of these tests looks at the home screen: the
# wallpapers' service and the widgets' are unloaded for this boot, as the push service is (it logs thousands of failed connections a second on a runner, and
# no app registers for push on a simulator).
#
# With those services on, four Macs needed 330 s and more to come to rest, and with the widgets' on the engine still stood for up to 22 s. Without both the load, 360 to 570 when they are unloaded, was under 150 after two and a half to
# four minutes on each of eight Macs (run 52537599008). Before that a program of WebKit's, which every new tab of the phone's browser starts and which needs
# a second of processor time, now and then waited 25 to 50 s for it, longer than the 30 s a bot's step has.
set -uo pipefail
log="$RUNNER_TEMP/engine-sim.log"
case "${1:-}" in
  begin)
    nohup "$0" run > "$log" 2>&1 &
    ;;
  run)
    xcrun simctl bootstatus "$SIM" -b | tail -1
    for job in com.apple.PosterBoard com.apple.chronod com.apple.apsd; do
      xcrun simctl spawn "$SIM" launchctl remove "$job" || echo "::notice::Could not unload the simulator's $job"
    done
    left="$(xcrun simctl spawn "$SIM" launchctl list | grep -E 'com\.apple\.(PosterBoard|chronod|apsd)$' || true)"
    echo "started $(date -u +%H:%M:%S); still loaded: ${left:-none}"
    xcrun simctl list devices booted | grep -q "$SIM" && echo ready || echo "not booted"
    ;;
  ready)
    until grep -qE '^(ready|not booted)$' "$log" 2>/dev/null; do sleep 2; done
    cat "$log"
    grep -q '^ready$' "$log" || exit 1
    began=$SECONDS
    load() { sysctl -n vm.loadavg | awk '{ print int($2) }'; }
    until [ "$(load)" -lt 150 ] || [ $((SECONDS - began)) -ge 360 ]; do sleep 5; done
    echo "the Mac's load is $(load) after $((SECONDS - began)) s of waiting"
    ;;
  died)
    # Seen on 2 of 20 Macs in run 52565753239, half a minute into the test, and on none of the 8 started the same way in
    # 52594437361 nor in the 128 starts of a test program in 52584965336. Why is not known: read here the next time.
    xcrun simctl list devices booted | grep -q "$SIM" && { echo "the simulator is up"; exit 0; }
    echo "::warning::The simulator went down by itself in the midst of the test"
    find "$HOME/Library/Logs/DiagnosticReports" -name '*.ips' -mmin -45 | sort
    tail -n 80 "$HOME/Library/Logs/CoreSimulator/CoreSimulator.log" | cut -c1-300 || true
    ;;
  *) echo "engine-sim.sh begin | ready | died" >&2; exit 2 ;;
esac
