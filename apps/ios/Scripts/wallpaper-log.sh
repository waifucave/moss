#!/bin/bash
# For one look only: what starts iOS's wallpaper programs in the test simulator, in iOS's own words. Reads, changes nothing. Usage: wallpaper-log.sh before|after <folder>
SIM="${SIM:?}"; D="$2"; mkdir -p "$D"
if [ "$1" = before ]; then
  ROOT="$(xcrun simctl getenv "$SIM" SIMULATOR_ROOT)"; echo "root $ROOT"
  {
    echo "== services"; ls "$ROOT"/System/Library/LaunchDaemons "$ROOT"/System/Library/LaunchAgents 2>/dev/null | grep -iE "poster|wallpaper|chrono|duet|apsd|diagnosticd"
    echo "== places"; find "$ROOT/System/Library" "$ROOT/Applications" "$ROOT/usr/libexec" -maxdepth 4 -iname "*poster*" 2>/dev/null | sed "s#$ROOT##" | head -120
    for p in "$ROOT"/Applications/PosterBoard.app "$ROOT"/System/Library/CoreServices/PosterBoard.app; do [ -d "$p" ] && { echo "== $p"; plutil -p "$p/Info.plist"; strings - "$p/PosterBoard" | grep -iE "gallery|refresh|com\.apple\.|defaults|disable|suppress" | sort -u | head -300; }; done
    for f in "$ROOT"/System/Library/LaunchDaemons/*oster* "$ROOT"/System/Library/LaunchDaemons/*allpaper*; do [ -f "$f" ] && { echo "== $f"; plutil -p "$f"; }; done
    echo "== settings"; for d in com.apple.PosterBoard com.apple.posterkit com.apple.wallpaper; do echo "-- $d"; xcrun simctl spawn "$SIM" defaults read "$d" 2>&1 | head -40; done
    echo "== who reads the logs, who pushes"; ps -Axo pid,ppid,time,args | grep -E "diagnosticd|log stream|apsd" | grep -v grep | cut -c1-260
  } > "$D/before.txt" 2>&1
  cut -c1-220 "$D/before.txt" | head -420
else
  xcrun simctl spawn "$SIM" log show --last 45m --info --style compact --predicate '(process CONTAINS "PosterBoard") OR (process == "dasd" AND eventMessage CONTAINS[c] "poster") OR (process == "SpringBoard" AND eventMessage CONTAINS[c] "poster") OR (process == "runningboardd" AND eventMessage CONTAINS[c] "PosterBoard")' > "$D/posters.txt" 2>&1
  wc "$D/posters.txt"
  xcrun simctl spawn "$SIM" log show --last 45m --style compact 2>/dev/null | awk '{print $4}' | sed 's/\[.*//' | sort | uniq -c | sort -rn | head -30 > "$D/who-logs.txt"
  echo "== lines by program"; cat "$D/who-logs.txt"
  echo "== the background jobs named after it"; grep "dasd" "$D/posters.txt" | cut -c1-400 | head -40
  ps -Axo pid,ppid,time,args | grep -E "diagnosticd|log stream|apsd" | grep -v grep | cut -c1-260
fi
exit 0
