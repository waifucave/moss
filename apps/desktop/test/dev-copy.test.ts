// The dev copy in MOSS Code Dev (src/main/index.ts): nothing stands beside its windows, whatever host state it hears, and its window draws
// the cards the router places in it, as for a host the engine gave up on.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

test("with a host of its own the dev copy's window leaves the pill to that host, and shows its cards itself", () => {
  const plan = mountPlan("code", undefined, "running", false);
  expect([plan.surfaces, fallbackMayDraw({ kind: "strip", program: "code", window: "main" }, plan.mainWindow)]).toEqual([false, true]);
});

test("the dev copy takes no key of the whole system and no install marker, the four-finger tap only while the installed MOSS doesn't run, and keeps the pill away beside the installed MOSS", () => {
  const source = readFileSync(join(import.meta.dir, "..", "src", "main", "index.ts"), "utf8");
  expect(source).toContain("if (tray !== undefined && !quiet && devCopy === undefined) newSessionKey.set(wantedKey);");
  expect(source).toContain("if (devCopy === undefined) newSessionKey.set(wantedKey);");
  expect(source.match(/newSessionKey\.set\(/g)?.length).toBe(2);
  expect(source).toContain("if (devCopy !== undefined && installedUp) return void fourFingerTap?.stop();");
  expect(source).toContain("if (tray !== undefined) syncFourFingerTap();");
  expect(source).toContain("if (packaged) writeInstallMarker(");
  // What the person places (a character) stays: it stands where nothing of the other's does.
  expect(source).toContain("if (!w.moves && besideInstalled()) return false;");
});
