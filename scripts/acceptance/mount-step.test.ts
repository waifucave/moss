// The computers unit's packaged form (mount-step.ts): its rows and the two variables that select it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { COMPUTERS_PAIR_STEP } from "./computers-step";
import { DISK_WATCH_EVERY_MS, MOUNT_CD_STEP, MOUNT_END_STEP, MOUNT_FILES_STEP, MOUNT_LIFE_STEP, MOUNT_NONE_STEP, PACKAGED_COMPUTERS_STEPS, packagedComputers, startDiskWatch } from "./mount-step";
import { units } from "./shards";

test("the packaged form's rows are the computers unit's own, in the unit's order: a command before pairing, the pairing, list, read and write, cd runs on Beta, Beta offline and back, the mount gone at the end", () => {
  expect([...PACKAGED_COMPUTERS_STEPS]).toEqual([MOUNT_NONE_STEP, COMPUTERS_PAIR_STEP, MOUNT_FILES_STEP, MOUNT_CD_STEP, MOUNT_LIFE_STEP, MOUNT_END_STEP]);
  const rows = units().find((u) => u.id === "computers")!.rows;
  for (const s of PACKAGED_COMPUTERS_STEPS) expect(rows).toContain(s);
});

test("neither variable: the source form; both: the folder and the helper; one alone is a setup problem", () => {
  expect(packagedComputers({})).toBeUndefined();
  expect(packagedComputers({ MOSS_ACCEPTANCE_PACKAGED_DAEMON: "", MOSS_ACCEPTANCE_PACKAGED_HELPER: "" })).toBeUndefined();
  expect(packagedComputers({ MOSS_ACCEPTANCE_PACKAGED_DAEMON: "/x/daemon", MOSS_ACCEPTANCE_PACKAGED_HELPER: "/x/daemon/moss-mount" })).toEqual({ dir: "/x/daemon", helper: "/x/daemon/moss-mount" });
  expect(packagedComputers({ MOSS_ACCEPTANCE_PACKAGED_DAEMON: "/x/daemon" })).toHaveProperty("problem");
  expect(packagedComputers({ MOSS_ACCEPTANCE_PACKAGED_HELPER: "/x/daemon/moss-mount" })).toHaveProperty("problem");
});

test("the disk watch beside the engines writes and flushes its own file every 250 ms and gives its count and its stall lines", async () => {
  const watch = startDiskWatch();
  await new Promise((r) => setTimeout(r, 1_600));
  const { writes, stalls } = await watch.stop();
  console.log(`row: ${writes} writes in about 1.6 s, stalls: ${stalls.length === 0 ? "none" : stalls.join(" | ")}`);
  expect(DISK_WATCH_EVERY_MS).toBe(250);
  expect(writes).toBeGreaterThanOrEqual(3);
  for (const s of stalls) expect(s).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z write\+flush \d+ ms/);
});

test("the packaged Windows pair uses the staged release sidecar without a second Cargo build on the acceptance disk", () => {
  const root = join(import.meta.dir, "../..");
  const jobs = (Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: { run?: string }[] }>;
  }).jobs;
  const commands = jobs["computers-windows-packaged"]!.steps.map(step => step.run ?? "");
  const stage = commands.findIndex(c => c.includes("bun scripts/ci/stage-packaged-windows.ts"));
  const setupBuild = commands.findIndex(c => c.includes("bun scripts/build-daemon.ts --target windows-x64"));
  const setup = commands.findIndex(c => c.includes("scripts/ci/windows-fence/setup.ps1"));
  const unit = commands.findIndex(c => c.includes("bun scripts/ci/acceptance-unit.ts computers"));
  expect(stage).toBeGreaterThanOrEqual(0);
  expect(setupBuild).toBeGreaterThan(stage);
  expect(setup).toBeGreaterThan(setupBuild);
  expect(unit).toBeGreaterThan(setup);
  expect(commands.join("\n")).not.toMatch(/\bcargo build\b/);
  for (const id of ["computers-windows", "computers-windows-packaged"]) {
    const steps = jobs[id]!.steps.map(step => step.run ?? "");
    const volume = steps.findIndex(c => c.includes("MOSS_ACCEPT_PAIR_TEMP=") && c.includes("DriveFormat -ne 'NTFS'"));
    expect(volume).toBeGreaterThanOrEqual(0);
    expect(steps.findIndex(c => c.includes("bun scripts/ci/acceptance-unit.ts computers"))).toBeGreaterThan(volume);
  }
  expect(readFileSync(join(root, "scripts/ci/stage-packaged-windows.ts"), "utf8")).toContain("LINK_BUILD, root, linkBuildEnv(");
});
