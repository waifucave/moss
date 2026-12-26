// scripts/ci/lane against a stand-in `gh` that answers from canned JSON (through the `--jq` expression the script passes, so the
// script's own jq runs for real): the scoped start, `result`, `wait`'s fallback when the run's job list answers HTTP 502, and `rerun`'s
// single retry. Nothing here reaches GitHub or the network.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const LANE = join(import.meta.dir, "lane");
const FAKE_GH = `#!/bin/bash
echo "$*" >> "$FAKE_LOG"
fix="$FAKE_FIX"
jq_expr=""; path=""
args=("$@")
[ "$1" = api ] && { shift; while [ $# -gt 0 ]; do case "$1" in --paginate) shift ;; --jq) jq_expr="$2"; shift 2 ;; -*) shift ;; *) path="$1"; shift ;; esac; done
  case "$path" in
    */actions/runs/*/jobs*) [ -n "\${FAKE_JOBS_502:-}" ] && { echo "gh: HTTP 502" >&2; exit 1; }; src="$fix/jobs.json" ;;
    */commits/*/check-runs*) src="$fix/check-runs.json" ;;
    */check-runs/*/annotations) src="$fix/annotations.json" ;;
    */actions/runs/*) src="$fix/run.json" ;;
    */actions/jobs/*) src="$fix/job.json" ;;
    *) echo "fake gh: no fixture for $path" >&2; exit 1 ;;
  esac
  jq -rc "$jq_expr" "$src"; exit $? ; }
set -- "\${args[@]}"
case "$1 $2" in
  "run list") jq_expr=""; while [ $# -gt 0 ]; do [ "$1" = --jq ] && jq_expr="$2"; shift; done; jq -rc "$jq_expr" "$fix/runlist.json" ;;
  "run view") jq_expr=""; while [ $# -gt 0 ]; do [ "$1" = --jq ] && jq_expr="$2"; shift; done; jq -rc "$jq_expr" "$fix/runview.json" ;;
  "run rerun") exit 0 ;;
  "workflow run") n=$(( 99 + $(grep -c '^workflow run' "$FAKE_LOG") )); printf '[{"databaseId":%s,"headSha":"%s"}]' "$n" "$FAKE_SHA" > "$fix/runlist.json"; exit 0 ;;
  *) echo "fake gh: unexpected: $*" >&2; exit 1 ;;
esac
`;

let dir: string;
let repo: string;
let origin: string;
let sha: string;
let fixDir: string;

const sh = (cmd: string[], cwd: string) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

// The pinned Bun's cache folder as scripts/pinned-bun works it out for the account's own HOME: a test under a throwaway HOME hands it on
// (pinned-bun refuses a throwaway HOME with no MOSS_BUN_CACHE, and the gate runs it to read what a change needs).
// (the account's own home from the user database, not $HOME, which a throwaway HOME replaces)
const ACCOUNT_HOME = Bun.spawnSync(["bash", "-c", "eval echo ~$(id -un)"], { stdout: "pipe", env: { PATH: "/usr/bin:/bin" } }).stdout.toString().trim();
const DEFAULT_BUN_CACHE = process.platform === "darwin" ? join(ACCOUNT_HOME, "Library", "Caches", "moss-bun") : join(process.env.XDG_CACHE_HOME ?? join(ACCOUNT_HOME, ".cache"), "moss-bun");
// (the test preload points MOSS_BUN_CACHE at a throwaway folder: the account's own cache is the one that holds the pinned Bun; a runner with none uses what is set)
const REAL_BUN_CACHE = existsSync(DEFAULT_BUN_CACHE) ? DEFAULT_BUN_CACHE : (process.env.MOSS_BUN_CACHE ?? DEFAULT_BUN_CACHE);

