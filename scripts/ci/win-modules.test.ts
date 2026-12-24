// scripts/ci/win-modules.ps1 and where the workflows use it: every job that sets MOSS's sandbox up on a Windows runner takes the
// image's own PowerShell toolkits off the machine's module folders first. A job that forgets it is not red, only slow (a setup of 13
// minutes for one, and 12 to 37 s at every account's reset), which nobody sees: so it is asked here.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
type Step = { run?: string; if?: string };
type Job = { "runs-on"?: string; steps?: Step[] };
const SETS_UP = /windows-fence\/(setup|first-run|standard-user)\.ps1/;
const flows = join(root, ".github", "workflows");
const jobs = readdirSync(flows).filter((f) => f.endsWith(".yml")).flatMap((f) =>
  Object.entries((Bun.YAML.parse(readFileSync(join(flows, f), "utf8")) as { jobs?: Record<string, Job> }).jobs ?? {}).map(([id, job]) => ({ at: `${f}:${id}`, steps: job.steps ?? [] })));
const first = (steps: Step[], what: RegExp) => steps.findIndex((s) => what.test(s.run ?? ""));

test("every job that sets the sandbox up runs win-modules.ps1 before it", () => {
  const using = jobs.filter((j) => first(j.steps, SETS_UP) !== -1);
  expect(using.map((j) => j.at)).toEqual(expect.arrayContaining(["ci.yml:acceptance-windows", "ci.yml:computers-windows", "windows-fence.yml:e2e", "windows-fence.yml:standard-user"]));
  for (const { at, steps } of using) {
    const modules = first(steps, /scripts\/ci\/win-modules\.ps1/);
    expect(modules, `${at} sets the sandbox up without win-modules.ps1`).toBeGreaterThan(-1);
    expect(modules, at).toBeLessThan(first(steps, SETS_UP));
  }
});

test("the script refuses off a GitHub-hosted runner before it moves anything, moves and never deletes, and leaves Windows' own modules", () => {
  const text = readFileSync(join(root, "scripts", "ci", "win-modules.ps1"), "utf8");
  const code = text.split("\n").filter((l) => !l.startsWith("#"));
  const refusal = code.findIndex((l) => l.includes("RUNNER_ENVIRONMENT"));
  expect(code[refusal]).toContain("github-hosted");
  for (const word of ["New-Item", "Move-Item"]) expect(code.findIndex((l) => l.includes(word))).toBeGreaterThan(refusal);
  expect(text).not.toContain("Remove-Item");
  expect(text).toContain("System32\\WindowsPowerShell");
  for (const own of ["PackageManagement", "PowerShellGet", "PSReadLine"]) expect(text).toContain(`"${own}"`);
});
