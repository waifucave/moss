// The dev copy in MOSS Code Dev (src/main/index.ts's `islandGone`): no island, whatever host state it hears, and the window draws
// the cards the router leaves with no surface (its fallback card), as for a host the engine gave up on.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { devCopyOf } from "@waifucave/moss-app-release/dev-copy";
import { fallbackHere, fallbackMayDraw, mountPlan } from "../src/main/mount-plan";

test("the dev copy's window mounts no island once it hears the host absent, and shows the island's cards itself", () => {
  const devCopy = devCopyOf({ MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "abc1234" }, { packaged: false, profile: "dev" });
  const islandGone = devCopy !== undefined;
  for (const state of ["absent", "stopped"] as const) {
    const plan = mountPlan("code", undefined, state, islandGone);
    expect(plan.surfaces).toBe(false);
    expect(plan.mainWindow).toBe(true);
    const here = fallbackHere(plan, islandGone);
    expect(fallbackMayDraw({ kind: "elsewhere" }, here)).toBe(true);
    expect(fallbackMayDraw({ kind: "island" }, here)).toBe(true);
  }
  // A packaged app never is the dev copy: its island stays.
  expect(devCopyOf({ MOSS_DEV_COPY: "1" }, { packaged: true, profile: "dev" })).toBeUndefined();
  expect(mountPlan("code", undefined, "absent", false).surfaces).toBe(true);
});

test("with a host of its own the dev copy's window leaves the island and its cards to that host", () => {
  const plan = mountPlan("code", undefined, "running", false);
  expect([plan.surfaces, fallbackMayDraw({ kind: "island" }, fallbackHere(plan, false))]).toEqual([false, false]);
});

test("the dev copy takes no key of the whole system and no install marker, the four-finger tap only while the installed MOSS doesn't run, and keeps the island and the pill away beside the installed MOSS", () => {
  const source = readFileSync(join(import.meta.dir, "..", "src", "main", "index.ts"), "utf8");
  expect(source).toContain("if (tray !== undefined && !quiet && devCopy === undefined) newSessionKey.set(wantedKey);");
  expect(source).toContain("if (devCopy === undefined) newSessionKey.set(wantedKey);");
  expect(source.match(/newSessionKey\.set\(/g)?.length).toBe(2);
  expect(source).toContain("if (devCopy !== undefined && installedHostUp()) return void fourFingerTap?.stop();");
  expect(source).toContain("if (tray !== undefined) syncFourFingerTap();");
  expect(source).toContain("if (packaged) writeInstallMarker(");
  // What the person places (a character) stays: it stands where nothing of the other's does.
  expect(source).toContain("if (!w.moves && besideInstalled()) return false;");
});
