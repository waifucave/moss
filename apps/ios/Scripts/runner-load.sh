#!/bin/sh
# Prints the runner's load, for reading how busy it was when a simulator or UI test started. Prints only; never fails.
echo "== runner load $(date -u) =="
echo "runner: ${RUNNER_NAME:-unknown}"
uptime || true
sysctl -n hw.ncpu hw.memsize vm.loadavg vm.swapusage || true
df -h "${RUNNER_TEMP:-.}" || true
ps -A -o ucomm= | awk '$1 == "xcodebuild" { n++ } END { print "xcodebuild processes:", n+0 }' || true
vm_stat | head -12 || true
memory_pressure -Q || true
python3 -I "$(dirname "$0")/simulator.py" devices || true
exit 0
