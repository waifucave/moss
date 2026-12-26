#!/bin/bash
# An owner's try, in one command, on the owner's Mac, from a clean checkout of the try's commit (int/try's head):
#
#   scripts/try/run.sh <commit> <out folder> [--runs N] [--cold-start N] [--work <dir>] [--notarize] [--plan]
#
#   1. the real build: `release/build.ts --sign --no-notarize` (Developer ID signed and hardened, never notarized or
#      stapled, no update files, BUILD-COMMIT marked sign-only) into apps/desktop/out/sign-only: BOTH apps of the release
#      (lane PK), MOSS Code and MOSS. Their dmgs and zips (MOSS-Code-*, MOSS-*), BUILD-COMMIT and SHA256SUMS are copied to
#      the out folder.
#      With --notarize (only on the owner's word: it submits to Apple under his account) the release's own build instead:
#      `release/build.ts --sign` with APPLE_KEYCHAIN_PROFILE=norma-notary (the profile his login keychain keeps), each app
#      and each dmg notarized and stapled, the update files written, into apps/desktop/out/dist, which must be empty
#      before (the build empties it first, and an unpublished release may sit there) and is removed at the end. When the
#      notary refuses a submission, the build stops and the try prints the files the notary's log names
#      (scripts/try/notary-failure.ts); a dropped network or no answer in time is a plain line; the try stops there.
#      The dmgs' submissions (release/build.ts) wait an hour at most; each app's own, electron-builder's, waits with no
#      limit it lets us set: a queue that never answers is stopped by hand (Ctrl-C), and nothing has been published.
#   2. its static checks (scripts/try/verify.sh --sign-only, on a copy; with --notarize the full checks: Gatekeeper's
#      verdict and the staples) into <out>/verify.txt.
#   3. the test twin: the same commit as `release/build.ts --test-build` (apps/desktop/out/test-build): both apps.
#   4. the packaged acceptance on the twin pair (`--app` MOSS Code, `--moss-app` MOSS: the `moss` unit runs the packaged
#      MOSS), N times (default 3), each under the keychain-prompt watchdog
#      (scripts/try/watch.sh), and `--cold-start N` (default 5) once, into <out>/acceptance-test-twin/.
#   5. with --upgrade-from <commit> (the previous try's): the owner's real path, an UPGRADE. That commit's test twin is
#      built in a temporary worktree; it runs the full acceptance with --keep-state (its home, user home and test
#      keychain file kept in a short temp dir), then this try's twin runs the upgrade steps on them (--upgrade-from:
#      the app first, the old key, conversation, plugin, fence, bundled tools and setting, and no distrust), each under
#      the watchdog, into <out>/acceptance-test-twin/upgrade-old and upgrade-new. Without it, the pair is skipped and
#      the summary says so.
#      The feed step (in upgrade-new): the OLD twin updates itself to this try's through the real updater. The try makes
#      its own feed key (scripts/try/test-feed-key.ts: Ed25519, the private half 0600 in the work folder, removed once
#      the feed is signed and again at the end; never the release's key commands), signs this try's twin's zip and update
#      files with it (scripts/try/feed-make.ts) and serves them on 127.0.0.1; the old twin, started on its kept home with
#      the feed's address and public key (its feed seam, a test-marked build's only), finds, downloads and checks the
#      update and installs it as it quits; the upgrade rows then start the installed app by its path. The twins carry
#      their own bundle ids (com.waifucave.moss-test-twin.*), so the updater's launchd job and folder
#      (com.waifucave.moss-test-twin.code.ShipIt) are theirs alone; the try removes both by name at its end and when it
#      fails (scripts/try/ship-it.ts). An old twin without the seam, or with a real MOSS id, runs the pair as before and
#      the summary says the feed step was not run, and why.
#      NOT proven by the feed step: the app reopening by itself after an update (the twin installs as it quits; the try
#      starts the new app by its path).
#   --renders <dir> keeps the window pictures the full runs take (scripts/acceptance/ui-steps.ts, MOSS_ACCEPT_RENDERS:
#   Alpha's tab, wide and narrow) in <dir>, from the packaged twin; each run writes over the one before.
#   --twin-only skips 1 and 2 (no Developer ID release-shaped build, no verify): the twins and their runs only, for an
#   upgrade pair or a re-run of the acceptance. `--runs 0 --cold-start 0 --upgrade-from <commit> --twin-only` is the
#   upgrade pair alone.
#   The try keeps its test twin pair (MOSS Code.app, MOSS.app) for the next try's upgrade pair, which then needs no
#   second build of it (about 26 minutes):
#     where:        <out>/kept-twin (--keep-twin <dir> names another folder), the two apps and a BUILD-COMMIT file whose
#                   first line is the commit the twin was built from;
#     unregistered: both kept apps are unregistered from Launch Services when they are copied there, and again at the
#                   end (a test-marked app must not stay on a Mac that gets the real one installed);
#     deleted:      by the try that uses it: --kept-twin <the previous try's <out>/kept-twin>, with --upgrade-from, takes
#                   it in place of building the previous try's twin when its BUILD-COMMIT is the --upgrade-from commit
#                   and both apps are signed by MOSS's team (scripts/try/kept-twin.ts; otherwise the twin is built as
#                   before and the reason is printed), and deletes the folder once the upgrade pair is done, whether
#                   it passed or not. A kept twin nobody uses stays where it is until its folder is deleted by hand.
#   The kept pair also serves re-running packaged units without building again (scripts/try/watch.sh "<dir>/MOSS
#   Code.app" <checkout> <run folder> --units <ids> --moss-app "<dir>/MOSS.app").
#   --build-only is the quick install's build (the owner, 2026-11-22: small look and text changes need no two-hour try):
#   1 and 2 only (the signed real build and its static checks); no test twin, no packaged run, no upgrade pair. What it
#   does not prove is said in its summary; GitHub's run of the same commit from source is the tests' judge.
#   A try is cut only from a commit that has a GREEN FULL RUN on GitHub (the all-day run of lane-int/moss's tip, or one started with
#   `gh workflow run ci.yml --ref <branch> -f only=all -f scope=all`; a push to an integration branch runs only the tip checks, which are not one).
#   --plan prints what the try would run (the real build's arguments, its notary profile, its folder, verify's mode, the
#   twin and the runs) and exits before anything is built, locked or checked.
#   Exit status: 0 only when every stage passed. A failed stage (the real build, the verify, the twin's build, an
#   acceptance run, the cold start, the upgrade pair), a keychain prompt, or a copy still registered with Launch
#   Services makes the exit status 1, and the summary's "result" lines name each such stage. (The previous try's run in
#   the upgrade pair is the one exception for exit 1: an older build is not expected to pass the newer steps, so its
#   rows are in the table and only a run that could not run at all counts.)
#   6. the per-step table (each run's status per step; a step the script can't drive on a packaged app is shown NOT
#      RUN ON PACKAGED with its reason), the upgrade pair's two tables, and how long each stage took, printed and kept
#      in <out>/SUMMARY.txt.
#
# Nothing is published or uploaded, nothing is notarized without --notarize, and nothing is opened: the real build is
# never launched, the twin runs headless from copies started by their binary path (never `open`), each copy is
# unregistered from Launch Services and deleted, and the script reports that none stays registered. It stops at once if a keychain prompt (a new
# SecurityAgent process) appears. The Developer ID identity is found by MOSS's team in the login keychain
# (`security find-identity`), never printed, and replaced in everything kept; NODE_AUTH_TOKEN (for the build's
# installs) is taken from `gh auth token` inline when it isn't set, and never printed or written. The build's lines
# carry the time, so a try's minutes can be read off its log. The out folder must be new or empty.
set -u
ARGV=("$@")
usage() { echo "usage: scripts/try/run.sh <commit> <out folder> [--runs N] [--cold-start N] [--upgrade-from <previous try's commit>] [--twin-only] [--build-only] [--notarize] [--keep-twin <dir>] [--kept-twin <dir>] [--renders <dir>] [--work <dir>] [--plan]" >&2; exit 2; }
[ $# -ge 2 ] || usage
COMMIT="$1"; OUT="$2"; shift 2; RUNS=3; COLD=5; WORK=""; UPFROM=""; TWINONLY=false; BUILDONLY=false; RENDERS=""; KEEPTWIN=""; KEPTTWIN=""; KEPTDIR=""; NOTARIZE=false; PLAN=false
while [ $# -gt 0 ]; do
  case "$1" in
    --runs) RUNS="${2:-}"; shift 2 ;;
    --cold-start) COLD="${2:-}"; shift 2 ;;
    --upgrade-from) UPFROM="${2:-}"; [ -n "$UPFROM" ] || usage; shift 2 ;;
    --work) WORK="${2:-}"; shift 2 ;;
    --renders) RENDERS="${2:-}"; [ -n "$RENDERS" ] || usage; shift 2 ;;
    --twin-only) TWINONLY=true; shift ;;
    --build-only) BUILDONLY=true; shift ;;
    --notarize) NOTARIZE=true; shift ;;
    --plan) PLAN=true; shift ;;
    --keep-twin) KEEPTWIN="${2:-}"; [ -n "$KEEPTWIN" ] || usage; shift 2 ;;
    --kept-twin) KEPTTWIN="${2:-}"; [ -n "$KEPTTWIN" ] || usage; shift 2 ;;
    *) usage ;;
  esac
