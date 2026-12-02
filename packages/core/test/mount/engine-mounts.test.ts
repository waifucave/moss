// The engine's mounts wired to the computer registry (src/mount/engine-mounts.ts, lane XC's engine slice 2): a change
// of the computers reaches the manager; this computer no longer main ends every mount; what each OS can have now.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setMountHomesDrawn } from "../../src/fence/mount-homes";
beforeAll(() => setMountHomesDrawn(() => true));
afterAll(() => setMountHomesDrawn(() => false));
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerView } from "@waifucave/moss-protocol";
import { LiveMounts } from "../../src/fence/live-mounts";
import { engineMounts, mountProfileDeniesInPlace, supportHere, thisComputerMountSupport } from "../../src/mount/engine-mounts";
import type { MountHandle } from "../../src/mount/manager";
import { hostOs } from "../../src/tree/names";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const view = (name: string, o: Partial<ComputerView> = {}) => ({ name, state: "online", isMain: false, ...o }) as unknown as ComputerView;

describe("the engine's mounts", () => {
  test("what each OS can have now: none until its way lands; Linux with the launcher, macOS with its helper", () => {
    expect("none" in thisComputerMountSupport("linux")).toBe(true);
    expect("none" in thisComputerMountSupport("macos")).toBe(true);
    expect("none" in thisComputerMountSupport("windows")).toBe(true);
    expect(supportHere("linux", { linuxLauncher: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" } })).toEqual({ scope: "command" });
    expect(supportHere("macos", { macosHelper: "/Applications/MOSS.app/Contents/Helpers/moss-mount" })).toEqual({ scope: "session" });
  });

  test("the profile half of the hard guard is drawn from the settings every caller starts from", () => {
    if (process.platform === "win32") { expect(mountProfileDeniesInPlace("C:\\m", "windows")).not.toBe(true); return; }
    const home = realpathSync(mkdtempSync(join(tmpdir(), "engine-mounts-")));
    dirs.push(home);
    expect(mountProfileDeniesInPlace(home, hostOs())).toBe(true);
    // A home with `[` in its path: spelt exactly (escaped as the runtime's settings do), so still true.
    expect(mountProfileDeniesInPlace(join(home, "a[b]"), hostOs())).toBe(true);
    // A `*` or `?` can't be spelt exactly: fail closed, with the reason.
    expect(mountProfileDeniesInPlace(join(home, "a*b"), hostOs())).toContain("can't spell exactly");
    // The denies not drawn (this computer has no mount support): never true.
    setMountHomesDrawn(() => false);
    try { expect(mountProfileDeniesInPlace(home, hostOs())).not.toBe(true); } finally { setMountHomesDrawn(() => true); }
  });

  test("the registry's changes reach the manager; this computer no longer main ends every mount", async () => {
    if (process.platform === "win32") return; // no session-scoped mount there yet (the guard says none)
    const scratch = join(realpathSync(mkdtempSync(join(tmpdir(), "engine-mounts-"))), "scratch");
    dirs.push(join(scratch, ".."));
    mkdirSync(scratch);
    let computers = [view("Alpha", { isMain: true }), view("Studio")];
    const listeners: (() => void)[] = [];
    const registry = { list: () => computers, self: () => computers[0]!, watch: (fn: () => void) => { listeners.push(fn); return () => {}; } };
    const ended: string[] = [];
    const live = new LiveMounts();
    const { manager } = engineMounts({
      os: hostOs(), mossHome: join(scratch, ".."), registry, live, support: () => ({ scope: "session" }),
      verify: () => true,
      starter: { byHandle: true, start: async () => ({ mountId: "m_00000001", gone: new Promise<string>(() => {}), end: async (r: string) => { ended.push(r); } }) satisfies MountHandle },
    });
    manager.attach("s1", scratch);
    expect((await manager.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
    computers = [computers[0]!, view("Studio", { state: "offline" })];
    listeners.forEach((f) => f());
    await Bun.sleep(1);
    expect(ended).toEqual(["Studio is off"]);
    computers = [view("Alpha", { isMain: true }), view("Studio")];
    listeners.forEach((f) => f());
    await manager.prepare("s1");
    computers = [view("Alpha", { isMain: false }), view("Studio")];
    listeners.forEach((f) => f());
    await Bun.sleep(1);
    expect(ended).toEqual(["Studio is off", "this computer is no longer main"]);
    expect(live.points()).toEqual([]);
  });
});
