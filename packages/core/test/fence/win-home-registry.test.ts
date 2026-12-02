// Rule 8d's guard (lanes PW and WA, the controller's three layers): this user's list of MOSS homes, written before a home's
// folder is made, under a lock, read back; and a home's items given lists of their own at each start. On a temp folder with a
// fake icacls; the real runner's rows are in win-new-folders.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrivateFileSync, MOSS_HOME_ITEMS, mossHomesRegistryFile, protectHomeItemsWin, registerMossHomeWin, registryStateWin, touchesRegisteredHome, type HomeRegistryDeps } from "../../src/fence/win-home-registry";
import { BOT_READ_DENIED } from "../../src/contracts/fence";

const SID = "S-1-5-21-1-2-3-1001";
const made: string[] = [];
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-homes-"))); made.push(d); return d; };
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function icacls() {
  const calls: string[][] = [];
  const deps: HomeRegistryDeps = { run: (argv) => { calls.push([...argv]); return 0; }, userSid: SID, systemRoot: "C:\\Windows", ownList: () => false };
  return { calls, deps };
}

describe("this user's list of MOSS homes", () => {
  test("a home is named once, after the list's folder is given its own list; names are only ever added; the file is made with its own list", () => {
    const dir = join(temp(), "MOSS");
    const { calls, deps } = icacls();
    expect(registerMossHomeWin(dir, "C:\\Users\\p\\.moss", deps)).toBe(true);
    expect(calls[0]).toEqual(["C:\\Windows\\System32\\icacls.exe", dir, "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "/L"]);
    expect(calls[1]!.slice(2)).toEqual(["/inheritance:r", "/grant:r", `*${SID}:F`, "*S-1-5-18:F", "/L"]);
    expect(calls[1]![1]!.endsWith(".tmp")).toBe(true);
    expect(registerMossHomeWin(dir, "c:\\users\\P\\.moss\\", deps)).toBe(true);
    expect(registerMossHomeWin(dir, "D:\\homes\\dev", deps)).toBe(true);
    expect(registryStateWin(dir)).toEqual({ kind: "ok", homes: ["C:\\Users\\p\\.moss", "D:\\homes\\dev"] });
    expect(readdirSync(dir).sort()).toEqual(["homes.json"]);
  });

  test("a list that is there and doesn't parse: moved aside under a dated name, made again from this home", () => {
    for (const bad of ["{", "", JSON.stringify({ homes: ["relative\\x"] }), JSON.stringify({ homes: "C:\\x" })]) {
      const dir = join(temp(), "MOSS");
      mkdirSync(dir, { recursive: true });
      writeFileSync(mossHomesRegistryFile(dir), bad);
      expect(registryStateWin(dir)).toEqual({ kind: "damaged" });
      expect(registerMossHomeWin(dir, "C:\\Users\\p\\.moss", { ...icacls().deps, now: () => new Date("2026-12-02T10:00:00Z") })).toBe(true);
      expect(registryStateWin(dir)).toEqual({ kind: "ok", homes: ["C:\\Users\\p\\.moss"] });
      expect(readFileSync(join(dir, "homes.json.damaged-2026-12-02T10-00-00-000Z"), "utf8")).toBe(bad);
    }
  });

  test("no SID, or icacls refusing the folder's list: nothing is written", () => {
    const dir = join(temp(), "MOSS");
    expect(registerMossHomeWin(dir, "C:\\Users\\p\\.moss", { ...icacls().deps, userSid: null })).toBe(false);
    expect(registerMossHomeWin(dir, "C:\\Users\\p\\.moss", { ...icacls().deps, run: () => 5 })).toBe(false);
    expect(existsSync(mossHomesRegistryFile(dir))).toBe(false);
  });

  test("a stale lock (a process that died holding it) is taken over; a live one is waited for, then given up", () => {
    const dir = join(temp(), "MOSS");
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${mossHomesRegistryFile(dir)}.lock`, "1");
    expect(registerMossHomeWin(dir, "C:\\a", { ...icacls().deps, lockWaitMs: 100, staleLockMs: 60_000 })).toBe(false);
    expect(registerMossHomeWin(dir, "C:\\a", { ...icacls().deps, lockWaitMs: 100, staleLockMs: 0 })).toBe(true);
    expect(existsSync(`${mossHomesRegistryFile(dir)}.lock`)).toBe(false);
  });

  test("three engines registering at once, a few hundred times: every name is there", async () => {
    const dir = join(temp(), "MOSS");
    const N = 120;
    const mod = join(import.meta.dir, "../../src/fence/win-home-registry.ts");
    const script = (who: string) => `
      const { registerMossHomeWin } = require(${JSON.stringify(mod)});
      let bad = 0;
      for (let i = 0; i < ${N}; i++) if (!registerMossHomeWin(${JSON.stringify(dir)}, "C:\\\\homes\\\\${who}-" + i, { run: () => 0, userSid: "S-1-5-21-1" })) bad++;
      console.log("bad=" + bad);`;
    const procs = ["a", "b", "c"].map((w) => Bun.spawn([process.execPath, "-e", script(w)], { stdout: "pipe", stderr: "pipe" }));
    const outs = await Promise.all(procs.map(async (p) => { await p.exited; return (await new Response(p.stdout).text()).trim(); }));
    expect(outs).toEqual(["bad=0", "bad=0", "bad=0"]);
    const s = registryStateWin(dir);
    expect(s.kind).toBe("ok");
    const homes = new Set((s as { homes: string[] }).homes);
    for (const w of ["a", "b", "c"]) for (let i = 0; i < N; i++) expect(homes.has(`C:\\homes\\${w}-${i}`)).toBe(true);
    expect(homes.size).toBe(3 * N);
  }, 180_000);

  test("a name is, is inside or holds a home of the list", () => {
    const inside = (p: string, r: string) => { const k = (x: string) => x.toLowerCase().replace(/[\\/]+$/, ""); return k(p) === k(r) || k(p).startsWith(`${k(r)}\\`); };
    const homes = ["C:\\Users\\p\\work\\mh"];
    expect(touchesRegisteredHome("C:\\Users\\p\\work", homes, inside)).toBe(true);
    expect(touchesRegisteredHome("C:\\Users\\p\\work\\mh", homes, inside)).toBe(true);
    expect(touchesRegisteredHome("C:\\Users\\p\\work\\mh\\run", homes, inside)).toBe(true);
    expect(touchesRegisteredHome("C:\\Users\\p\\workshop", homes, inside)).toBe(false);
  });
});

describe("a home's items, given lists of their own at each start (layer 1)", () => {
  test("the items are BOT_READ_DENIED's names without a pattern, and the run folders", () => {
    const names = MOSS_HOME_ITEMS.map((r) => r.join("/"));
    expect(names).toContain("run");
    expect(names).toContain("remote-reads");
    for (const rel of BOT_READ_DENIED) if (!rel.some((x) => x.includes("*"))) expect(names).toContain(rel.join("/"));
    expect(names.some((n) => n.includes("*"))).toBe(false);
  });

  test("each item there: inheritance off, the person alone (a folder's entry inheriting), with /L; one already so is left; the folders made when asked", () => {
    const home = temp();
    mkdirSync(join(home, "run"));
    writeFileSync(join(home, "secrets.enc"), "x");
    const { calls, deps } = icacls();
    const r = protectHomeItemsWin(home, { ...deps, ownList: (p) => p.endsWith("secrets.enc") });
    expect(r).toEqual({ failed: [], skipped: [] });
    expect(calls).toEqual([["C:\\Windows\\System32\\icacls.exe", join(home, "run"), "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)F`, "/L"]]);
    const made2 = icacls();
    protectHomeItemsWin(home, made2.deps, { make: true });
    for (const f of ["credentials", "plugin-data", "browser", "quarantine", "runtimes", join("cache", "runs"), join("sdk", "file-history")]) expect(existsSync(join(home, f))).toBe(true);
    // The old layout's folders are never made.
    for (const f of ["file-history", "tasks", "image-prep", "backups"]) expect(existsSync(join(home, f))).toBe(false);
    expect(made2.calls.some((c) => c[1] === join(home, "credentials") && c.includes(`*${SID}:(OI)(CI)F`))).toBe(true);
  });

  test("a link at an item (a symlink or junction) and a hard-linked secrets file: never touched, each said", () => {
    const home = temp();
    const outside = temp();
    mkdirSync(join(outside, "target"));
    symlinkSync(join(outside, "target"), join(home, "run"));
    writeFileSync(join(outside, "elsewhere.txt"), "x");
    linkSync(join(outside, "elsewhere.txt"), join(home, "secrets.enc"));
    const { calls, deps } = icacls();
    const r = protectHomeItemsWin(home, deps);
    expect(calls).toEqual([]);
    expect(r.skipped.map((s) => s.path).sort()).toEqual([join(home, "run"), join(home, "secrets.enc")].sort());
    expect(r.skipped.find((s) => s.path === join(home, "run"))!.why).toContain("never followed");
    expect(r.skipped.find((s) => s.path === join(home, "secrets.enc"))!.why).toContain("hard link");
  });

  test("a file made after a start: born with its own list (made empty, locked, then renamed in); one there is left; files only when asked", () => {
    const home = temp();
    const { calls, deps } = icacls();
    const f = join(home, "quarantine-log.jsonl");
    expect(createPrivateFileSync(f, deps)).toBe(true);
    expect(existsSync(f)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]!.endsWith(".tmp")).toBe(true);
    expect(calls[0]!.slice(2)).toEqual(["/inheritance:r", "/grant:r", `*${SID}:F`, "/L"]);
    expect(createPrivateFileSync(f, deps)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(createPrivateFileSync(join(home, "other.jsonl"), { ...deps, run: () => 1 })).toBe(false);
    expect(existsSync(join(home, "other.jsonl"))).toBe(false);
    expect(readdirSync(home).sort()).toEqual(["quarantine-log.jsonl"]);
    mkdirSync(join(home, "credentials"));
    const files = icacls();
    protectHomeItemsWin(home, files.deps, { filesOnly: true });
    expect(files.calls.map((c) => c[1])).toEqual([f]);
  });

  test("icacls refusing: the item is said as failed", () => {
    const home = temp();
    mkdirSync(join(home, "credentials"));
    expect(protectHomeItemsWin(home, { ...icacls().deps, run: () => 1 }).failed).toEqual([join(home, "credentials")]);
  });
});