done
[[ "$RUNS" =~ ^[0-9]+$ && "$COLD" =~ ^[0-9]+$ ]] || usage
# A kept twin is for the upgrade pair alone.
[ -z "$KEPTTWIN" ] || [ -n "$UPFROM" ] || usage
if [ -n "$KEPTTWIN" ]; then KEPTTWIN="$(cd "$KEPTTWIN" 2>/dev/null && pwd -P)" || { echo "try: --kept-twin: no such folder" >&2; exit 2; }; fi
if [ "$BUILDONLY" = true ]; then
  [ "$TWINONLY" = false ] || usage
  # Nothing after the real build and its checks: no twin, no runs, no upgrade pair.
  RUNS=0; COLD=0; UPFROM=""; KEEPTWIN=""; KEPTTWIN=""
fi
# --notarize is about the real build, which --twin-only skips.
[ "$NOTARIZE" = false ] || [ "$TWINONLY" = false ] || usage
# The real build's mode: sign-only (the default: the owner's own tries need no notarization), or the release's own with
# --notarize. Everything below reads these, and --plan prints them.
NOTARY_PROFILE="norma-notary"; BUILD_NOTARY=""
if [ "$NOTARIZE" = true ]; then
  REAL_ARGS=(--sign); REAL_DIR="dist"; REAL_LOG="build-notarized.log"; REAL_KIND="notarized"; VERIFY_ARGS=(); BUILD_NOTARY="$NOTARY_PROFILE"
