#!/bin/sh
# Prints the runner's load, for reading how busy it was when a simulator or UI test started. Prints only; never fails.
echo "== runner load $(date -u) =="
uptime || true
sysctl -n hw.ncpu hw.memsize vm.loadavg || true
vm_stat | head -12 || true
memory_pressure -Q || true
xcrun simctl list devices booted || true
exit 0
