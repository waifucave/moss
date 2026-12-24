#!/bin/bash
# Beside a run of the audits: when one screen's audit takes longer than it ever does, says what MOSS's process in the simulator does then.
# sample-slow-audit.sh <log being written> <folder for the samples>
log="$1"; out="$2"; mkdir -p "$out"
seen=0; n=0
app() { pgrep -f 'MOSS\.app/MOSS( |$)' | head -1; }
main_thread() { awk '/^Call graph:/ { on = 1 } on && /Thread_/ { t++; if (t == 2) exit } on { print "SAMPLE " substr($0, 1, 230) }' "$1" | head -90; }
while sleep 1; do
  [ -f "$log" ] || continue
  asked=$(grep -aE '^IW AUDIT com\.' "$log" | wc -l | tr -d ' ')
  done_=$(grep -aE '^IW audit time ' "$log" | wc -l | tr -d ' ')
  if [ "$asked" != "$seen" ]; then seen=$asked; at=$(date +%s); was=$done_; took=0; fi
  still=$(( $(date +%s) - $(stat -f %m "$log") ))
  if [ "$still" -ge 45 ] && [ "$(stat -f %z "$log")" != "${quiet:-}" ]; then
    quiet=$(stat -f %z "$log"); n=$((n + 1)); pid=$(app)
    echo "SAMPLE == nothing said for $still s, MOSS is pid ${pid:-gone}, after: $(tail -1 "$log" | cut -c1-120)"
    for w in "$pid" "$(pgrep -x SpringBoard | head -1)" "$(pgrep -x testmanagerd | head -1)"; do
      [ -n "$w" ] || continue
      echo "SAMPLE -- $(ps -o %cpu=,state=,time=,comm= -p "$w" | cut -c1-160)"
      sample "$w" 2 -file "$out/$n-quiet-$w.txt" > /dev/null 2>&1 && main_thread "$out/$n-quiet-$w.txt" | head -60
    done
    ps -Ao %cpu,comm -r | head -12 | sed 's/^/SAMPLE cpu /'
  fi
  [ "${at:-0}" -gt 0 ] && [ "$done_" = "$was" ] || continue
  for_=$(( $(date +%s) - at ))
  if { [ "$took" = 0 ] && [ "$for_" -ge 9 ]; } || { [ "$took" = 1 ] && [ "$for_" -ge 60 ]; }; then
    took=$((took + 1)); n=$((n + 1)); pid=$(app)
    echo "SAMPLE == audit $asked runs for $for_ s, MOSS is pid ${pid:-gone}: $(grep -aE '^IW AUDIT com\.' "$log" | tail -1 | cut -c1-90)"
    [ -n "$pid" ] || continue
    for i in 1 2 3; do
      echo "SAMPLE -- $i, $(date -u +%H:%M:%S), cpu, state, time: $(ps -o %cpu=,state=,time= -p "$pid")"
      sample "$pid" 2 -file "$out/$n-$i-moss.txt" > /dev/null 2>&1 && main_thread "$out/$n-$i-moss.txt"
      sleep 1
    done
    runner=$(pgrep -f 'MOSSUITests-Runner\.app/MOSSUITests-Runner' | head -1)
    [ -n "$runner" ] && sample "$runner" 1 -file "$out/$n-runner.txt" > /dev/null 2>&1
    ps -Ao %cpu,comm -r | head -12 | sed 's/^/SAMPLE cpu /'
  fi
done