else
  REAL_ARGS=(--sign --no-notarize); REAL_DIR="sign-only"; REAL_LOG="build-sign-only.log"; REAL_KIND="sign-only"; VERIFY_ARGS=(--sign-only)
fi
if [ "$PLAN" = true ]; then
  if [ "$TWINONLY" = true ]; then echo "plan: real build: none (--twin-only), no verify"
  else
    echo "plan: real build: release/build.ts ${REAL_ARGS[*]} ($REAL_KIND; notary profile: ${BUILD_NOTARY:-none})"
    echo "plan: artifacts: apps/desktop/out/$REAL_DIR; build log: $REAL_LOG"
    echo "plan: verify: scripts/try/verify.sh <copy> <checkout>${VERIFY_ARGS[*]:+ ${VERIFY_ARGS[*]}}"
  fi
  echo "plan: test twin: $([ "$BUILDONLY" = true ] && echo no || echo yes); runs: $RUNS; cold start: $COLD; upgrade pair: ${UPFROM:-none}"
  exit 0
fi
# One acceptance or try run on this machine at a time: the whole try holds scripts/heavy's exclusive lock, as a packaged
# run (ordinary heavy jobs wait while it runs; what it starts through heavy runs under the same hold).
[ -n "${MOSS_HEAVY_EXCLUSIVE:-}" ] || exec "$(cd "$(dirname "$0")/.." && pwd -P)/heavy" --exclusive --packaged "$0" "${ARGV[@]}"
[ "$(uname -s)" = Darwin ] || { echo "try: macOS only (the try is a Developer ID build of the Mac app)" >&2; exit 2; }
ROOT="$(git rev-parse --show-toplevel)" || exit 2; cd "$ROOT" || exit 2
DESKTOP="$ROOT/apps/desktop"
die() { echo "try: $*" >&2; exit 1; }
# The link sidecar is Rust: rustup's cargo, which a non-login shell may not have on PATH.
command -v cargo >/dev/null || { [ -x "$HOME/.cargo/bin/cargo" ] && PATH="$HOME/.cargo/bin:$PATH"; }
command -v cargo >/dev/null || die "no cargo (the link sidecar, native/link, is Rust): install rustup's toolchain first"
command -v gh >/dev/null || [ -n "${NODE_AUTH_TOKEN:-}" ] || die "no gh and no NODE_AUTH_TOKEN (the build's installs read the @waifucave packages)"

# ── the checkout, the folders, the identity ──────────────────────────────────────────────────────────────────────
want="$(git rev-parse --verify --quiet "$COMMIT^{commit}")" || die "$COMMIT isn't a commit here (fetch it first)"
if [ -n "$UPFROM" ]; then UPWANT="$(git rev-parse --verify --quiet "$UPFROM^{commit}")" || die "--upgrade-from $UPFROM isn't a commit here (fetch it first)"; fi
[ "$(git rev-parse HEAD)" = "$want" ] || die "this checkout is at $(git rev-parse --short HEAD), not $COMMIT: check the try's commit out first"
[ -z "$(git status --porcelain)" ] || die "the checkout isn't clean (a try builds from a fully clean checkout of its commit)"
# A checkout installed before f6f029c23 keeps plugins/alpha/{server,tab}/node_modules (ignored, so the check above
# doesn't see them, and `bun install` doesn't remove them): Alpha's tree is refused with them present. They hold
# nothing of this commit's (Alpha's folders declare no dependencies now), so they go. (The upgrade pair's old twin is
# built in a fresh worktree and never has them.)
for d in plugins/alpha/server/node_modules plugins/alpha/tab/node_modules; do
  if [ -e "$d" ]; then rm -rf "$d" && echo "try: removed $d, left by an install before f6f029c23 (Alpha's tree is refused with it)"; fi
done
if [ -e "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ]; then die "$OUT isn't empty: a try's folder is new"; fi
mkdir -p "$OUT" && OUT="$(cd "$OUT" && pwd -P)" || exit 2
[ -n "$WORK" ] || WORK="$(mktemp -d "${TMPDIR:-/tmp}/moss-try.XXXXXX")"
mkdir -p "$WORK" && WORK="$(cd "$WORK" && pwd -P)" || exit 2
export MOSS_TRY_WORK="$WORK"
TEAM="$(scripts/pinned-bun -e 'console.log((await import("./packages/core/src/bundled-identities.ts")).MOSS_TEAM_ID)' 2>/dev/null | tail -1)"
[[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]] || die "couldn't read MOSS's team id from packages/core/src/bundled-identities.ts"
ID="$(security find-identity -v -p codesigning | sed -nE "s/.*\"(Developer ID Application: .* \\($TEAM\\))\".*/\\1/p" | head -1)"
[ -n "$ID" ] || die "no Developer ID Application identity of team $TEAM in the keychain"
NAME="${ID#Developer ID Application: }"; NAME="${NAME% ($TEAM)}"
LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

