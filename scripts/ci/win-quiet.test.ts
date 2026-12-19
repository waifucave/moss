// scripts/ci/win-quiet.ps1 and where ci.yml uses it: on the Windows acceptance and computers jobs, before any unit runs, the runner's
// real-time file scanning is taken off the folders the job writes and executes from (the checkout — which holds the built engine under
// dist/daemon/windows-x64 — the temp folder, and the packaged engine's folder under LOCALAPPDATA), and real-time monitoring is turned off
// for the job, on the GitHub-hosted runner only. The script prints the Defender status before and after, so the job log shows what was set.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
type Step = { name?: string; run?: string; uses?: string; shell?: string };
type Job = { "runs-on"?: string; steps?: Step[] };
const jobs = (Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;

test("the Windows acceptance and computers jobs run win-quiet.ps1 right after checkout, before the unit; no other job runs it", () => {
  for (const id of ["acceptance-windows", "computers-windows", "computers-windows-packaged"]) {
    const steps = jobs[id]!.steps!;
    expect(steps[0]!.uses, id).toContain("actions/checkout@");
    const quiet = steps.findIndex((s) => (s.run ?? "").includes("win-quiet.ps1"));
    expect(quiet, id).toBe(1);
    expect(steps[quiet]!.shell, id).toBe("pwsh");
    const unit = steps.findIndex((s) => (s.run ?? "").includes("acceptance-unit.ts"));
    expect(unit, id).toBeGreaterThan(quiet);
    expect(jobs[id]!["runs-on"], id).toContain("windows");
  }
  const using = Object.entries(jobs).filter(([, j]) => (j.steps ?? []).some((s) => (s.run ?? "").includes("win-quiet.ps1"))).map(([n]) => n);
  expect(using.sort()).toEqual(["acceptance-windows", "computers-windows", "computers-windows-packaged"]);
});

test("the script refuses off a GitHub-hosted runner before any Defender command, excludes the work folders, turns real-time monitoring off, and prints the status before and after", () => {
  const text = readFileSync(join(root, "scripts", "ci", "win-quiet.ps1"), "utf8");
  const code = text.split("\n").filter((l) => !l.startsWith("#"));
  const refusal = code.findIndex((l) => l.includes("RUNNER_ENVIRONMENT"));
  expect(refusal).toBeGreaterThan(-1);
  expect(code[refusal]).toContain("github-hosted");
  for (const word of ["Add-MpPreference", "Set-MpPreference", "Get-MpComputerStatus", "Get-MpPreference"]) expect(code.findIndex((l) => l.includes(word))).toBeGreaterThan(refusal);
  expect(text).toContain("-ExclusionPath");
  expect(text).toContain("-DisableRealtimeMonitoring $true");
  expect(text).toContain("GITHUB_WORKSPACE");
  expect(text).toContain("RUNNER_TEMP");
  expect(text).toContain("MOSS Code");
});
