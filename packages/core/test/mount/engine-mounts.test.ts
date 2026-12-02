// The engine's mounts wired to the computer registry (src/mount/engine-mounts.ts, lane XC's engine slice 2): a change
// of the computers reaches the manager; this computer no longer main ends every mount; what each OS can have now.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerView } from "@waifucave/moss-protocol";
import { LiveMounts } from "../../src/fence/live-mounts";
import { deniesOutlivedEverything, deniesSinceFile, engineMounts, mountProfileDeniesInPlace, supportHere, thisComputerMountSupport, type OutlivedDeps } from "../../src/mount/engine-mounts";
import type { MountHandle } from "../../src/mount/manager";
import { hostOs } from "../../src/tree/names";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const view = (name: string, o: Partial<ComputerView> = {}) => ({ name, state: "online", isMain: false, ...o }) as unknown as ComputerView;

/** The record of the denies, made an hour before this computer's last restart. */
const restartedSince: OutlivedDeps = { now: () => 10_000_000, uptimeMs: () => 1_000_000, read: () => `${10_000_000 - 1_000_000 - 3_600_000}\n`, write: () => {} };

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
    // A `*` or `?` can't be spelt exactly: fail closed, with the reason.
    expect(mountProfileDeniesInPlace(join(home, "a*b"), hostOs())).toContain("can't spell exactly");
    // A `[`: MOSS's own profile spells it (a real-Seatbelt row), the agent runtime's renderers aren't run yet: refused.
    expect(mountProfileDeniesInPlace(join(home, "a[b]"), hostOs())).toContain("isn't yet proven to spell exactly");
  });

  test("the upgrade window: a session-scoped live folder waits for a restart after the first start that drew the denies (macOS); elsewhere nothing outlives the engine", () => {
    const files = new Map<string, string>();
    let now = 50_000_000;
    let uptime = 40_000_000; // booted at 10,000,000
    const d: OutlivedDeps = { now: () => now, uptimeMs: () => uptime, read: (p) => files.get(p), write: (p, t) => { if (files.has(p)) throw new Error("exists"); files.set(p, t); } };
    // The first start that draws them: recorded, and refused (an older engine's command may still run).
    expect(deniesOutlivedEverything("/m", "macos", d)).toContain("comes after this computer restarts");
    expect(files.get(deniesSinceFile("/m"))).toBe("50000000\n");
    // Another start, same boot: still refused; the record kept as it was.
    now = 60_000_000; uptime = 50_000_000;
    expect(deniesOutlivedEverything("/m", "macos", d)).toContain("comes after this computer restarts");
    expect(files.get(deniesSinceFile("/m"))).toBe("50000000\n");
    // After a restart (booted at 69,000,000): everything running began under the denies.
    now = 70_000_000; uptime = 1_000_000;
    expect(deniesOutlivedEverything("/m", "macos", d)).toBe(true);
    // A record that isn't a time: written again if it can be, refused either way.
    files.set(deniesSinceFile("/m"), "garbage");
    expect(deniesOutlivedEverything("/m", "macos", d)).not.toBe(true);
    // Linux (bubblewrap ends a command with the engine) and Windows: nothing to wait for here.
    expect(deniesOutlivedEverything("/m", "linux", d)).toBe(true);
    expect(deniesOutlivedEverything("/m", "windows", d)).toBe(true);
    expect(deniesSinceFile("/m")).toBe("/m/run/mount-homes-since");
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
      verify: () => true, outlived: restartedSince,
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