# Every kept line: the identity and its name replaced, the time in front.
redact() { IDN="$ID" NM="$NAME" awk '{ for (k = 0; k < 2; k++) { n = (k == 0 ? ENVIRON["IDN"] : ENVIRON["NM"]); r = (k == 0 ? "<Developer ID identity>" : "<name>"); while (n != "" && (i = index($0, n)) > 0) $0 = substr($0, 1, i - 1) r substr($0, i + length(n)) } print; fflush() }'; }
stamp() { perl -MPOSIX -ne 'BEGIN { $| = 1 } print strftime("%H:%M:%S ", localtime), $_'; }
TIMES=()
timed() { local name="$1"; shift; local t0; t0=$(date +%s); "$@"; local rc=$?; TIMES+=("$name|$(( $(date +%s) - t0 ))|$rc"); return $rc; }
build() {
  local log="$1"; shift
  # The identity under both names: a tree from before the rename (the upgrade pair's old twin) reads its own.
  # The notary profile's NAME reaches the notarized real build alone (its credentials stay in the keychain).
  local notary=(); [ -n "$BUILD_NOTARY" ] && notary=("APPLE_KEYCHAIN_PROFILE=$BUILD_NOTARY")
  NODE_AUTH_TOKEN="${NODE_AUTH_TOKEN:-$(gh auth token 2>/dev/null)}" MOSS_MAC_IDENTITY="$ID" CLOVER_MAC_IDENTITY="$ID" \
    env ${notary[@]+"${notary[@]}"} scripts/heavy bun scripts/release/build.ts "$@" 2>&1 | redact | stamp | tee "$log"
  return "${PIPESTATUS[0]}"
}
unregister_under() { while IFS= read -r p; do $LSR -u "$p" 2>/dev/null; done < <($LSR -dump 2>/dev/null | grep -E '^path:' | grep -F "$1/" | sed -E 's/^path: *//; s/ \(0x[0-9a-f]+\)$//'); }
registered_under() { $LSR -dump 2>/dev/null | grep -E '^path:' | grep -cF "$1/"; }
UPSTATE=""
# The feed step's key folder (the private half, 0600) and the updater's two names for the twin: removed by these literal
# names at the end and when the try fails (scripts/try/ship-it.ts TWIN_SHIPIT_LABEL, TWIN_SHIPIT_FOLDER). Squirrel puts its
# folder under the account's own home (the one the system names: ~<user>, never HOME), whatever HOME says.
FEEDKEY=""; FEED="not run (no --upgrade-from)"; FEEDPUB=""
ACCOUNT_HOME="$(eval "echo ~$(id -un)")"
shipit_cleanup() {
  launchctl remove com.waifucave.moss-test-twin.code.ShipIt 2>/dev/null
  case "$ACCOUNT_HOME" in /?*/?*) rm -rf "$ACCOUNT_HOME/Library/Caches/com.waifucave.moss-test-twin.code.ShipIt" ;; esac
}
# Whether a folder is a kept twin: it holds the BUILD-COMMIT the keeping try wrote, or one of the two apps.
looks_kept_twin() { [ -f "$1/BUILD-COMMIT" ] || compgen -G "$1/MOSS*.app" >/dev/null; }
# Launch Services registers a bundle it comes across in a folder Spotlight indexes by itself (a checkout outside the
# temp folders), and keeps the entry after the bundle is gone. A build leaves bundles in both apps' out folders (MOSS's
# own before it is moved beside MOSS Code's, and the host helper's stash): every entry under them goes after each
# build and at the end, found by the entries themselves, not by what is still on disk.
MOSSOUT="$ROOT/apps/moss/out"
unregister_builds() { unregister_under "$DESKTOP/out"; unregister_under "$MOSSOUT"; }
cleanup() {
  [ -z "$FEEDKEY" ] || rm -rf "$FEEDKEY"
  shipit_cleanup
  unregister_under "$WORK"; unregister_builds; [ -z "$KEPTDIR" ] || unregister_under "$KEPTDIR"
  # The previous try's worktree (under WORK) is let go of, and the upgrade's state dir (temp homes and a throwaway
  # keychain FILE that was never in the search list) goes.
  [ -d "$WORK/old" ] && git worktree remove --force "$WORK/old" 2>/dev/null; git worktree prune 2>/dev/null
  [ -n "$UPSTATE" ] && rm -rf "$UPSTATE"
  rm -rf "$WORK" "$DESKTOP/out/sign-only" "$DESKTOP/out/test-build" "$DESKTOP/out/host-helper" "$MOSSOUT/sign-only" "$MOSSOUT/test-build"
  # A notarized try's release-shaped build goes too (its dmgs and zips are in the out folder), and only when this try made
  # it: OWN_DIST is set once out/dist was found empty.
  if [ "$OWN_DIST" = true ]; then rm -rf "$DESKTOP/out/dist" "$MOSSOUT/dist"; fi
}
OWN_DIST=false
if [ "$NOTARIZE" = true ]; then
  # Anything inside either (an empty or missing folder is nothing to keep; `find` lists contents only, never a header).
  [ -z "$(find "$DESKTOP/out/dist" "$MOSSOUT/dist" -mindepth 1 -maxdepth 1 2>/dev/null | head -1)" ] || die "apps/desktop/out/dist or apps/moss/out/dist isn't empty: a notarized try builds there and the build empties it first (an unpublished release may sit there)"
  OWN_DIST=true