function lane(args: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(["bash", LANE, ...args], {
    cwd: repo, stdout: "pipe", stderr: "pipe",
    env: { ...process.env, MOSS_BUN_CACHE: REAL_BUN_CACHE, PATH: `${join(dir, "bin")}:${process.env.PATH}`, FAKE_FIX: fixDir, FAKE_SHA: sha, FAKE_LOG: join(dir, "gh.log"), LANE_TEST_POLL: "0", LANE_TEST_RETRY_SLEEP: "0", LANE_TEST_WAIT_POLL: "0", ...env },
  });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

const check = (run: string, id: number, name: string, conclusion: string | null, status = "completed") => ({
  id, name, status, conclusion, started_at: "2026-11-24T10:00:00Z", completed_at: conclusion === null ? null : "2026-11-24T10:07:00Z",
  html_url: `https://github.com/o/r/actions/runs/${run}/job/${id}`,
});

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lane-test-"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), FAKE_GH);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  origin = join(dir, "origin.git");
  repo = join(dir, "repo");
  sh(["git", "init", "--bare", "-b", "main", origin], dir);
  sh(["git", "init", "-b", "lane-int/moss", repo], dir);
  sh(["git", "remote", "add", "origin", origin], repo);
  writeFileSync(join(repo, "a.txt"), "1");
  sh(["git", "add", "a.txt"], repo);
  sh(["git", "commit", "-m", "base"], repo);
  sh(["git", "push", "origin", "lane-int/moss"], repo);
  sh(["git", "fetch", "origin"], repo);
  sh(["git", "checkout", "-b", "lane/x"], repo);
  writeFileSync(join(repo, "b.txt"), "2");
  sh(["git", "add", "b.txt"], repo);
  sh(["git", "commit", "-m", "lane/g change"], repo);
  sha = sh(["git", "rev-parse", "HEAD"], repo);
  fixDir = join(dir, "fix");
  mkdirSync(fixDir);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixtures(over: { conclusion?: string; attempt?: number; scope?: string }) {
  const jobs = [
    check("100", 1, "changes", "success"), check("100", 2, "names and layout", "success"), check("100", 3, "typecheck", "success"),
    check("100", 4, "acceptance · examples", over.conclusion ?? "failure"), check("100", 5, "acceptance · chain", "success"),
    check("100", 6, "swift (WinterBrowserHost)", "skipped"), check("100", 7, "lane gate", over.conclusion ?? "failure"), check("100", 8, "gate", "success"),
  ];
  writeFileSync(join(fixDir, "jobs.json"), JSON.stringify({ jobs }));
  writeFileSync(join(fixDir, "check-runs.json"), JSON.stringify({ check_runs: [...jobs, check("200", 20, "ios", "success"), check("200", 21, "ios · package tests", "failure")] }));
  writeFileSync(join(fixDir, "annotations.json"), JSON.stringify(over.scope === undefined ? [] : [{ title: "scope", message: over.scope }, { title: "", message: "Process completed with exit code 1." }]));
  writeFileSync(join(fixDir, "run.json"), JSON.stringify({ head_sha: sha, status: "completed", run_attempt: over.attempt ?? 1, conclusion: over.conclusion ?? "failure" }));
  writeFileSync(join(fixDir, "job.json"), JSON.stringify({ steps: [{ name: "Acceptance · examples", conclusion: "failure" }] }));
  writeFileSync(join(fixDir, "runlist.json"), JSON.stringify([{ databaseId: 100, headSha: sha }]));
  writeFileSync(join(fixDir, "runview.json"), JSON.stringify({ status: "completed", conclusion: over.conclusion ?? "failure", url: "https://github.com/o/r/actions/runs/100", headSha: sha }));
}

const SCOPE = "SCOPED RUN: 5 of 22 areas ran, 17 skipped as untouched; 1 of 25 acceptance units (2 file(s) changed since abc; a manual scoped run). Ran: typecheck scripts acceptance. Skipped as untouched: workspaces daemon.";

describe("lane start", () => {
  test("a lane's own branch is started as an OWN run from its merge-base with the integration branch; --scoped, --all and --only are not", () => {
    fixtures({});
    writeFileSync(join(fixDir, "runlist.json"), "[]"); // no run of this commit yet: the fake's `workflow run` makes one
    const mergeBase = sh(["git", "merge-base", "HEAD", "origin/lane-int/moss"], repo);
    writeFileSync(join(dir, "gh.log"), "");
    const r = lane(["start"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain(`own run: your own checks for your changes since ${mergeBase.slice(0, 9)}`);
    expect(r.err).toContain("NOT a full run");
    expect(r.out).toContain("run 100");
    const log = readFileSync(join(dir, "gh.log"), "utf8");
    expect(log).toContain(`workflow run ci.yml --ref lane/x -f only=all -f scope=own -f base=${mergeBase}`);

    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    const scoped = lane(["start", "--scoped"]);
    // no --why on a lane/** branch: it says plainly that the run will be an own run (the workflow decides and says so in its scope line)
    expect(scoped.err).toContain("no --why: the scoped run you asked for will be an OWN run");
    expect(scoped.err).toContain(`own run: your own checks for your changes since ${mergeBase.slice(0, 9)}`);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain(`-f only=all -f scope=scoped -f base=${mergeBase}`);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).not.toContain("-f why=");

    // with a reason it is asked as scoped, and the reason goes to the workflow
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    const reasoned = lane(["start", "--scoped", "--why", "the probe"]);
    expect(reasoned.err).not.toContain("no --why");
    expect(reasoned.err).toContain(`scoped run (why: the probe): your changes since ${mergeBase.slice(0, 9)}`);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain(`-f only=all -f scope=scoped -f base=${mergeBase} -f why=the probe`);
    // --why is for --scoped and --all only, and needs text
    expect(lane(["start", "--why", "x"]).code).toBe(2);
    expect(lane(["start", "--scoped", "--why", " "]).code).toBe(2);

    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    // every start says what --all leaves out
    expect(lane(["start", "--all"]).err).toContain("no --why: the all run you asked for will be an OWN run");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    expect(lane(["start", "--all"]).err).toContain("parked areas (swift: the old Chrome extension's native host; cowork: Cowork's launcher and libkrun queue): run ONLY when their own sources changed");
    // --all runs every area but the parked ones; the base goes too, so those take their own sources from the lane's diff.
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain(`-f only=all -f scope=all -f base=${mergeBase}`);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).not.toContain("parked=true");

    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    lane(["start", "--parked"]);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain(`-f scope=own -f base=${mergeBase} -f parked=true`);

    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    lane(["start", "--only", "acceptance"]);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("-f only=acceptance -f scope=all");
  });

  test("with no integration branch to count from, it starts everything (fail closed)", () => {
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    const r = lane(["start"], { LANE_BASE_REF: "origin/lane-int/no-such-branch" });
    expect(r.err).toContain("no usable merge-base with origin/lane-int/no-such-branch: running every job");
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("-f scope=all -f parked=true");
  });

  test("what the changes are counted from can only be an integration branch or main: HEAD, your own branch and any other ref are refused", () => {
    for (const ref of ["HEAD", "origin/lane/x", "lane/x", "origin/lane-int/", "origin/other", "origin/main-not"]) {
      writeFileSync(join(dir, "gh.log"), "");
      const r = lane(["start"], { LANE_BASE_REF: ref });
      expect([ref, r.code]).toEqual([ref, 2]);
      expect(r.err).toContain("it can only be origin/lane-int/<name> or origin/main");
      expect(readFileSync(join(dir, "gh.log"), "utf8")).not.toContain("workflow run");
    }
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    expect(lane(["start"], { LANE_BASE_REF: "origin/main" }).err).not.toContain("it can only be");
  });

  test("a branch with no change of its own since the merge-base starts EVERY job and says so (a scoped run over nothing checks nothing)", () => {
    sh(["git", "checkout", "-b", "lane/same", "origin/lane-int/moss"], repo);
    try {
      const same = sh(["git", "rev-parse", "HEAD"], repo);
      writeFileSync(join(dir, "gh.log"), "");
      writeFileSync(join(fixDir, "runlist.json"), "[]");
      const r = lane(["start"], { FAKE_SHA: same });
      expect(r.err).toContain("NO CHANGED FILE since the merge-base");
      expect(r.err).toContain("starts EVERY job");
      const log = readFileSync(join(dir, "gh.log"), "utf8");
      expect(log).toContain("-f scope=all");
      expect(log).not.toContain("base=");
    } finally { sh(["git", "checkout", "lane/x"], repo); }
  });

  test("a branch cut before the path-map check existed is told to merge the tip; one that has the check is not", () => {
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    const without = lane(["start"]);
    expect(without.err).toContain("cut before the path-map check");
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true });
    writeFileSync(join(repo, "scripts", "ci", "test-reads.test.ts"), "// the check\n");
    sh(["git", "add", "scripts/ci/test-reads.test.ts"], repo);
    sh(["git", "commit", "-q", "-m", "the check"], repo);
    try {
      expect(lane(["start"]).err).not.toContain("cut before the path-map check");
    } finally { sh(["git", "reset", "-q", "--hard", "HEAD~1"], repo); }
  });

  test("lane wait warns loudly over a run that counted zero changed files", () => {
    fixtures({ scope: "SCOPED RUN: 1 of 22 areas ran, 21 skipped as untouched; 0 of 25 acceptance units (0 file(s) changed since abc; a manual scoped run)" });
    const r = lane(["wait", "100"]);
    expect(r.out).toContain("WARNING: this run counted ZERO changed files");
  });

  test("a shallow checkout starts everything and says why: its merge-base cannot be trusted", () => {
    const shallow = join(dir, "shallow");
    sh(["git", "clone", "--depth", "1", "--branch", "lane-int/moss", `file://${origin}`, shallow], dir);
    sh(["git", "checkout", "-b", "lane/shallow"], shallow);
    writeFileSync(join(shallow, "c.txt"), "3");
    sh(["git", "add", "c.txt"], shallow);
    sh(["git", "commit", "-m", "x"], shallow);
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    const r = Bun.spawnSync(["bash", LANE, "start"], { cwd: shallow, stdout: "pipe", stderr: "pipe", env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, FAKE_FIX: fixDir, FAKE_SHA: sha, FAKE_LOG: join(dir, "gh.log"), LANE_TEST_POLL: "0" } });
    expect(r.stderr.toString()).toContain("this checkout is shallow");
    const log = readFileSync(join(dir, "gh.log"), "utf8");
    expect(log).toContain("-f scope=all -f parked=true");
    expect(log).not.toContain("base=");
  });

  test("--at-once starts one own run and cannot be mixed with a different scope", () => {
    fixtures({});
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    expect(lane(["start", "--at-once", "--keep"]).code).toBe(0);
    for (const extra of [["--all"], ["--scoped"], ["--only", "acceptance"]]) expect(lane(["start", "--at-once", ...extra]).code).toBe(2);
    const calls = readFileSync(join(dir, "gh.log"), "utf8").split("\n").filter((l) => l.startsWith("workflow run "));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("-f scope=own");
    expect(calls[0]).toContain("-f at_once=true");
    expect(calls[0]).toContain("-f keep=true");
  });

  test("an unknown option is refused", () => {
    expect(lane(["start", "--wide"]).code).toBe(2);
  });

  test("own: --areas and --units go to the run; --areas is for an own run only, --units for an own or an acceptance run", () => {
    fixtures({});
    sh(["git", "push", "-q", "-f", "origin", "HEAD:refs/heads/lane/x"], repo); // (an earlier row pushed a commit it then took back)
    const mergeBase = sh(["git", "merge-base", "HEAD", "origin/lane-int/moss"], repo);
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    expect(lane(["start", "--areas", "packages,installers", "--units", "cards"]).code).toBe(0);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain(`-f only=all -f scope=own -f base=${mergeBase} -f areas=packages,installers -f units=cards`);
    for (const args of [["--scoped", "--areas", "packages"], ["--all", "--areas", "packages"], ["--scoped", "--units", "cards"], ["--areas"]]) {
      writeFileSync(join(dir, "gh.log"), "");
      const r = lane(["start", ...args]);
      expect([args.join(" "), r.code]).toEqual([args.join(" "), 2]);
      expect(readFileSync(join(dir, "gh.log"), "utf8")).not.toContain("workflow run");
    }
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    expect(lane(["start", "--only", "acceptance", "--units", "cards"]).code).toBe(0);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("-f only=acceptance -f scope=all -f units=cards");
  });

  test("--only takes a comma list: one run per item, each as one --only run starts", () => {
    fixtures({});
    sh(["git", "push", "-q", "-f", "origin", "HEAD:refs/heads/lane/x"], repo); // (an earlier row pushed a commit it then took back)
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    const r = lane(["start", "--only", "acceptance,acceptance-windows"]);
    expect(r.code).toBe(0);
    const log = readFileSync(join(dir, "gh.log"), "utf8");
    expect(log).toContain("workflow run ci.yml --ref lane/x -f only=acceptance -f scope=all");
    expect(log).toContain("workflow run ci.yml --ref lane/x -f only=acceptance-windows -f scope=all");
    expect(r.out).toContain("run 100");
    expect(r.out).toContain("run 101");
    expect(lane(["start", "--only", "acceptance,nope"]).code).toBe(2);
    // An --only with no value (the last argument, or an empty list) is refused at once, never a loop or a run of nothing.
    expect(lane(["start", "--only"]).code).toBe(2);
    expect(lane(["start", "--only", ""]).code).toBe(2);
    expect(lane(["start", "--only", ","]).code).toBe(2);
  });

  test("--only acceptance-upgrade starts the upgrade pair's run, and --from names its old build (only there)", () => {
    fixtures({});
    sh(["git", "push", "-q", "-f", "origin", "HEAD:refs/heads/lane/x"], repo);
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    expect(lane(["start", "--only", "acceptance-upgrade", "--from", "try-31"]).code).toBe(0);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("workflow run ci.yml --ref lane/x -f only=acceptance-upgrade -f scope=all -f from=try-31");
    expect(lane(["start", "--only", "acceptance", "--from", "try-31"]).code).toBe(2);
    expect(lane(["start", "--from", "try-31"]).code).toBe(2);
  });

  test("--only macos starts the macOS job alone, for the core's test files --units names", () => {
    fixtures({});
    sh(["git", "push", "-q", "-f", "origin", "HEAD:refs/heads/lane/x"], repo);
    writeFileSync(join(dir, "gh.log"), "");
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    expect(lane(["start", "--only", "macos", "--units", "packages/core/test/platform/keychain.darwin.test.ts"]).code).toBe(0);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("workflow run ci.yml --ref lane/x -f only=macos -f scope=all -f units=packages/core/test/platform/keychain.darwin.test.ts");
  });

  test("the usage names the own run as the default, the other scopes, and that the phone apps have workflows of their own", () => {
    const r = lane([]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("The run is an OWN run (the default)");
    expect(r.err).toContain("--scoped");
    expect(r.err).toContain("--areas a,b");
    expect(r.err).toContain("The phone apps (MOSS, MOSS Code) have workflows of their own, not ci.yml");
  });
});

