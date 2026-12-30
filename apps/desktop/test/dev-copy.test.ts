// The dev copy in MOSS Code Dev (src/main/index.ts): nothing stands beside its windows, whatever host state it hears, and its window draws
// the cards the router places in it, as for a host the engine gave up on.
import { expect, test } from "bun:test";
import { devCopyOf } from "@waifucave/moss-app-release/dev-copy";
import { fallbackMayDraw, mountPlan } from "../src/main/mount-plan";

test("the dev copy mounts none of the screen's surfaces once it hears the host absent, and its window shows its cards", () => {
  const devCopy = devCopyOf({ MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "abc1234" }, { packaged: false, profile: "dev" });
  for (const state of ["absent", "stopped"] as const) {
    const plan = mountPlan("code", undefined, state, devCopy !== undefined);
    expect(plan.surfaces).toBe(false);
    expect(plan.mainWindow).toBe(true);
    expect(fallbackMayDraw({ kind: "strip", program: "code", window: "main" }, plan.mainWindow)).toBe(true);
  }
  // A packaged app never is the dev copy: its surfaces stay.
  expect(devCopyOf({ MOSS_DEV_COPY: "1" }, { packaged: true, profile: "dev" })).toBeUndefined();
  expect(mountPlan("code", undefined, "absent", false).surfaces).toBe(true);
});
