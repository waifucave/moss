#!/usr/bin/env bash
# Prints how long a CI job (a leg of a matrix) has run, against its limit: `leg-minutes.sh <label> <start epoch seconds> <limit minutes>`.
# A leg above 70% of its limit is a warning (scripts/ci/job-limits.test.ts holds the measured maxima to the same share).
set -euo pipefail
label=$1; start=$2; limit=$3
now=$(date +%s)
minutes=$(awk -v s="$start" -v n="$now" 'BEGIN { printf "%.1f", (n - s) / 60 }')
share=$(awk -v m="$minutes" -v l="$limit" 'BEGIN { printf "%d", m / l * 100 }')
echo "$label: $minutes minutes of $limit ($share% of the limit)"
if [ "$share" -gt 70 ]; then
  echo "::warning title=$label is near its limit::$label took $minutes minutes, $share% of its $limit-minute limit: split it further or raise the limit with room"
fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "- $label: $minutes minutes of $limit ($share%)" >> "$GITHUB_STEP_SUMMARY"; fi