describe("lane wait and result", () => {
  test("short reports progress without a green exit, including a failure before other jobs finish", () => {
    fixtures({ conclusion: "success" });
    const running = (short: string | null, unit: string | null) => {
      writeFileSync(join(fixDir, "runview.json"), JSON.stringify({ status: "in_progress", conclusion: null }));
      writeFileSync(join(fixDir, "jobs.json"), JSON.stringify({ jobs: [
        check("100", 1, "short tests", short, short ? "completed" : "in_progress"), check("100", 2, "unit", unit, unit ? "completed" : "queued"),
        check("100", 3, "long build", null, "in_progress"), check("100", 4, "lane gate", "success"),
      ] }));
      return lane(["short", "100"]);
    };
    const early = running("success", "success");
    expect(early.out).toContain("short part green, long part still running: long build");
    expect(early.code).toBe(3);
    const red = running(null, "failure");
    expect(red.out).toContain("red: unit (failure)");
    expect(red.code).toBe(1);
    expect(running(null, null).code).toBe(3);
    expect(running("skipped", "success").code).toBe(3);
  });

  test("a green lane gate cannot stand for a green run. The skipped typecheck alternative is not the selected one", () => {
    for (const state of ["success", "failure", "in_progress", "cancelled"]) {
      fixtures({ conclusion: "success" });
      writeFileSync(join(fixDir, "jobs.json"), JSON.stringify({ jobs: [
        check("100", 1, "typecheck", "skipped"), check("100", 2, "typecheck", "success"), check("100", 3, "short tests", "success"),
        check("100", 4, "lane gate", "success"), check("100", 5, "gate", "success"), check("100", 6, "windows", state === "in_progress" ? null : state, state),
      ] }));
      const wait = lane(["wait", "100"]);
      expect(wait.out).not.toContain("suites did not run");
      expect(wait.code).toBe(state === "success" ? 0 : 1);
      expect(lane(["short", "100"]).code).toBe(state === "success" ? 0 : 1);
    }
  });

  test("wait prints the jobs, the gate and the scope; a scoped red is still red", () => {
    fixtures({ scope: SCOPE });
    const r = lane(["wait"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("failure\t7m\tacceptance · examples");
    expect(r.out).not.toContain("swift (WinterBrowserHost)");
    expect(r.out).toContain("lane gate: failure");
    expect(r.out).toContain(`scope: ${SCOPE}`);
    expect(r.out).toContain("this is a SCOPED run");
  });

  test("wait of a green scoped run says the green is scoped", () => {
    fixtures({ conclusion: "success", scope: SCOPE });
    const r = lane(["wait"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("lane gate: success");
    expect(r.out).toContain("SCOPED");
  });

  test("wait of a green OWN run says it is the lane's own checks and not a full run", () => {
    fixtures({ conclusion: "success", scope: "OWN RUN, NOT A FULL RUN: a diff of test files only: each file's own job, nothing that builds or packages; 5 of 27 areas ran; no macOS leg (no changed file names macOS); no Windows leg (no changed file names Windows); 0 of 29 acceptance units; the merge queue's full run checks the rest (1 file(s) changed since abc; a lane's own run)" });
    const r = lane(["wait"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("this is an OWN run");
    expect(r.out).toContain("It is NOT a full run");
    expect(r.out).not.toContain("this is a SCOPED run");
  });

  test("a full run's green does not carry the warning, and a run with no scope annotation says it reports none", () => {
    fixtures({ conclusion: "success", scope: "FULL RUN: every area, 25 of 25 acceptance units (a push to an integration branch runs everything). Ran: all." });
    expect(lane(["wait"]).out).not.toContain("this is a SCOPED run");
    fixtures({ conclusion: "success" });
    expect(lane(["wait"]).out).toContain("scope: not reported by this run");
  });

  test("when the run's job list answers HTTP 502, wait reads the commit's check-runs of that run instead", () => {
    fixtures({ scope: SCOPE });
    const r = lane(["wait"], { FAKE_JOBS_502: "1" });
    expect(r.err).toContain("the run's job list did not answer: reading the check-runs");
    expect(r.out).toContain("failure\t7m\tacceptance · examples");
    expect(r.out).toContain("lane gate: failure");
    // The other workflow's checks on the same commit (run 200) are not this run's.
    expect(r.out).not.toContain("ios · package tests");
  });

  test("result prints the gate and every check that is not green, per run, from the check-runs alone", () => {
    fixtures({ scope: SCOPE });
    const r = lane(["result", sha], { FAKE_JOBS_502: "1" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("run 100: 7 checks, 1 skipped");
    expect(r.out).toContain("  lane gate: failure");
    expect(r.out).toContain("  gate: success");
    expect(r.out).toContain("  failure\tacceptance · examples");
    expect(r.out).toContain("run 200: 2 checks, 0 skipped (no gate in it: not a ci.yml run)");
    expect(r.out).toContain("  failure\tios · package tests");
    expect(r.out).toContain(`scope: ${SCOPE}`);
  });

  test("result of a green run says every other check passed", () => {
    fixtures({ conclusion: "success" });
    expect(lane(["result", sha]).out).toContain("every other check: success");
  });
});

describe("lane rerun", () => {
  test("runs only the failed jobs of a finished red run, once", () => {
    fixtures({ attempt: 1 });
    writeFileSync(join(dir, "gh.log"), "");
    const r = lane(["rerun"]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("run rerun 100 --failed");
  });

  test("a second rerun, a green run and a run still running are refused", () => {
    fixtures({ attempt: 2 });
    writeFileSync(join(dir, "gh.log"), "");
    expect(lane(["rerun"]).code).toBe(2);
    expect(lane(["rerun"]).err).toContain("already run again (attempt 2)");
    expect(readFileSync(join(dir, "gh.log"), "utf8")).not.toContain("run rerun");
    fixtures({ attempt: 1, conclusion: "success" });
    expect(lane(["rerun"]).err).toContain("passed: nothing to run again");
    fixtures({ attempt: 1 });
    writeFileSync(join(fixDir, "run.json"), JSON.stringify({ head_sha: sha, status: "in_progress", run_attempt: 1, conclusion: null }));
    expect(lane(["rerun"]).err).toContain("is in_progress");
  });
});

test("lane start --keep asks for a run nothing newer ends, for a run of any kind", () => {
  fixtures({});
  writeFileSync(join(fixDir, "runlist.json"), "[]");
  writeFileSync(join(dir, "gh.log"), "");
  expect(lane(["start", "--keep"]).code).toBe(0);
  expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("-f keep=true");
  for (const [args, asks] of [[["--all", "--why", "x"], "scope=all"], [["--only", "acceptance-windows"], "only=acceptance-windows"]] as const) {
    writeFileSync(join(fixDir, "runlist.json"), "[]");
    writeFileSync(join(dir, "gh.log"), "");
    expect(lane(["start", ...args, "--keep"]).code).toBe(0);
    const log = readFileSync(join(dir, "gh.log"), "utf8");
    expect([asks, log.includes(asks), log.includes("-f keep=true")]).toEqual([asks, true, true]);
  }
});

test("lane start ends what the new head makes stale after its push and before it starts the run, naming the kinds it starts", () => {
  const text = readFileSync(LANE, "utf8"), at = (x: string) => { const i = text.indexOf(x); expect([x, i > 0]).toEqual([x, true]); return i; };
  const push = at('*) git push origin "HEAD:refs/heads/$branch"'), room = at('make-room --ref "$branch" --sha "$sha" --starts "$onlys"'), run = at(`gh workflow run ci.yml --ref "$branch" "\${args[@]}"`);
  expect([push < room, room < run]).toEqual([true, true]);
});

describe("lane gate", () => {
  const OWN = "CI · all · own";
  const run = (id: number, headSha: string, status: string, conclusion: string | null, over: { event?: string; title?: string; createdAt?: string } = {}) => ({
    databaseId: id, headSha, status, conclusion, event: over.event ?? "workflow_dispatch", displayTitle: over.title ?? OWN,
    createdAt: over.createdAt ?? `2026-12-15T10:${String(id % 60).padStart(2, "0")}:00Z`, url: `https://github.com/o/r/actions/runs/${id}`,
  });
  const put = (runs: unknown[]) => writeFileSync(join(fixDir, "runlist.json"), JSON.stringify(runs));
  let base: string;
  let gsha: string; // lane/g: one commit of a note (no acceptance unit needed); lane/gp: one commit of a plugin's file (a scoped run picks every unit)
  let gpsha: string;
  let gssha: string; // lane/gs: one commit of the shell plugin's code (the `moss` unit and the window units press on it, on macOS, Linux and Windows)
  beforeAll(() => {
    base = sh(["git", "merge-base", "HEAD", "origin/lane-int/moss"], repo);
    for (const [br, file] of [["lane/g", "notes.md"], ["lane/gp", "plugins/zz/zz.ts"], ["lane/gs", "plugins/moss/plugins/shell/client/zz.ts"]] as const) {
      sh(["git", "checkout", "-q", "-b", br, base], repo);
      mkdirSync(join(repo, dirname(file)), { recursive: true });
      writeFileSync(join(repo, file), "x");
      sh(["git", "add", file], repo);
      sh(["git", "commit", "-q", "-m", `${br} change`], repo);
      sh(["git", "push", "-q", "-f", "origin", br], repo);
      const head = sh(["git", "rev-parse", "HEAD"], repo);
      if (br === "lane/g") gsha = head; else if (br === "lane/gp") gpsha = head; else gssha = head;
    }
    sh(["git", "checkout", "-q", "lane/x"], repo);
    sh(["git", "fetch", "-q", "origin"], repo);
  });
  const gate = (args: string[] = [], branch = "lane/g") => lane(["gate", ...args, branch]);
  // The fixtures of a finished own run whose lane gate job annotated the acceptance units it ran (ci.yml's "scope units" notice).
  const fx = (over: { conclusion?: string; scope?: string }, units: string[] | "none" | "unreported" = "none") => {
    fixtures(over);
    const anns: unknown[] = [{ title: "scope", message: over.scope ?? SCOPE }];
    if (units !== "unreported") anns.push({ title: "scope units", message: `acceptance units: ${units === "none" ? "none" : JSON.stringify(units)}` });
    writeFileSync(join(fixDir, "annotations.json"), JSON.stringify(anns));
  };

  // One gate to a row: each asks git and the change planner for real, which is most of a row's time.
  const FULL = { title: "CI · all · all" };
  const integrationTip = () => sh(["git", "rev-parse", "origin/lane-int/moss"], repo);

  test("a red full run of the integration branch is said before every landing, with the merges since the last green one", () => {
    fx({ conclusion: "success" });
    const tip = integrationTip();
    put([run(100, gsha, "completed", "success"), run(50, tip, "completed", "failure", FULL), run(40, base, "completed", "success", FULL), run(51, tip, "completed", "cancelled", FULL)]);
    const red = gate();
    expect(red.code).toBe(0); // (said, not refused: whose red it is, is for whoever lands to judge)
    expect(red.out).toContain(`FULL RUN OF lane-int/moss IS RED: 50 on ${tip.slice(0, 10)}`);
    expect(red.out).toContain(`the merges since the last green one (40 on ${base.slice(0, 10)})`);
  });

  test("a green full run of the integration branch is said with the commit it ran on", () => {
    fx({ conclusion: "success" });
    const tip = integrationTip();
    put([run(100, gsha, "completed", "success"), run(50, tip, "completed", "success", FULL)]);
    expect(gate().out).toContain(`full run of lane-int/moss: green (50 on ${tip.slice(0, 10)}`);
  });

  test("no finished full run of the integration branch: the gate says none can be read", () => {
    fx({ conclusion: "success" });
    put([run(100, gsha, "completed", "success")]);
    expect(gate().out).toContain("full run of lane-int/moss: none finished that can be read");
  });

  test("an own run started with --keep is an own run to the gate", () => {
    fx({ conclusion: "success" }); put([run(100, gsha, "completed", "success", { title: "CI · all · own · kept" })]);
    expect(gate().out).toContain("own run 100: completed / success");
  });

  test("no own run at all: non-zero, and it says so", () => {
    fx({}); put([]);
    const r = gate();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("own run: NONE on this head");
    expect(r.out).toContain("no green own run");
  });

  test("a queued, an in-progress and a cancelled own run are not a finished run: non-zero", () => {
    fx({ conclusion: "cancelled" });
    for (const [st, con] of [["queued", null], ["in_progress", null], ["completed", "cancelled"]] as const) {
      put([run(100, gsha, st, con)]);
      const r = gate();
      expect(r.code, st).not.toBe(0);
      expect(r.out, st).toContain("no finished own run on this head");
    }
  });

  test("an own run on an older head is named with the commits since, and is not taken as the run of the head", () => {
    fx({}); put([run(90, base, "completed", "success")]);
    const r = gate();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`own run on an older head: 90 on ${base.slice(0, 10)} (1 commit(s) since)`);
    expect(r.out).toContain("lane/g change"); // the commits after the last green own run
  });

  test("an own run finished red: exit 0, the red jobs and the scope are listed, skipped jobs are not", () => {
    fx({ conclusion: "failure", scope: SCOPE }); put([run(100, gsha, "completed", "failure")]);
    const r = gate();
    expect(r.code).toBe(0);
    expect(r.out).toContain("own run 100: completed / failure");
    expect(r.out).toContain("red: acceptance · examples  (job 4)");
    expect(r.out).toContain("red: lane gate  (job 7)");
    expect(r.out).not.toContain("swift (WinterBrowserHost)");
    expect(r.out).toContain("scope: SCOPED RUN");
    expect(r.out).toContain("no green own run");
  });

  test("a finished green own run on the head: exit 0 and nothing after it", () => {
    fx({ conclusion: "success" }); put([run(100, gsha, "completed", "success")]);
    const r = gate();
    expect(r.code).toBe(0);
    expect(r.out).toContain("no red job, none cut off, none cancelled or never started");
    expect(r.out).toContain("none, it is on this head");
  });

  test("cancelled and never-started jobs are listed; the commits after the last green own run are listed", () => {
    fx({ conclusion: "failure" });
    const jobs = [check("100", 1, "typecheck", "success"), check("100", 2, "macos", "cancelled"), check("100", 3, "link", null, "queued"), check("100", 4, "lane gate", "failure")];
    writeFileSync(join(fixDir, "jobs.json"), JSON.stringify({ jobs }));
    put([run(100, gsha, "completed", "failure", { createdAt: "2026-12-15T11:00:00Z" }), run(90, base, "completed", "success", { createdAt: "2026-12-15T09:00:00Z" })]);
    const r = gate();
    expect(r.code).toBe(0);
    expect(r.out).toContain("cut off (started, then stopped: its time limit, or a cancel): macos  (job 2, ran 7m)");
    expect(r.out).toContain("not run (queued): link  (job 3)");
    expect(r.out).toContain(`commits after the last green own run (90 on ${base.slice(0, 10)})`);
    expect(r.out).toContain("lane/g change");
  });

  test("a push run, a scoped or full run and an acceptance run on the head are never taken as the own run", () => {
    fx({ conclusion: "success" });
    put([run(100, gsha, "completed", "success", { event: "push", title: "" }), run(101, gsha, "completed", "success", { title: "CI · all · scoped" }),
      run(102, gsha, "completed", "success", { title: "CI · all · all" }), run(103, gsha, "completed", "success", { title: "CI · acceptance-windows · all" })]);
    const r = gate();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("own run: NONE on this head");
    expect(r.out).not.toContain("own run 10");
  });

  test("the newest finished own run of the head is the one read", () => {
    fx({ conclusion: "cancelled" }); // (a run cancelled by hand: its lane gate job did not run)
    put([run(105, gsha, "completed", "cancelled", { createdAt: "2026-12-15T12:00:00Z" }), run(104, gsha, "completed", "success", { createdAt: "2026-12-15T11:00:00Z" }), run(103, gsha, "completed", "failure", { createdAt: "2026-12-15T10:00:00Z" })]);
    const r = gate();
    expect(r.code).toBe(0);
    expect(r.out).toContain("own run 104: completed / success");
  });

  test("a cancelled own run reads cancelled, in gate and in wait", () => {
    fx({ conclusion: "cancelled" });
    put([run(100, gsha, "completed", "cancelled")]);
    expect(gate().out).toContain("own run 100: cancelled  ");
    expect(lane(["wait", "100"]).out).toContain("lane gate: cancelled (a newer");
  });

  const SHELL_OWN = ["window-1", "window-2", "window-3", "cards", "moss"];
  const winRun = (sha: string) => run(101, sha, "completed", "failure", { title: "CI · acceptance-windows · all" });

  test("a shell change whose own run skipped the moss unit fails the gate and names it", () => {
    fx({ conclusion: "success" }, ["window-1", "window-2", "window-3", "cards"]); put([run(100, gssha, "completed", "success"), winRun(gssha)]);
    const r = gate([], "lane/gs");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("NOT RUN though the change needs them: moss");
  });

  test("a gate over missing units passes with --why, and says so in its first line", () => {
    fx({ conclusion: "success" }, ["chain"]); put([run(100, gssha, "completed", "success"), winRun(gssha)]);
    const r = gate(["--why", "the merge queue's run covers them"], "lane/gs");
    expect(r.code).toBe(0);
    expect(r.out.split("\n")[0]).toContain("the merge queue's run covers them");
    expect(r.out).toContain("NOT RUN though the change needs them:");
  });

  test("a plugin change whose only extra units come from the scoped run's fail-closed pick passes, with a note", () => {
    fx({ conclusion: "success" }, ["chain"]); put([run(100, gpsha, "completed", "success")]);
    const r = gate([], "lane/gp");
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("NOT RUN");
    expect(r.out).toContain("note: a full scoped run would also pick:");
  });

  test("a shell change that ran every unit it presses on, on Windows too, passes; a note's diff needs none", () => {
    fx({ conclusion: "success" }, SHELL_OWN); put([run(100, gssha, "completed", "success"), winRun(gssha)]);
    const all = gate([], "lane/gs");
    expect(all.code).toBe(0);
    expect(all.out).toContain("every unit the change needs was run by the own run");
    expect(all.out).toContain("acceptance-windows (moss): run 101 finished");
    fx({ conclusion: "success" }, "none"); put([run(100, gsha, "completed", "success")]);
    const note = gate();
    expect(note.code).toBe(0);
    expect(note.out).toContain("the units whose own sources it touches): none");
  });

  test("a shell change with no Windows acceptance run of the moss unit on its head fails the gate; --why passes it", () => {
    fx({ conclusion: "success" }, SHELL_OWN); put([run(100, gssha, "completed", "success")]);
    const r = gate([], "lane/gs");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("NOT RUN on Windows though the change needs them: moss");
    expect(gate(["--why", "windows run is red for another reason"], "lane/gs").code).toBe(0);
  });

  test("an own run that does not report the units it ran cannot show them: non-zero", () => {
    fx({ conclusion: "success" }, "unreported"); put([run(100, gssha, "completed", "success")]);
    const r = gate([], "lane/gs");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("the own run does not report which it ran");
  });

  test("gate works from a detached checkout (a merge tree): it reads the named branch, not the checked-out one", () => {
    fx({ conclusion: "success" }, "none"); put([run(100, gsha, "completed", "success")]);
    sh(["git", "checkout", "-q", "--detach"], repo);
    try {
      const r = gate();
      expect(r.err).not.toContain("detached HEAD");
      expect(r.code).toBe(0);
      expect(r.out).toContain("own run 100: completed / success");
    } finally { sh(["git", "checkout", "-q", "lane/x"], repo); }
  });

  // A job cut off by its own time limit makes the whole run read "cancelled" (run 49812140955: the gallery hit its limit, the lane gate job still ran).
  const cutOffRun = (gateConclusion: string | null) => [
    check("100", 1, "typecheck", "success"), check("100", 2, "gallery", "cancelled"), check("100", 3, "acceptance · media", "failure"),
    check("100", 4, "computers unit · windows", "failure"),
    { ...check("100", 5, "link · linux", null), conclusion: "cancelled", started_at: null, completed_at: null },
    check("100", 6, "lane gate", gateConclusion), check("100", 7, "gate", gateConclusion),
  ];

  test("a run that reads cancelled only because a job hit its time limit is finished: reds, cut off and not run are listed in three groups", () => {
    fx({ conclusion: "cancelled" });
    writeFileSync(join(fixDir, "jobs.json"), JSON.stringify({ jobs: cutOffRun("failure") }));
    put([run(100, gsha, "completed", "cancelled")]);
    const r = gate();
    expect(r.code).toBe(0);
    expect(r.out).toContain("own run 100: completed / cancelled (a job hit its time limit");
    expect(r.out).toContain("red: acceptance · media  (job 3)");
    expect(r.out).toContain("red: computers unit · windows  (job 4)");
    expect(r.out).toContain("cut off (started, then stopped: its time limit, or a cancel): gallery  (job 2, ran 7m)");
    expect(r.out).toContain("not run (cancelled): link · linux  (job 5)");
    expect(r.out).not.toContain("no finished own run");
    // wait reads it the same way: not "a newer run superseded it"
    const w = lane(["wait", "100"]);
    expect(w.out).toContain("its lane gate ran");
    expect(w.out).not.toContain("cancelled (a newer");
  });

  test("a run somebody cancelled (its lane gate did not run) is still not a finished run", () => {
    fx({ conclusion: "cancelled" });
    writeFileSync(join(fixDir, "jobs.json"), JSON.stringify({ jobs: cutOffRun("cancelled") }));
    put([run(100, gsha, "completed", "cancelled")]);
    const r = gate();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("no finished own run on this head");
  });

  test("when the unit list cannot be read, the gate prints the error and stays non-zero", () => {
    fx({ conclusion: "success" }, "none"); put([run(100, gsha, "completed", "success")]);
    const r = lane(["gate", "lane/g"], { MOSS_BUN_CACHE: join(dir, "no-such-cache"), MOSS_BUN_RELEASES: "http://127.0.0.1:1" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("could not be worked out here");
    expect(r.out).toContain("The error:");
  });

  test("--why passes anyway with the reason in the first line", () => {
    fx({}); put([]);
    const r = gate(["--why", "docs only, no run needed"]);
    expect(r.code).toBe(0);
    expect(r.out.split("\n")[0]).toContain("docs only, no run needed");
  });

  test("a branch that is not on origin, and no branch at all, are refused", () => {
    fx({});
    expect(lane(["gate", "lane/none"]).code).not.toBe(0);
    expect(lane(["gate"]).code).not.toBe(0);
  });

  test("the usage names gate", () => {
    expect(lane([]).err).toContain("scripts/ci/lane gate");
  });
});