fi
trap cleanup EXIT
echo "try: $COMMIT ($(git rev-parse --short HEAD)) into $OUT; the identity: team $TEAM's Developer ID (found)"

# The feed step's key, made first so the real build's checks refuse it too (verify.sh's feed guard reads the public half;
# the private half stays in the work folder until the feed is signed).
if [ -n "$UPFROM" ] && [ "$BUILDONLY" = false ]; then
  FEEDKEY="$WORK/feed-key"
  FEEDPUB="$(scripts/pinned-bun scripts/try/test-feed-key.ts make "$FEEDKEY" | sed -n 's/^public: //p')"
  [ -n "$FEEDPUB" ] || die "the feed step's key couldn't be made (scripts/try/test-feed-key.ts)"
  export MOSS_FEED_GUARD_REFUSE_KEYS="$FEEDPUB"
  echo "try: the feed step's key made for this try (public half only shown: $FEEDPUB)"
fi

# ── 1-2. the real build and its checks ──────────────────────────────────────────────────────────────────────────
VERIFY=0
if [ "$TWINONLY" = false ]; then
  timed "real build ($REAL_KIND: app, plugins, daemon, package, sign$([ "$NOTARIZE" = true ] && echo ", notarize, staple"))" build "$OUT/$REAL_LOG" "${REAL_ARGS[@]}" || {
    # A refused submission, a dropped network or no answer in time: the notary's own words, then the try stops (a FAILED step).
    [ "$NOTARIZE" = true ] && scripts/pinned-bun scripts/try/notary-failure.ts "$OUT/$REAL_LOG"
    die "the $REAL_KIND build failed ($REAL_LOG)"
  }
  BUILD_NOTARY=""
  SO="$DESKTOP/out/$REAL_DIR"
  cp "$SO"/MOSS-*.dmg "$SO"/MOSS-*-mac.zip "$SO/BUILD-COMMIT-mac.txt" "$SO/SHA256SUMS-mac.txt" "$OUT/" || die "the $REAL_KIND build's files are missing"
  ditto "$SO" "$WORK/real"
  unregister_builds
  timed "verify (static checks)" bash -c 'out="$1"; shift; scripts/try/verify.sh "$@" 2>&1 | tee "$out"; exit "${PIPESTATUS[0]}"' _ "$OUT/verify.txt" "$WORK/real" "$ROOT" ${VERIFY_ARGS[@]+"${VERIFY_ARGS[@]}"}
  VERIFY=$?
  unregister_under "$WORK/real"; rm -rf "$WORK/real"
else
  echo "try: --twin-only: no real build and no verify"
fi

# ── 3. the test twin ─────────────────────────────────────────────────────────────────────────────────────────────
if [ "$BUILDONLY" = false ]; then
timed "twin build (test-marked, same commit)" build "$OUT/build-test-twin.log" --test-build || die "the test twin's build failed (build-test-twin.log)"
mkdir -p "$WORK/twin" && ditto "$DESKTOP/out/test-build/mac-arm64/MOSS Code.app" "$WORK/twin/MOSS Code.app"
ditto "$DESKTOP/out/test-build/mac-arm64/MOSS.app" "$WORK/twin/MOSS.app" || die "the test twin has no MOSS.app (one release builds both apps)"
# The feed step's update: this twin's own zip, as the build made it (release/build.ts testBuildArtifacts).
[ -z "$FEEDKEY" ] || { mkdir -p "$WORK/twin-zip" && cp "$DESKTOP/out/test-build/"MOSS-Code-*-TEST-mac.zip "$WORK/twin-zip/" 2>/dev/null; } || echo "try: the test twin's zip is missing: the feed step won't run"
rm -rf "$DESKTOP/out/test-build" "$MOSSOUT/test-build"; unregister_builds
else
  echo "try: --build-only: the signed build and its checks only (no test twin, no packaged run, no upgrade pair)"
fi
if [ "$BUILDONLY" = false ]; then
  # The twin pair is kept for the next try's upgrade pair: <out>/kept-twin, or --keep-twin's folder; its BUILD-COMMIT's first line is this commit.
  KEPTDIR="${KEEPTWIN:-$OUT/kept-twin}"
  mkdir -p "$KEPTDIR" && KEPTDIR="$(cd "$KEPTDIR" && pwd -P)" && ditto "$WORK/twin/MOSS Code.app" "$KEPTDIR/MOSS Code.app" && ditto "$WORK/twin/MOSS.app" "$KEPTDIR/MOSS.app" && printf '%s\n' "$want" > "$KEPTDIR/BUILD-COMMIT" || die "the twin pair couldn't be kept in $KEPTDIR"
  unregister_under "$KEPTDIR"
  # A kept folder never holds the feed key's private half (kept-twin.ts refuses one that does); one that does fails the try.
  timed "kept twin: no private feed key in it" scripts/pinned-bun scripts/try/kept-twin.ts --no-private "$KEPTDIR"
  echo "try: the test twin pair kept in $KEPTDIR, unregistered from Launch Services (the next try's --kept-twin takes it and deletes it; until then it is a test-marked app: never install or open it)"
