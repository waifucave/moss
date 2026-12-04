// The computers unit's packaged form (mount-step.ts): its rows and the two variables that select it.
import { expect, test } from "bun:test";
import { COMPUTERS_PAIR_STEP } from "./computers-step";
import { MOUNT_CD_STEP, MOUNT_END_STEP, MOUNT_FILES_STEP, MOUNT_LIFE_STEP, MOUNT_NONE_STEP, PACKAGED_COMPUTERS_STEPS, packagedComputers } from "./mount-step";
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
