// scripts/ci/mac-quiet.sh and where ci.yml uses it: a macOS runner's own start-up work (Spotlight's indexing) is turned off first in the
// acceptance job, the upgrade pair's job and the preview-device job only, and the script refuses anywhere but a GitHub macOS runner. Only the
// acceptance job waits (up to 600 s): it lets the first simulator listing run to completion (the disk-image services' walk finishes inside
// this step, not during the rows) and then waits until the load and the named background services are actually quiet.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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
// the runtime images, so that work happens in this step instead of under the rows. The wait itself then needs both the one-minute load under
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