fi

# ── 4. the packaged acceptance ───────────────────────────────────────────────────────────────────────────────────
ACC="$OUT/acceptance-test-twin"; mkdir -p "$ACC"; COLS=(); PROMPT=false
# The app a run takes (this try's twin, or the previous try's for the upgrade's first half), and the checkout whose
# harness drives it (this one; a tree from before the rename runs its own, on its own names and home).
RUNAPP="$WORK/twin/MOSS Code.app"
ACCROOT="$ROOT"
accept() {
  local label="$1"; shift
  timed "acceptance $label" scripts/try/watch.sh "$RUNAPP" "$ACCROOT" "$WORK/acc/$label" "$@" > "$WORK/$label.watch" 2>&1
  local rc=$?
  mkdir -p "$ACC/$label"; cp -R "$WORK/acc/$label/logs" "$WORK/acc/$label/run.out" "$ACC/$label/" 2>/dev/null; cp "$WORK/$label.watch" "$ACC/$label/watchdog.txt"
  sed 's/^/  /' "$WORK/$label.watch"
  COLS+=("$label")
  [ "$rc" = 4 ] && PROMPT=true
  return 0
}
# Counted in bash, not with seq: BSD seq counts down (`seq 1 0` is 1 0), so --runs 0 would still run two.
# The full runs take their window pictures into --renders' folder (only theirs: the cold start and the upgrade pair don't).
if [ -n "$RENDERS" ]; then mkdir -p "$RENDERS" && RENDERS="$(cd "$RENDERS" && pwd -P)" || die "--renders $RENDERS can't be made"; fi
# The units a packaged run runs (scripts/acceptance/shards.ts packagedUnitIds: all but the source-only host units), by
# name: a run with no --units is the table from before the split, which runs the rows that now run elsewhere and no
# release row.
UNITS=""
if [ "$RUNS" -gt 0 ]; then
  UNITS="$(scripts/pinned-bun -e 'import { packagedUnitIds } from "./scripts/acceptance/shards"; console.log(packagedUnitIds().join(","))')" && [ -n "$UNITS" ] || die "the packaged run's units couldn't be listed (scripts/acceptance/shards.ts)"
  echo "try: the packaged run's units: $UNITS"
fi
for ((k = 1; k <= RUNS; k++)); do
  [ "$PROMPT" = false ] || continue
  if [ -n "$RENDERS" ]; then MOSS_ACCEPT_RENDERS="$RENDERS" accept "run$k" --units "$UNITS" --moss-app "$WORK/twin/MOSS.app"; else accept "run$k" --units "$UNITS" --moss-app "$WORK/twin/MOSS.app"; fi
done
[ "$COLD" -gt 0 ] && [ "$PROMPT" = false ] && accept "cold-start-x$COLD" --cold-start "$COLD"
[ "$PROMPT" = false ] || echo "try: A KEYCHAIN PROMPT APPEARED: the run was killed and no further run started"

