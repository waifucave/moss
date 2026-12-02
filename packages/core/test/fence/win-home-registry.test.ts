// Rule 8d's guard (lanes PW and WA, the controller's three layers): this user's list of MOSS homes, written before a home's
// folder is made, and the three items of a home given lists of their own at each start. Against a fake disk and a fake
// icacls; the real runner's rows are in win-new-folders.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { mossHomesRegistryDir, mossHomesRegistryPath, protectHomeItemsWin, registeredMossHomesWin, registerMossHomeWin, touchesRegisteredHome, type HomeRegistryDeps } from "../../src/fence/win-home-registry";

const PROFILE = "C:\\Users\\p";
const SID = "S-1-5-21-1-2-3-1001";

function disk(files: Record<string, string | null> = {}) {
  const calls: string[][] = [];
  const order: string[] = [];
  const deps: HomeRegistryDeps = {
    read: (p) => (p in files ? files[p]! : ""),
    write: (p, t) => { order.push(`write ${win32.basename(p)}`); files[p] = t; return true; },
    run: (argv) => { calls.push([...argv]); order.push(`icacls ${win32.basename(argv[1]!)}`); return 0; },
    userSid: SID,
    systemRoot: "C:\\Windows",
    exists: (p) => p in files,
  };
  return { files, calls, order, deps };
}

describe("this user's list of MOSS homes", () => {
  test("a home is named once, after the list's folder is made the person's and SYSTEM's alone; names are only ever added", () => {
    const d = disk();
    expect(registerMossHomeWin(PROFILE, "C:\\Users\\p\\.moss", d.deps)).toBe(true);
    expect(d.order).toEqual(["icacls MOSS", "write homes.json"]);
    expect(d.calls[0]).toEqual(["C:\\Windows\\System32\\icacls.exe", mossHomesRegistryDir(PROFILE), "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"]);
    expect(registerMossHomeWin(PROFILE, "c:\\users\\P\\.moss\\", d.deps)).toBe(true);
    expect(registerMossHomeWin(PROFILE, "D:\\homes\\dev", d.deps)).toBe(true);
    expect(registeredMossHomesWin(PROFILE, d.deps)).toEqual(["C:\\Users\\p\\.moss", "D:\\homes\\dev"]);
  });

  test("a list that can't be read or isn't the list's shape: null, and it is never rewritten (no name dropped)", () => {
    for (const bad of [null, "{", JSON.stringify({ homes: ["relative\\x"] }), JSON.stringify({ homes: "C:\\x" })]) {
      const d = disk({ [mossHomesRegistryPath(PROFILE)]: bad });
      expect(registeredMossHomesWin(PROFILE, d.deps)).toBeNull();
      expect(registerMossHomeWin(PROFILE, "C:\\Users\\p\\.moss", d.deps)).toBe(false);
      expect(d.order.filter((x) => x.startsWith("write"))).toEqual([]);
    }
  });

  test("no SID, or icacls refusing the folder's list: nothing is written", () => {
    const a = disk();
    expect(registerMossHomeWin(PROFILE, "C:\\Users\\p\\.moss", { ...a.deps, userSid: null })).toBe(false);
    const b = disk();
    expect(registerMossHomeWin(PROFILE, "C:\\Users\\p\\.moss", { ...b.deps, run: () => 5 })).toBe(false);
    expect([...a.order, ...b.order].filter((x) => x.startsWith("write"))).toEqual([]);
  });

  test("a name is, is inside or holds a home of the list", () => {
    const inside = (p: string, r: string) => { const k = (x: string) => x.toLowerCase().replace(/[\\/]+$/, ""); return k(p) === k(r) || k(p).startsWith(`${k(r)}\\`); };
    const homes = ["C:\\Users\\p\\work\\mh"];
    expect(touchesRegisteredHome("C:\\Users\\p\\work", homes, inside)).toBe(true);
    expect(touchesRegisteredHome("C:\\Users\\p\\work\\mh", homes, inside)).toBe(true);
    expect(touchesRegisteredHome("C:\\Users\\p\\work\\mh\\run", homes, inside)).toBe(true);
    expect(touchesRegisteredHome("C:\\Users\\p\\workshop", homes, inside)).toBe(false);
  });
});

describe("a home's three items, given lists of their own at each start (layer 1)", () => {
  test("the run folder (inheriting to what is in it) and each secrets file there: inheritance off, the person alone", () => {
    const home = "C:\\Users\\p\\.moss";
    const d = disk({ [win32.join(home, "run")]: "", [win32.join(home, "secrets.enc")]: "" });
    expect(protectHomeItemsWin(home, d.deps)).toEqual([]);
    expect(d.calls).toEqual([
      ["C:\\Windows\\System32\\icacls.exe", win32.join(home, "run"), "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)F`],
      ["C:\\Windows\\System32\\icacls.exe", win32.join(home, "secrets.enc"), "/inheritance:r", "/grant:r", `*${SID}:F`],
    ]);
    expect(protectHomeItemsWin(home, { ...d.deps, run: () => 1 })).toEqual([win32.join(home, "run"), win32.join(home, "secrets.enc")]);
  });
});
