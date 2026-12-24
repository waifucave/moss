// scripts/ci/mac-quiet.sh and where ci.yml uses it: a macOS runner's own start-up work (Spotlight's indexing) is turned off first in the
// acceptance job, the upgrade pair's job and the preview-device job only, and the script refuses anywhere but a GitHub macOS runner. Only the
// acceptance job waits (up to 600 s): it lets the first simulator listing run to completion (the disk-image services' walk finishes inside
// this step, not during the rows) and then waits until the load and the named background services are actually quiet.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
type Step = { name?: string; run?: string; uses?: string; env?: Record<string, string> };
type Job = { "runs-on"?: string; steps?: Step[]; strategy?: { matrix?: { include?: Array<{ runner?: string }> } } };
const jobs = (Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;

test("the script refuses off a GitHub-hosted runner: not CI, not GITHUB_ACTIONS, no hosted mark (a pasted shell or act has the first two), a self-hosted one", () => {
  const run = (env: Record<string, string>) => Bun.spawnSync(["bash", join(root, "scripts", "ci", "mac-quiet.sh")], { env: { PATH: process.env.PATH ?? "", ...env } });
  const wrong: Array<Record<string, string>> = [{}, { CI: "true" }, { GITHUB_ACTIONS: "true" }, { CI: "false", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }, { CI: "true", GITHUB_ACTIONS: "true" }, { CI: "true", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }];
  for (const env of wrong) {
    const r = run(env);
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("mac-quiet: refused");
    expect(r.stdout.toString()).toBe("");
  }
});

test("the acceptance job's first step after checkout turns Spotlight off and waits up to 600 s for a quiet runner; the upgrade pair's and the preview-device job's turn it off without a wait; no other job runs the script", () => {
  for (const [id, runner, maxS] of [["acceptance", "macos-latest", "600"], ["acceptance-upgrade", "macos-latest", "0"], ["preview-device", "macos-26", "0"]] as const) {
    const steps = jobs[id]!.steps!;
    expect(steps[0]!.uses, id).toContain("actions/checkout@");
    expect(steps[1]!.run, id).toBe("scripts/ci/mac-quiet.sh");
    expect(steps[1]!.env, id).toEqual({ MOSS_QUIET_MDUTIL: "1", MOSS_QUIET_MAX_S: maxS });
    expect(jobs[id]!["runs-on"], id).toBe(runner);
  }
  const using = Object.entries(jobs).filter(([, j]) => (j.steps ?? []).some((s) => (s.run ?? "").includes("mac-quiet.sh"))).map(([n]) => n);
  expect(using.sort()).toEqual(["acceptance", "acceptance-upgrade", "preview-device"]);
});

// A waiting run first lets one simulator listing run to completion: the first simctl call is what waits while simdiskimaged mounts and walks
// the runtime images, so that work happens in this step instead of under the rows. The wait itself then needs both the mean load of the last 30 s under
// its bound and the named background services (the disk-image pair and Spotlight's own processes) under theirs, three samples running.
test("when it waits, the script runs the first simulator listing to completion and quiet means load and named services both low", () => {
  const text = readFileSync(join(root, "scripts", "ci", "mac-quiet.sh"), "utf8");
  expect(text).toContain("bounded 180 xcrun simctl runtime list");
  expect(text).toContain("MOSS_QUIET_NAMED_CPU");
  for (const name of ["simdiskimaged", "diskimagesiod", "mds_stores", "corespotlightd", "mdworker_shared"]) expect(text).toContain(name);
});

test("the script asks sudo without a prompt, refuses before any other command, and bounds its read-only listings", () => {
  const text = readFileSync(join(root, "scripts", "ci", "mac-quiet.sh"), "utf8");
  expect(text).toContain("sudo -n mdutil -a -i off");
  expect(text.split("\n").filter((l) => !l.startsWith("#") && /\bsudo\b/.test(l)).every((l) => l.includes("sudo -n"))).toBe(true);
  // The refusal is the first command (after `set -u`); every use of sudo, xcrun and launchctl comes after it.
  const code = text.split("\n").filter((l) => !l.startsWith("#"));
  const refusal = code.findIndex((l) => l.includes("RUNNER_ENVIRONMENT"));
  expect(refusal).toBeGreaterThan(-1);
  for (const word of ["sudo", "xcrun", "launchctl", "mdutil"]) expect(code.findIndex((l) => l.includes(word))).toBeGreaterThan(refusal);
  expect(text).toContain("bounded 5 xcrun simctl runtime list");
  expect(text).toContain("listing skipped");
});

// The wait's own loop on a clock and a load of its own: the one-minute load a system shows is the decaying average of what really runs.
function waitWith(running: (second: number) => number, start: number, max = 600): { waited: number; said: string } {
  const text = readFileSync(join(root, "scripts", "ci", "mac-quiet.sh"), "utf8");
  const recent = text.split("\n").find((l) => l.startsWith("recent() {"))!;
  const loop = text.slice(text.indexOf('started="$(date +%s)"'));
  const loads: string[] = [];
  for (let s = 0, l = start; s <= max + 60; s++) { loads.push(l.toFixed(2)); l = l * Math.exp(-1 / 60) + running(s) * (1 - Math.exp(-1 / 60)); }
  const dir = mkdtempSync(join(tmpdir(), "mac-quiet-"));
  try {
    writeFileSync(join(dir, "clock"), "0");
    writeFileSync(join(dir, "loads"), loads.join("\n"));
    const stubs = [
      "set -u", "bound=6; namedBound=10; max=" + max,
      `clock() { cat "${dir}/clock"; }`,
      "date() { clock; }", `sleep() { echo $(( $(clock) + $1 )) > "${dir}/clock"; }`,
      `load1() { sed -n "$(( $(clock) + 1 ))p" "${dir}/loads"; }`, "named_cpu() { echo 0.0; }", 'state() { echo "mac-quiet: $1"; }',
    ].join("\n");
    const r = spawnSync("/bin/bash", ["-c", `${stubs}\n${recent}\n${loop}`], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    return { waited: Number(/waited (\d+) s/.exec(r.stdout)?.[1] ?? Number.NaN), said: r.stdout };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a machine that is quiet after a stormy start isn't waited for until the old load has faded from the average", () => {
  expect(waitWith(() => 1.5, 70).waited).toBeLessThanOrEqual(60);
  // The storm goes on for its first two minutes: it is waited out, and then some.
  expect(waitWith((s) => (s < 120 ? 40 : 1.5), 70).waited).toBeGreaterThan(140);
  // A quarter of a minute between two bursts is no quiet.
  expect(waitWith((s) => (s < 200 && s % 40 > 15 ? 30 : 1), 70).waited).toBeGreaterThan(200);
});

test("a machine that never gets quiet is said so, at the limit", () => {
  const { waited, said } = waitWith(() => 20, 70, 300);
  expect(waited).toBe(300);
  expect(said).toContain("WARNING: still busy after 300 s (mean load of the last 30 s 20.0");
});
