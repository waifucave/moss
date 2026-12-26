// scripts/try: the owner's one-command try (run.sh), its static checks (verify.sh), the acceptance watchdog
// (watch.sh) and the per-step table (table.ts). The shell scripts drive a Developer ID build and a packaged app on the
// owner's Mac, so here only their shape is held: they parse, they name no machine's own paths, and they keep the
// rules a try runs under; the table is tested on run.ts's own output.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notaryFailureFromLog } from "./notary-failure";
import { formatTable, parseRunTable, shownStatus } from "./table";

const DIR = import.meta.dir;
const read = (f: string) => readFileSync(join(DIR, f), "utf8");

const RUN_OUT = `acceptance: step 1: PASS: whatever
| # | step | result | detail
|---|---|---|---
| 1 | first start: the app pairs and finishes setup                     | PASS    | the app paired
| 13 | each boot lists the bundled web tools within 5 s and offers them | PASS    | daemon 1: moss/web/web listed 2 tool(s)
| 14 | the bot's WebSearch reaches the fake search backend; nothing leaves the machine | BLOCKED | a packaged core has no fake search backend (the keyed fetch's test seam is the source daemon's); the run never searches the real web
| 15 | cold start: the app opens first, the daemon after, and the shell fills the window | FAIL | 1 of 1: the shell didn't fill the window
14/15 passed
`;

