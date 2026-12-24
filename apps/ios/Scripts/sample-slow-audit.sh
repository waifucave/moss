#!/bin/bash
# Beside a run of the audits: a picture of the screen at each audit, and when one takes longer than it ever does, what the test tool that
# checks it and MOSS itself do then. After that the run is ended, so that its log is kept.
# sample-slow-audit.sh <log being written> <folder for the samples>
log="$1"; out="$2"; mkdir -p "$out"
seen=0
main() { awk '/^Call graph:/ { on = 1 } /^Total number/ { on = 0 } on { print "SAMPLE " substr($0, 1, 220) }' "$1" | head -"$2"; }
while sleep 0.5; do
  asked=$(grep -acE '^IW AUDIT com\.' "$log"); over=$(grep -acE '^IW audit time ' "$log")
  if [ "$asked" != "$seen" ]; then
    seen=$asked; at=$(date +%s); was=$over
    [ "$asked" -le 6 ] && (xcrun simctl io "$SIM" screenshot "$out/$asked.png" > /dev/null 2>&1 &)
    continue
  fi
  [ "$seen" -gt 0 ] && [ "$over" = "$was" ] && [ $(( $(date +%s) - at )) -ge 9 ] || continue
  # The simulator's own, never this Mac's.
  tool=$(pgrep -f 'RuntimeRoot/usr/libexec/testmanagerd' | head -1); pid=$(pgrep -f 'MOSS\.app/MOSS( |$)' | head -1)
  echo "SAMPLE == audit $asked hangs: $(grep -aE '^IW AUDIT com\.' "$log" | tail -1 | cut -c1-90)"
  for p in "$tool" "$pid"; do echo "SAMPLE -- $(ps -o %cpu=,state=,comm= -p "$p" | sed 's|/private.*/||')"; done
  sample "$tool" 1 -file "$out/tool.txt" > /dev/null 2>&1; main "$out/tool.txt" 160
  sample "$pid" 1 -file "$out/moss.txt" > /dev/null 2>&1; main "$out/moss.txt" 25
  xcrun simctl io "$SIM" screenshot "$out/hang.png" > /dev/null 2>&1
  pkill -9 xcodebuild; exit 0
done