# ── 5. the upgrade pair: the previous try's twin keeps its state, this try's twin starts on it ──────────────────────
UPCOLS=()
upgrade_pair() {
  echo "try: the upgrade pair from $UPFROM ($(git rev-parse --short "$UPWANT")): its test twin, in a temporary worktree"
  git worktree add --detach "$WORK/old" "$UPWANT" >/dev/null 2>&1 || { echo "try: the previous try's worktree couldn't be made"; return 1; }
  # The previous try's kept test twin, when it is one (kept-twin.ts: built from that commit, signed by MOSS's team), in place of building it again.
  local oldapp="" why=""
  if [ -n "$KEPTTWIN" ]; then
    if [ ! -f "$WORK/old/packages/core/src/moss-dir.ts" ]; then why="refused: the previous try's tree is from before the rename (its own harness needs its own build)"
    else why="$(scripts/pinned-bun scripts/try/kept-twin.ts "$KEPTTWIN" "$UPWANT" "$TEAM" 2>&1)" && oldapp="$KEPTTWIN/MOSS Code.app"; fi
    if [ -n "$oldapp" ]; then echo "try: the previous try's kept test twin is used, not built again ($why)"
    else echo "try: the kept twin in $KEPTTWIN wasn't taken ($why): the previous try's twin is built"; fi
  fi
  if [ -z "$oldapp" ]; then
    ( cd "$WORK/old" && scripts/pinned-bun install --frozen-lockfile >/dev/null 2>&1 && build "$OUT/build-upgrade-old-twin.log" --test-build ) || { echo "try: the previous try's twin didn't build (build-upgrade-old-twin.log)"; return 1; }
    # The old twin's bundle by whatever name its tree gave it (a tree from before the rename builds its own app name).
    oldapp="$(ls -d "$WORK/old/apps/desktop/out/test-build/mac-arm64/"*.app 2>/dev/null | head -1)"
    [ -n "$oldapp" ] || { echo "try: the previous try's twin built no app (build-upgrade-old-twin.log)"; return 1; }
  fi
  mkdir -p "$WORK/old-twin" && ditto "$oldapp" "$WORK/old-twin/old-twin.app"
  unregister_under "$WORK/old"
  # Short: the daemon's socket goes under it (scripts/acceptance/state.ts).
  UPSTATE="$(mktemp -d "${TMPDIR:-/tmp}/clv-up.XXXXXX")"
  local press=()
  if [ -f "$WORK/old/packages/core/src/moss-dir.ts" ]; then
    # A MOSS tree: this checkout's harness drives it. An older app that can't draw a card offscreen for the real press
    # answers its cards over RPC.
    git grep -q MOSS_TEST_SEALED_PRESS "$UPWANT" -- apps/desktop/src/main/index.ts || press=(--no-press)
  else
    # A tree from before the rename (the one-time copy's pair): its own harness on its own app, making the old
    # install's home in the run's user home; this build's run then offers the copy (scripts/acceptance/steps.ts
    # COPY_UPGRADE_STEPS).
    ACCROOT="$WORK/old"
  fi
  # (A tree from before the rename knows the machine's hold by its own name: this try holds it.)
  RUNAPP="$WORK/old-twin/old-twin.app"; CLOVER_HEAVY_EXCLUSIVE="${MOSS_HEAVY_EXCLUSIVE:-}" MOSS_ACCEPT_KEPT_TREE="$WORK/old" accept "upgrade-old" --keep-state "$UPSTATE" ${press[@]+"${press[@]}"}; UPCOLS+=("upgrade-old")
  ACCROOT="$ROOT"
  git worktree remove --force "$WORK/old" 2>/dev/null; git worktree prune 2>/dev/null
  [ "$PROMPT" = false ] || return 1
  [ -f "$UPSTATE/state.json" ] || { echo "try: the previous try's run left no state (upgrade-old/run.out says why)"; return 1; }
  # The feed step: the old twin updates itself to this try's twin from the try's own feed, when it carries the feed seam and its own
  # bundle id (ship-it.ts ready); then the upgrade rows run on the app it installed. Otherwise the pair runs this try's twin as before.
  local ready="" zip feeddir oldv newv
  zip="$(ls "$WORK/twin-zip/"MOSS-Code-*-TEST-mac.zip 2>/dev/null | head -1)"
  if [ -z "$FEEDKEY" ] || [ ! -f "$FEEDKEY/feed-key.pkcs8" ]; then FEED="not run: the feed step's key is gone"
  elif [ -z "$zip" ]; then FEED="not run: the test twin's zip is missing"
  else
    ready="$(scripts/pinned-bun scripts/try/ship-it.ts ready "$WORK/old-twin/old-twin.app" 2>&1)" || { FEED="$ready"; [ -n "$FEED" ] || FEED="not run: the old twin could not be read"; ready=""; }
  fi
  if [ -n "$ready" ]; then
    oldv="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$WORK/old-twin/old-twin.app/Contents/Info.plist")"
    newv="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$WORK/twin/MOSS Code.app/Contents/Info.plist")"
    feeddir="$WORK/feed"
    if scripts/pinned-bun scripts/try/feed-make.ts "$FEEDKEY" "$zip" "$feeddir" --old-version "$oldv" --new-version "$newv" | sed 's/^/try: feed: /'; then
      # Signed: the private half has nothing left to do.
      rm -rf "$FEEDKEY"
      FEED="ran (${ready#ready: }): the rows are in upgrade-new's table"
      RUNAPP="$WORK/old-twin/old-twin.app"; accept "upgrade-new" --upgrade-from "$UPSTATE" --moss-app "$WORK/twin/MOSS.app" --feed "$feeddir" --feed-key "$FEEDPUB" --feed-new-app "$WORK/twin/MOSS Code.app"; UPCOLS+=("upgrade-new")
      shipit_cleanup
      return 0
    fi
    FEED="not run: the feed couldn't be made (feed-make.ts)"
  fi
  rm -rf "$FEEDKEY"
  RUNAPP="$WORK/twin/MOSS Code.app"; accept "upgrade-new" --upgrade-from "$UPSTATE" --moss-app "$WORK/twin/MOSS.app"; UPCOLS+=("upgrade-new")
}
UPGRADE="not run (no --upgrade-from)"
if [ -n "$UPFROM" ] && [ "$PROMPT" = false ]; then
  if timed "upgrade pair (previous twin, kept or built, + two runs)" upgrade_pair; then UPGRADE="ran"; else UPGRADE="didn't complete (see above)"; fi
fi
# The kept twin this try was given is deleted once its upgrade pair is done (it passed or not), after being unregistered; a pair that didn't start
# (a keychain prompt in the runs before it) leaves it for the next try that asks for it.
if [ -n "$KEPTTWIN" ] && [ -n "$UPFROM" ] && [ "$PROMPT" = false ]; then
  # Only a folder that is a kept twin (a BUILD-COMMIT or a MOSS*.app in it) is deleted; anything else is left alone.
  if looks_kept_twin "$KEPTTWIN"; then unregister_under "$KEPTTWIN"; rm -rf "$KEPTTWIN" && echo "try: the kept test twin $KEPTTWIN is deleted"
  else echo "try: $KEPTTWIN holds no BUILD-COMMIT and no MOSS*.app, so it is not a kept twin: left alone"; fi
fi