describe("scripts/try", () => {
  test("the shell scripts parse", () => {
    for (const f of ["run.sh", "verify.sh", "watch.sh"]) {
      const r = spawnSync("bash", ["-n", join(DIR, f)], { encoding: "utf8" });
      expect([f, r.status, r.stderr]).toEqual([f, 0, ""]);
    }
  });

  // run.sh never calls the notary itself: a notarized try goes through release/build.ts (--notarize), and the notary's
  // answer is read by notary-failure.ts.
  test("no machine's own paths, no lane's scratch, nothing published, never `open`", () => {
    for (const f of ["run.sh", "verify.sh", "watch.sh"]) {
      const text = read(f);
      expect([f, /\/Users\/|\/home\/|scratchpad|lane-[a-z]-/.test(text)]).toEqual([f, false]);
      expect([f, /\bgh (release|api)\b|notarytool|stapler staple|--publish always|\bopen -a\b|^\s*open\s/m.test(text)]).toEqual([f, false]);
    }
  });

  test("run.sh: the sign-only build and the test twin, from a clean checkout at the named commit, the identity never printed", () => {
    const run = read("run.sh");
    expect(run).toContain("--sign --no-notarize");
    // --twin-only skips the release-shaped build and its checks (the twins and their runs only).
    expect(run).toMatch(/--twin-only\) TWINONLY=true/);
    // --build-only is the quick install's build: the signed build and its checks, then nothing (no twin, no runs, no upgrade pair), and its summary says what was not run.
    expect(run).toMatch(/--build-only\) BUILDONLY=true/);
    expect(run).toMatch(/RUNS=0; COLD=0; UPFROM=""; KEEPTWIN=""/);
    expect(run).toMatch(/--build-only: NOT run on this build: the test twin, the packaged acceptance, the upgrade pair/);
    expect(run).toMatch(/if \[ "\$TWINONLY" = false \]; then\n  timed "real build/);
    // --runs 0 runs none (BSD seq counts down: `seq 1 0` is "1 0").
    expect(run).not.toMatch(/seq 1 "\$RUNS"/);
    expect(run).toContain("for ((k = 1; k <= RUNS; k++))");
    // --renders hands the full runs (only) the folder for their window pictures.
    expect(run).toMatch(/--renders\) RENDERS=/);
    expect(run).toContain('MOSS_ACCEPT_RENDERS="$RENDERS" accept "run$k"');
    expect(run).toContain("--test-build");
    expect(run).toContain("check the try's commit out first");
    expect(run).toContain("git status --porcelain");
    // The identity is found by team, replaced in every kept line, and handed to the build only in its environment.
    expect(run).toContain("security find-identity -v -p codesigning");
    expect(run).toMatch(/redact \| stamp \| tee/);
    expect(run).not.toMatch(/echo[^\n]*\$ID\b/);
    expect(run).not.toMatch(/echo[^\n]*NODE_AUTH_TOKEN/);
    // Every copy is unregistered and the script reports that none stays registered.
    expect(run).toContain("lsregister");
    expect(run).toContain("none of the try's copies registered with Launch Services");
  });

  // --plan runs nothing: it prints the plan the same variables drive, and exits before the lock, the checks or a build.
  const plan = (...args: string[]) => spawnSync("bash", [join(DIR, "run.sh"), "HEAD", join(tmpdir(), "moss-try-plan-never-made"), ...args, "--plan"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });

  test("run.sh --plan: the default try is sign-only; --notarize is the release's own build with the norma-notary profile, out/dist and the full verify", () => {
    const sign = plan();
    expect([sign.status, sign.stdout.trim().split("\n")]).toEqual([0, [
      "plan: real build: release/build.ts --sign --no-notarize (sign-only; notary profile: none)",
      "plan: artifacts: apps/desktop/out/sign-only; build log: build-sign-only.log",
      "plan: verify: scripts/try/verify.sh <copy> <checkout> --sign-only",
      "plan: test twin: yes; runs: 3; cold start: 5; upgrade pair: none",
    ]]);
    const notarized = plan("--notarize");
    expect([notarized.status, notarized.stdout.trim().split("\n")]).toEqual([0, [
      "plan: real build: release/build.ts --sign (notarized; notary profile: norma-notary)",
      "plan: artifacts: apps/desktop/out/dist; build log: build-notarized.log",
      "plan: verify: scripts/try/verify.sh <copy> <checkout>",
      "plan: test twin: yes; runs: 3; cold start: 5; upgrade pair: none",
    ]]);
    // The quick install's build can be notarized too; --twin-only has no real build to notarize.
    expect(plan("--notarize", "--build-only").stdout).toContain("plan: test twin: no; runs: 0; cold start: 0; upgrade pair: none");
    const twin = plan("--notarize", "--twin-only");
    expect([twin.status, twin.stderr]).toEqual([2, expect.stringContaining("usage:")]);
    expect(plan("--twin-only").stdout).toContain("plan: real build: none (--twin-only), no verify");
  });

  test("run.sh --notarize: the profile's name reaches the real build alone; a failed build prints the notary's answer and stops; out/dist is the try's only when it was empty", () => {
    const run = read("run.sh");
    expect(run).toContain('notary=("APPLE_KEYCHAIN_PROFILE=$BUILD_NOTARY")');
    expect(run).toMatch(/die "the \$REAL_KIND build failed \(\$REAL_LOG\)"/);
    expect(run).toContain('[ "$NOTARIZE" = true ] && scripts/pinned-bun scripts/try/notary-failure.ts "$OUT/$REAL_LOG"');
    // The real build's arguments and verify's mode come from the plan's variables.
    expect(run).toContain('build "$OUT/$REAL_LOG" "${REAL_ARGS[@]}"');
    expect(run).toContain('"$WORK/real" "$ROOT" ${VERIFY_ARGS[@]+"${VERIFY_ARGS[@]}"}');
    // The twin's build and the upgrade pair's never get the profile.
    expect(run.indexOf('BUILD_NOTARY=""\n  SO=')).toBeGreaterThan(run.indexOf('timed "real build'));
    expect(run.indexOf('BUILD_NOTARY=""\n  SO=')).toBeLessThan(run.indexOf('timed "twin build'));
    // An unpublished release in out/dist is never built over, and only the try's own out/dist goes at the end.
    expect(run).toContain("an unpublished release may sit there");
    // Contents only: an empty or missing out/dist is no reason to refuse.
    expect(run).toContain('find "$DESKTOP/out/dist" "$MOSSOUT/dist" -mindepth 1 -maxdepth 1');
    expect(run.indexOf("OWN_DIST=true")).toBeLessThan(run.indexOf("trap cleanup EXIT"));
    expect(run).toContain('if [ "$OWN_DIST" = true ]; then rm -rf "$DESKTOP/out/dist" "$MOSSOUT/dist"; fi');
  });

  test("notary-failure.ts: the notary's answer from a failed build's log (electron-builder's app submission and the build's dmg lines), nothing for another failure", () => {
    const id = "2efe2717-52ef-43a5-96dc-0797e4ca1041";
    const log = [
      "12:00:01   ⨯ Failed to notarize via notarytool",
      "12:00:01 ",
      `12:00:01 {"id":"${id}","status":"Invalid","message":"Processing complete"}`,
      "12:00:01 ",
      "12:00:01 Diagnostics from notarytool log: {",
      `12:00:01   "jobId": "${id}", "status": "Invalid", "statusSummary": "Archive contains critical validation errors",`,
      '12:00:01   "issues": [{ "severity": "error", "path": "MOSS Code.zip/MOSS Code.app/Contents/Resources/daemon/moss-link", "message": "The binary is not signed." }]',
      "12:00:01 }",
      "12:00:09 release/build: notary: notarize MOSS's dmg: the network dropped during the submission (Error: The network connection was lost.): nothing was published; run it again once online",
    ].join("\n");
    expect(notaryFailureFromLog(log)).toEqual([
      `notarize an app: the notary answered Invalid (submission ${id}): Archive contains critical validation errors`,
      "  error: MOSS Code.zip/MOSS Code.app/Contents/Resources/daemon/moss-link: The binary is not signed.",
      "notarize MOSS's dmg: the network dropped during the submission (Error: The network connection was lost.): nothing was published; run it again once online",
    ]);
    // The script itself, on a file: the lines under one heading; nothing at all when the build failed for another reason.
    const dir = mkdtempSync(join(tmpdir(), "moss-notary-log-"));
    try {
      writeFileSync(join(dir, "refused.log"), log);
      writeFileSync(join(dir, "other.log"), "12:00:01 release/build: the identity scan found a hit\n");
      const refused = spawnSync(process.execPath, [join(DIR, "notary-failure.ts"), join(dir, "refused.log")], { encoding: "utf8" });
      expect([refused.status, refused.stdout.split("\n")[0], refused.stdout]).toEqual([0, "try: the notary's answer:", expect.stringContaining("  error: MOSS Code.zip/MOSS Code.app/Contents/Resources/daemon/moss-link")]);
      const other = spawnSync(process.execPath, [join(DIR, "notary-failure.ts"), join(dir, "other.log")], { encoding: "utf8" });
      expect([other.status, other.stdout]).toEqual([0, ""]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("run.sh: the upgrade pair, from the previous try's commit, on the twins under the watchdog", () => {
    const run = read("run.sh");
    expect(run).toContain("--upgrade-from <previous try's commit>");
    expect(run).toContain('git worktree add --detach "$WORK/old" "$UPWANT"');
    expect(run).toContain('accept "upgrade-old" --keep-state "$UPSTATE"');
    expect(run).toContain('accept "upgrade-new" --upgrade-from "$UPSTATE"');
    // The state dir and the old worktree go with the rest.
    expect(run).toContain('rm -rf "$UPSTATE"');
    expect(run).toContain('git worktree remove --force "$WORK/old"');
    expect(run).toContain("the upgrade pair (");
  });

  test("run.sh: the exit status is non-zero when any stage failed, and the summary names the stage", () => {
    const run = read("run.sh");
    // Every timed stage's exit status is kept, and each failure (but the previous try's older build at exit 1) is listed and sets the exit.
    expect(run).toContain('TIMES+=("$name|$(( $(date +%s) - t0 ))|$rc")');
    expect(run).toContain('FAILED+=("$n: exit $rc")');
    expect(run).toContain('[ "$n" = "acceptance upgrade-old" ] && [ "$rc" = 1 ] && continue');
    expect(run).toContain('echo "result: FAILED (exit 1); the stage(s) that set it:"');
    expect(run.trimEnd().split("\n").pop()).toBe('[ ${#FAILED[@]} = 0 ] && [ "$PROMPT" = false ]');
    expect(run).not.toContain('[ "$VERIFY" = 0 ]');
    // The upgrade pair's own failure is a timed stage's, so it is among them.
    expect(run).toContain('timed "upgrade pair (previous twin, kept or built, + two runs)" upgrade_pair');
  });

  // The summary's list and the exit status, run in bash on stand-in TIMES (the same lines as run.sh's, cut out of it).
  test("run.sh: the failed-stage list reads each stage's exit status, and a clean list exits 0", () => {
    const run = read("run.sh");
    const block = /^FAILED=\(\)\n[\s\S]*?^\[ "\$LEFT" = 0 \] \|\| FAILED\+=\(.*\)$/m.exec(run)?.[0];
    expect(block).toBeDefined();
    const go = (times: string[], left: number) => spawnSync("bash", ["-c", `TIMES=(${times.map((t) => `'${t}'`).join(" ")}); LEFT=${left}\n${block}\nfor f in "\${FAILED[@]}"; do echo "$f"; done; [ \${#FAILED[@]} = 0 ]`], { encoding: "utf8" });
    const ok = go(["real build (sign-only)|60|0", "acceptance run1|30|0", "acceptance upgrade-old|20|1"], 0);
    expect([ok.status, ok.stdout.trim()]).toEqual([0, ""]);
    const bad = go(["real build (sign-only)|60|0", "upgrade pair (previous twin, kept or built, + two runs)|20|1", "acceptance run2|5|1"], 0);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("upgrade pair (previous twin, kept or built, + two runs): exit 1");
    expect(bad.stdout).toContain("acceptance run2: exit 1");
    const left = go(["verify (static checks)|3|0"], 2);
    expect([left.status, left.stdout]).toEqual([1, "Launch Services: 2 of the try's copies still registered\n"]);
    expect(go(["acceptance upgrade-old|20|2"], 0).status).toBe(1);
  });

  test("run.sh: the twin pair is kept with its commit, unregistered, and the try that uses it deletes it", () => {
    const run = read("run.sh");
    expect(run).toContain('KEPTDIR="${KEEPTWIN:-$OUT/kept-twin}"');
    expect(run).toContain('printf \'%s\\n\' "$want" > "$KEPTDIR/BUILD-COMMIT"');
    expect(run).toMatch(/ditto "\$WORK\/twin\/MOSS Code\.app" "\$KEPTDIR\/MOSS Code\.app" && ditto "\$WORK\/twin\/MOSS\.app" "\$KEPTDIR\/MOSS\.app"/);
    expect(run).toContain('unregister_under "$KEPTDIR"');
    // The upgrade pair takes it, or builds as before and says why not; it is deleted after the pair, whatever the pair's result.
    expect(run).toContain('scripts/pinned-bun scripts/try/kept-twin.ts "$KEPTTWIN" "$UPWANT" "$TEAM"');
    expect(run).toContain("wasn't taken");
    expect(run.indexOf("build-upgrade-old-twin.log")).toBeGreaterThan(run.indexOf("kept-twin.ts"));
    expect(run).toContain('unregister_under "$KEPTTWIN"; rm -rf "$KEPTTWIN"');
    expect(run.indexOf('rm -rf "$KEPTTWIN"')).toBeGreaterThan(run.indexOf('timed "upgrade pair'));
    // The header says where, unregistered, deleted when.
    for (const w of ["where:", "unregistered:", "deleted:"]) expect(run).toContain(`#     ${w}`);
  });

  // looks_kept_twin itself, in bash on temp folders: only a folder holding a BUILD-COMMIT or a MOSS*.app is deleted by the try that uses it.
  test("run.sh: a --kept-twin folder is deleted only when it looks like a kept twin", () => {
    const run = read("run.sh");
    const fn = /^looks_kept_twin\(\) .*$/m.exec(run)?.[0];
    expect(fn).toBeDefined();
    expect(run).toContain('if looks_kept_twin "$KEPTTWIN"; then unregister_under "$KEPTTWIN"; rm -rf "$KEPTTWIN"');
    const root = mkdtempSync(join(tmpdir(), "moss-kept-looks-"));
    try {
      const probe = (dir: string) => spawnSync("bash", ["-c", `${fn}\nlooks_kept_twin "$1"`, "_", dir]).status;
      const empty = join(root, "empty"), other = join(root, "elsewhere"), withCommit = join(root, "c"), withApp = join(root, "a");
      for (const d of [empty, other, withCommit, join(withApp, "MOSS Code.app")]) mkdirSync(d, { recursive: true });
      writeFileSync(join(other, "notes.txt"), "x");
      writeFileSync(join(withCommit, "BUILD-COMMIT"), "abc\n");
      expect([probe(empty), probe(other), probe(withCommit), probe(withApp)]).toEqual([1, 1, 0, 0]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("run.sh and verify.sh count every registered MOSS copy beyond their folders, through ls-leftovers.ts, and the leftover count feeds the exit", () => {
    const run = read("run.sh");
    expect(run).toContain("scripts/try/ls-leftovers.ts --unregister");
    expect(run).toContain("LEFT=$((LEFT + OTHERLEFT))");
    expect(run.indexOf("ls-leftovers.ts")).toBeLessThan(run.indexOf("FAILED+=(\"Launch Services:"));
    expect(read("verify.sh")).toContain("scripts/try/ls-leftovers.ts");
    // A copy the try did not make (its line starts with "not the try's: ") is printed and not counted, in both scripts.
    for (const f of ["run.sh", "verify.sh"]) {
      const s = read(f);
      const arm = s.indexOf("\"not the try's: \"*)");
      expect(arm).toBeGreaterThan(-1);
      expect(s.slice(arm, s.indexOf(";;", arm))).not.toContain("+ 1");
    }
    // The release build unregisters each unzipped app before its folder goes, in a finally, at all three zip checks.
    const build = readFileSync(join(DIR, "..", "release", "build.ts"), "utf8");
    expect(build.split("      unregisterApps(unzipped);\n      rmSync(unzipped").length - 1).toBe(3);
  });

  test("watch.sh: runs the packaged acceptance on a copy, stops on a keychain prompt, and unregisters the copy", () => {
    const w = read("watch.sh");
    expect(w).toContain("scripts/acceptance/run.ts --app \"$COPY\"");
    expect(w).toContain("pgrep -x SecurityAgent");
    expect(w).toContain("security list-keychains -d user | shasum");
    expect(w).toContain('$LSR -u "$COPY"');
    expect(w).not.toContain("add-trusted-cert");
    // On a prompt it stops only what this run started (its pid and descendants), never every run on the Mac.
    expect(w).not.toMatch(/pgrep -f|pkill|killall/);
    expect(w).toContain('pgrep -P "$1"');
    expect(w).toContain("stop_run");
    expect(w).not.toMatch(/list-keychains[^\n]*-s\b/);
  });

  test("watch.sh: the lock screen's window is told from a keychain prompt by launchd's own line; without that line it counts as a prompt", () => {
    const fn = /^lock_screen\(\) \{\n[\s\S]*?^\}$/m.exec(read("watch.sh"))![0];
    const line = (service: string, pid: number) => `2026-12-25 07:29:18.808 Df launchd[1:34c2387] [${service} [${pid}]:] Successfully spawned SecurityAgent[${pid}] because ipc (mach)`;
    const says = (log: string) => Bun.spawnSync(["bash", "-c", `${fn.replace("/usr/bin/log show", "fake_log show")}\nsleep() { :; }\nfake_log() { printf '%s\\n' "$LOG"; }\nlock_screen 70301`], { env: { ...process.env, LOG: log } }).exitCode === 0;
    expect(says(line("system/com.apple.security.agent.login.00000000-0000-0000-0000-0000000186B6", 70301))).toBe(true);
    expect(says(line("gui/501/com.apple.security.agent.00000000-0000-0000-0000-0000000186B6", 70301))).toBe(false);
    expect(says(line("system/com.apple.security.agent.login.00000000-0000-0000-0000-0000000186B6", 70302))).toBe(false);
    expect(says("")).toBe(false);
  });

  test("verify.sh: the sign-only mode wants the sign-only mark and no staple, and never an out/dist", () => {
    const v = read("verify.sh");
    expect(v).toContain("MOSS-SIGN-ONLY-BUILD");
    expect(v).toContain("xcrun stapler validate");
    expect(v).toContain("*/out/dist");
    expect(v).toContain("scripts/release/disk-image.ts");
    expect(v).not.toContain("hdiutil attach");
  });

  test("verify.sh: the deno in both signed apps is held to its publisher's team, by the CI check's own --packaged mode, and a refusal fails the verify", () => {
    const v = read("verify.sh");
    expect(v).toContain('scripts/release/helper-programs-check.ts --packaged "$A" "$MA"');
    expect(v).toMatch(/\[ "\$pdx" = 0 \] && note "deno: .*\|\| bad "deno: /);
  });

  // The engine copy's set has a folder entry with a space in its name ("MOSS Screen.app"): the lines the check reads are `<name><TAB><requirement>`.
  test("verify.sh: the yt-dlp in both signed apps is held to MOSS's team, the hardened runtime and --verify --strict, and a refusal fails the verify", () => {
    const v = read("verify.sh");
    expect(v).toContain('scripts/release/helper-programs-check.ts --packaged-yt-dlp "$A" "$MA"');
    expect(v).toMatch(/\[ "\$ydx" = 0 \] && note "yt-dlp: .*\|\| bad "yt-dlp: /);
  });

  // fuse_lines itself, run in bash on @electron/fuses' read output: a fuse its enum doesn't know prints "undefined", and gets its place's name.
  test("verify.sh: every fuse line carries its name, the one the tool prints as undefined too", () => {
    const v = read("verify.sh");
    const fn = /^fuse_lines\(\) \{[\s\S]*?^\}$/m.exec(v)?.[0];
    expect(fn).toBeDefined();
    const names = ["RunAsNode", "EnableCookieEncryption", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments", "EnableEmbeddedAsarIntegrityValidation", "OnlyLoadAppFromAsar", "LoadBrowserProcessSpecificV8Snapshot", "GrantFileProtocolExtraPrivileges"];
    const state = ["Disabled", "Enabled", "Disabled", "Disabled", "Enabled", "Enabled", "Disabled", "Disabled"];
    const out = ["Analyzing app: MOSS Code.app", "Fuse Version: v1", ...names.map((n, i) => `  ${n} is ${state[i]}`), "  undefined is Enabled", "  undefined is Disabled"].join("\n");
    const r = spawnSync("bash", ["-c", `${fn}\nfuse_lines "fuse: "`], { input: out, encoding: "utf8" });
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines.slice(0, 8)).toEqual(names.map((n, i) => `fuse: ${n} is ${state[i]}`));
    expect(lines.slice(8)).toEqual(["fuse: WasmTrapHandlers is Enabled", "fuse: fuse #9 is Disabled"]);
    expect(r.stdout).not.toContain("undefined");
  });

  test("verify.sh: the dmg is mounted and let go of through disk-image.ts (diskutil image, hdiutil as its fallback)", () => {
    const v = read("verify.sh");
    expect(v).toContain('DI() { "$W/scripts/pinned-bun" "$W/scripts/release/disk-image.ts" "$@" >/dev/null; }');
    expect(v).toContain('DI attach "$MDMG" "$MM"');
    expect(v).toContain('DI detach "$M"');
  });

  test("verify.sh: the set's lines are tab-separated, so MOSS Screen.app is one name with its own requirement", () => {
    const v = read("verify.sh");
    const js = /^SET_LINES=\$\(cd "\$W" && scripts\/pinned-bun -e '([^']*)'\)$/m.exec(v)?.[1];
    expect(js).toBeDefined();
    const r = spawnSync(process.execPath, ["-e", js!], { cwd: join(DIR, "..", ".."), encoding: "utf8", env: process.env });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    const lines = r.stdout.trim().split("\n");
    for (const l of lines) expect([l, l.split("\t").length]).toEqual([l, 2]);
    const byName = new Map(lines.map((l) => l.split("\t") as [string, string]));
    expect([...byName.keys()]).toContain("moss-core");
    expect([...byName.keys()]).toContain("MOSS Screen.app");
    expect(byName.get("MOSS Screen.app")).toContain('identifier "com.waifucave.moss.screen"');
    expect(byName.get("moss-core")).toContain('identifier "com.waifucave.moss.core"');
  });

  // set_check itself, run in bash with a stand-in `codesign` (no signature is read, nothing is verified for real).
  test("verify.sh: set_check verifies each entry by its whole name, and holds a folder entry to the hardened runtime and no get-task-allow", () => {
    const v = read("verify.sh");
    const fn = /^set_check\(\) \{[\s\S]*?^\}$/m.exec(v)?.[0];
    expect(fn).toBeDefined();
    const root = mkdtempSync(join(tmpdir(), "moss-try-set-"));
    try {
      const res = join(root, "Resources");
      mkdirSync(join(res, "daemon", "MOSS Screen.app", "Contents"), { recursive: true });
      writeFileSync(join(res, "daemon", "moss-link"), "x");
      const script = [
        "set -u", 'note() { echo "$1"; }', 'bad() { echo "FAIL: $1"; }',
        "SET_LINES=$'moss-link\\treq-link\\nMOSS Screen.app\\treq-screen'",
        'codesign() { case "$*" in',
        '  *"--verify"*) echo "verify:$*" >> "$LOG"; [ "${VERIFY_OK:-1}" = 1 ];;',
        '  *"-dvvv"*) echo "CodeDirectory v=20500 size=1 flags=${FLAGS} hashes=1" >&2;;',
        '  *"--entitlements"*) printf "%s" "${ENTS}";;',
        "esac; }",
        fn!,
        'set_check "MOSS Code" "$RES"',
      ].join("\n");
      const run = (env: Record<string, string>) => {
        const log = join(root, "log");
        writeFileSync(log, "");
        const o = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C", RES: res, LOG: log, FLAGS: "0x10000(runtime)", ENTS: "", ...env } });
        return { out: o.stdout, status: o.status, log: readFileSync(log, "utf8") };
      };
      const ok = run({});
      expect(ok.status).toBe(0);
      expect(ok.out).not.toContain("FAIL");
      expect(ok.out).toContain("set: MOSS Code's daemon/ holds exactly the set the engine copy places (MOSS Screen.app moss-link )");
      expect(ok.out).toContain("set: MOSS Code's MOSS Screen.app meets the copy's code requirement");
      expect(ok.out).toContain("set: MOSS Code's MOSS Screen.app is hardened");
      expect(ok.out).toContain("set: MOSS Code's MOSS Screen.app has no get-task-allow");
      // The folder is verified by its whole path and its own requirement, the file by its own.
      expect(ok.log).toContain(`-R=req-screen ${res}/daemon/MOSS Screen.app`);
      expect(ok.log).toContain(`-R=req-link ${res}/daemon/moss-link`);
      // Hardened and entitlement checks are the folder's only.
      expect(ok.out).not.toContain("moss-link is hardened");
      expect(run({ FLAGS: "0x0(none)" }).out).toContain("FAIL: set: MOSS Code's MOSS Screen.app is not hardened");
      expect(run({ ENTS: "<key>com.apple.security.get-task-allow</key><true/>" }).out).toContain("FAIL: set: MOSS Code's MOSS Screen.app carries get-task-allow");
      expect(run({ VERIFY_OK: "0" }).out).toContain("FAIL: set: MOSS Code's MOSS Screen.app fails the copy's code requirement (req-screen)");
      // A folder missing from the app is a set that differs.
      rmSync(join(res, "daemon", "MOSS Screen.app"), { recursive: true });
      expect(run({}).out).toContain("FAIL: set: MOSS Code's daemon/ holds [moss-link ], the copy places [MOSS Screen.app moss-link ]");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the table: run.ts's seconds and shard columns are read past, the detail kept whole", () => {
    const rows = parseRunTable("| 3 | a bot turn gets the fake provider's reply | PASS    |     12.3 s | s2     | the reply came\n| 4 | x | FAIL    |        - | -      | it broke | badly\n");
    expect(rows).toEqual([{ n: 3, name: "a bot turn gets the fake provider's reply", status: "PASS", detail: "the reply came" }, { n: 4, name: "x", status: "FAIL", detail: "it broke | badly" }]);
  });

  test("the table: a row of the upgrade that had nothing to look at is no pass, and its reason is listed", () => {
    const rows = parseRunTable("| 15 | a chat the old build held is kept | NOT RUN |      0.0 s | -      | not run: the old build has no chats\n");
    expect(rows.map((r) => r.status)).toEqual(["NOT RUN"]);
    expect(formatTable([{ label: "up", rows }])).toContain("step 15 NOT RUN: not run: the old build has no chats (up)");
  });

  test("the table: a step per row, a run per column, a packaged-only block named as such, and the reasons once", () => {
    const rows = parseRunTable(RUN_OUT);
    expect(rows.map((r) => [r.n, r.status])).toEqual([[1, "PASS"], [13, "PASS"], [14, "BLOCKED"], [15, "FAIL"]]);
    expect(shownStatus(rows[2]!)).toBe("NOT RUN ON PACKAGED");
    expect(shownStatus({ n: 5, name: "x", status: "BLOCKED", detail: "the plugin isn't installed (step 4)" })).toBe("BLOCKED");
    expect(shownStatus({ n: 10, name: "x", status: "BLOCKED", detail: "not asserted on the old build (a feature of a newer build): the label" })).toBe("NOT ASSERTED ON OLD BUILD");
    const t = formatTable([{ label: "run1", rows }, { label: "run2", rows }, { label: "run3", rows: undefined }]);
    expect(t).toContain("| step");
    expect(t).toMatch(/\| 14 the bot's WebSearch[^\n]*\| NOT RUN ON PACKAGED \| NOT RUN ON PACKAGED \| NO OUTPUT/);
    expect(t).toContain("step 14 NOT RUN ON PACKAGED: a packaged core has no fake search backend");
    expect(t).toContain("(run1, run2)");
    expect(t).toContain("step 15 FAIL: 1 of 1: the shell didn't fill the window (run1, run2)");
    expect(t).toContain("run3: no run.out table");
  });
});
