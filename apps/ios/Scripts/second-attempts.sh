#!/bin/sh
# Reads an xcodebuild test log and names every test that failed and then passed (a retry saved it), so a test that has
# turned flaky stays visible. Usage: second-attempts.sh <log> <label>
# Prints, for each: `SECOND ATTEMPT: <test> passed only on its second attempt (first failure: <its first error line, cut>)`;
# none: `SECOND ATTEMPT: none`. On a runner it also appends them to $GITHUB_STEP_SUMMARY and writes a ::warning:: each;
# SECOND_ATTEMPTS_QUIET=1 prints only (the workflow's own row uses it). Never fails because of what the log holds.
log="$1"; label="${2:-tests}"
out="$(tr -d '\r' < "$log" 2>/dev/null | awk '
  function name(line,   s) {
    if (match(line, /-\[[^]]*\]/)) { s = substr(line, RSTART + 2, RLENGTH - 3); sub(/^[^ ]*\./, "", s); return s }
    return ""
  }
  /error: / { n = name($0); if (n != "") lasterr[n] = $0 }
  /Test Case .*(failed|passed)/ {
    n = name($0)
    if (n == "") next
    if ($0 ~ /\x27 failed/) { if (!(n in failed)) { failed[n] = 1; first[n] = lasterr[n]; order[++k] = n } status[n] = "failed" }
    else if ($0 ~ /\x27 passed/) { status[n] = "passed" }
  }
  END {
    for (i = 1; i <= k; i++) {
      n = order[i]
      if (status[n] == "passed") {
        e = first[n]; sub(/^.*error: /, "", e); if (e == "") e = "no error line in the log"
        print "SECOND ATTEMPT: " n " passed only on its second attempt (first failure: " substr(e, 1, 200) ")"
      }
    }
  }')"
[ -n "$out" ] || out="SECOND ATTEMPT: none"
echo "$out"
if [ -z "$SECOND_ATTEMPTS_QUIET" ]; then
  if [ -n "$GITHUB_STEP_SUMMARY" ]; then
    { echo "### Second attempts: $label"; echo; echo "$out" | sed 's/^/- /'; echo; } >> "$GITHUB_STEP_SUMMARY"
  fi
  echo "$out" | grep -v 'SECOND ATTEMPT: none' | while IFS= read -r line; do echo "::warning::$label: $line"; done
fi
exit 0
