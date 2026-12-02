// scripts/ci/mac-quiet.sh and where ci.yml uses it: a macOS runner's own start-up work (Spotlight's indexing) is turned off first in the
// acceptance job only, and the script refuses anywhere but a GitHub macOS runner.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
type Step = { name?: string; run?: string; uses?: string; env?: Record<string, string> };
type Job = { "runs-on"?: string; steps?: Step[]; strategy?: { matrix?: { include?: Array<{ runner?: string }> } } };
const jobs = (Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;

test("the script refuses off a GitHub runner: not CI, not GITHUB_ACTIONS, or not Darwin", () => {
  const run = (env: Record<string, string>) => Bun.spawnSync(["bash", join(root, "scripts", "ci", "mac-quiet.sh")], { env: { PATH: process.env.PATH ?? "", ...env } });
  for (const env of [{}, { CI: "true" }, { GITHUB_ACTIONS: "true" }, { CI: "false", GITHUB_ACTIONS: "true" }]) {
    const r = run(env);
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("mac-quiet: refused");
    expect(r.stdout.toString()).toBe("");
  }
});

test("the acceptance job's first step after checkout turns Spotlight off without a wait; no other job runs the script", () => {
  const steps = jobs["acceptance"]!.steps!;
  expect(steps[0]!.uses).toContain("actions/checkout@");
  expect(steps[1]!.run).toBe("scripts/ci/mac-quiet.sh");
  expect(steps[1]!.env).toEqual({ MOSS_QUIET_MDUTIL: "1", MOSS_QUIET_MAX_S: "0" });
  expect(jobs["acceptance"]!["runs-on"]).toBe("macos-latest");
  const using = Object.entries(jobs).filter(([, j]) => (j.steps ?? []).some((s) => (s.run ?? "").includes("mac-quiet.sh"))).map(([n]) => n);
  expect(using).toEqual(["acceptance"]);
});