# ── 6. the table, the times ──────────────────────────────────────────────────────────────────────────────────────
cleanup; trap - EXIT
KEPTLEFT=0; [ -z "$KEPTDIR" ] || KEPTLEFT=$(registered_under "$KEPTDIR")
LEFT=$(( $(registered_under "$DESKTOP/out") + $(registered_under "$MOSSOUT") + $(registered_under "$WORK") + KEPTLEFT ))
# Beyond the try's own folders: every registered copy of MOSS Code or MOSS (their bundle ids), anywhere, but the owner's installed apps in /Applications
# (allowed, never touched). One in the try's folders or the temp folder is unregistered, and counts when it stays; any other was not made by the try: it is
# printed and left, and does not count (scripts/try/ls-leftovers.ts).
OTHERLEFT=0
while IFS= read -r p; do
  [ -n "$p" ] || continue
  case "$p" in
    "not the try's: "*) echo "try: registered with Launch Services, not made by this try (left as it is, not counted): ${p#not the try\'s: }" ;;
    *) echo "try: still registered with Launch Services: $p"; OTHERLEFT=$((OTHERLEFT + 1)) ;;
  esac
done < <(scripts/pinned-bun scripts/try/ls-leftovers.ts --unregister "$DESKTOP/out" "$MOSSOUT" "$WORK" "$OUT" ${KEPTDIR:+"$KEPTDIR"} 2>/dev/null)
LEFT=$((LEFT + OTHERLEFT))
# Which stages failed: every timed stage that exited non-zero (the real build, the verify, the twin's build, each acceptance run, the cold start, the
# upgrade pair), but the previous try's run in the upgrade pair at exit 1 (an older build isn't held to the newer steps; see the header), and any copy still
# registered with Launch Services. The final exit status is non-zero when there is one.
FAILED=()
for t in ${TIMES[@]+"${TIMES[@]}"}; do
  IFS='|' read -r n s rc <<< "$t"
  [ "$rc" = 0 ] && continue
  [ "$n" = "acceptance upgrade-old" ] && [ "$rc" = 1 ] && continue
  FAILED+=("$n: exit $rc")
done
[ "$LEFT" = 0 ] || FAILED+=("Launch Services: $LEFT of the try's copies still registered")
{
  if [ "$TWINONLY" = false ]; then
    echo "try $COMMIT; BUILD-COMMIT: $(head -1 "$OUT/BUILD-COMMIT-mac.txt") ($(sed -n 2p "$OUT/BUILD-COMMIT-mac.txt" | cut -d: -f1))"
    (cd "$OUT" && for f in MOSS-Code-*.dmg MOSS-Code-*-mac.zip MOSS-[0-9]*.dmg MOSS-[0-9]*-mac.zip; do echo "  $f $(shasum -a 256 "$f" | cut -d' ' -f1)"; done)
    tail -1 "$OUT/verify.txt"
  else
    echo "try $COMMIT, --twin-only: no real build, no verify"
  fi
  [ "$BUILDONLY" = true ] && echo "--build-only: NOT run on this build: the test twin, the packaged acceptance, the upgrade pair. Proven here: it builds, it is signed, its static checks."
  echo
  # The upgrade's two halves are their own tables (the old build's full run, the upgrade steps): their rows differ.
  COLS2=(); for c in ${COLS[@]+"${COLS[@]}"}; do case "$c" in upgrade-*) ;; *) COLS2+=("$c") ;; esac; done
  [ ${#COLS2[@]} -gt 0 ] && scripts/pinned-bun scripts/try/table.ts "$ACC" "${COLS2[@]}"
  echo
  echo "the upgrade pair ($UPFROM → $COMMIT): $UPGRADE"
  echo "the feed step (the old twin updates itself through the real updater): $FEED"
  echo "  proven when its rows pass: find, download, check, replace on quit, and the new build on the person's data (the upgrade rows)"
  echo "  NOT proven: the app reopening by itself after an update (the twin installs as it quits; the try starts the new app by its path)"
  for c in ${UPCOLS[@]+"${UPCOLS[@]}"}; do echo; scripts/pinned-bun scripts/try/table.ts "$ACC" "$c"; done
  echo
  echo "a keychain prompt appeared: $PROMPT"
  if [ ${#FAILED[@]} = 0 ]; then echo "result: every stage passed (exit 0)"
  else echo "result: FAILED (exit 1); the stage(s) that set it:"; for f in "${FAILED[@]}"; do echo "  $f"; done; fi
  echo "none of the try's copies registered with Launch Services: $([ "$LEFT" = 0 ] && echo true || echo "false ($LEFT)")"
  echo
  echo "how long each stage took:"
  for t in "${TIMES[@]}"; do IFS='|' read -r n s rc <<< "$t"; printf '  %-58s %3dm%02ds%s\n' "$n" $((s / 60)) $((s % 60)) "$([ "$rc" = 0 ] && echo "" || echo "  (exit $rc)")"; done
  echo "  (an acceptance run exits 1 when any step is FAIL or BLOCKED, NOT RUN ON PACKAGED included: the table says which)"
  echo "  the build logs carry each line's time: $REAL_LOG, build-test-twin.log"
} | tee "$OUT/SUMMARY.txt"
[ ${#FAILED[@]} = 0 ] && [ "$PROMPT" = false ]
