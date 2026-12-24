// Rule 8d's guard (lanes PW and WA, the controller's three layers): this user's list of MOSS homes, written before a home's
// folder is made, under a lock, read back; and a home's items given lists of their own at each start. On a temp folder with a
// fake icacls; the real runner's rows are in win-new-folders.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapHomeWinLater, createPrivateFileSync, itemListVerdict, MOSS_HOME_ITEMS, type ItemListVerdict, mossHomesRegistryFile, protectHomeItemsWin, registerMossHomeWin, registryStateWin, touchesRegisteredHome, type HomeRegistryDeps } from "../../src/fence/win-home-registry";
import { BOT_READ_DENIED } from "../../src/contracts/fence";

const SID = "S-1-5-21-1-2-3-1001";
const made: string[] = [];
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-homes-"))); made.push(d); return d; };
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const NOT_OWN: ItemListVerdict = { own: false, reach: [], unknown: [] };
const OWN: ItemListVerdict = { own: true, reach: [], unknown: [] };
const TREE = ["S-1-5-32-545", "S-1-5-21-1-2-3-1100"];
const isTree = (a: readonly string[]) => a.includes("/T");
function icacls(stateDir = temp()) {
  const calls: string[][] = [];
  const deps: HomeRegistryDeps = { run: (argv) => { calls.push([...argv]); return 0; }, userSid: SID, systemRoot: "C:\\Windows", listOf: () => NOT_OWN, stateDir, treeReach: () => TREE };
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

  test("a start that finds the folder, the list and the name as they should be sets and writes nothing; one of them amiss, and all is done as before", () => {
    const dir = join(temp(), "MOSS");
    const home = "C:\\Users\\p\\.moss";
    expect(registerMossHomeWin(dir, home, icacls().deps)).toBe(true);
    const at = statSync(mossHomesRegistryFile(dir)).mtimeMs;
    const OWN = { own: true, reach: [], unknown: [] };
    const start = (named: string, listOf: HomeRegistryDeps["listOf"]) => { const { calls, deps } = icacls(); return { ok: registerMossHomeWin(dir, named, { ...deps, listOf: listOf! }), calls: calls.length }; };
    expect(start(home, () => OWN)).toEqual({ ok: true, calls: 0 });
    expect(statSync(mossHomesRegistryFile(dir)).mtimeMs).toBe(at);
    // The list's own access is not the person's alone (an earlier build's): written again with its own. The folder's: both.
    expect(start(home, (p) => (p === dir ? OWN : NOT_OWN))).toEqual({ ok: true, calls: 1 });
    expect(start(home, () => NOT_OWN)).toEqual({ ok: true, calls: 2 });
    // What can't be read is not taken as right.
    expect(start(home, () => null)).toEqual({ ok: true, calls: 2 });
    // Another home: named, the folder left as it is.
    expect(start("D:\\homes\\dev", () => OWN)).toEqual({ ok: true, calls: 1 });
    expect(registryStateWin(dir)).toEqual({ kind: "ok", homes: [home, "D:\\homes\\dev"] });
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

  test("a writer stuck past a takeover: it reads the list again instead of dropping another's name (three engines, one of them stalling)", async () => {
    const dir = join(temp(), "MOSS");
    const N = 40;
    const mod = join(import.meta.dir, "../../src/fence/win-home-registry.ts");
    const script = (who: string, stall: boolean) => `
      const { registerMossHomeWin } = require(${JSON.stringify(mod)});
      const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      let bad = 0, n = 0;
      for (let i = 0; i < ${N}; i++) if (!registerMossHomeWin(${JSON.stringify(dir)}, "C:\\\\homes\\\\${who}-" + i, { run: () => 0, userSid: "S-1-5-21-1", staleLockMs: 60, lockWaitMs: 5000, beforeRename: () => { if (${stall} && n++ % 4 === 0) sleep(150); } })) bad++;
      console.log("bad=" + bad);`;
    const procs = [["a", true], ["b", false], ["c", false]].map(([w, s]) => Bun.spawn([process.execPath, "-e", script(w as string, s as boolean)], { stdout: "pipe", stderr: "pipe" }));
    const outs = await Promise.all(procs.map(async (p) => { await p.exited; return (await new Response(p.stdout).text()).trim(); }));
    const s = registryStateWin(dir);
    const homes = new Set(s.kind === "ok" ? s.homes : []);
    const missing: string[] = [];
    for (const w of ["a", "b", "c"]) for (let i = 0; i < N; i++) if (!homes.has(`C:\\homes\\${w}-${i}`)) missing.push(`${w}-${i}`);
    // A registration may give up (its own answer false), never lose a name another's call was told is there.
    const told = outs.map((o) => Number(o.replace("bad=", "")));
    expect(missing.length).toBeLessThanOrEqual(told.reduce((a, b) => a + b, 0));
    expect(told[1]! + told[2]!).toBe(0);
  }, 180_000);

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
    const r = protectHomeItemsWin(home, { ...deps, listOf: (p) => (p.endsWith("secrets.enc") ? OWN : NOT_OWN) });
    expect(r).toEqual({ failed: [], links: [], manyNames: [], removed: [], kept: [] });
    // The run folder's first lock, then one pass over its tree taking the pool's ways in off every explicit entry there.
    expect(calls).toEqual([["C:\\Windows\\System32\\icacls.exe", join(home, "run"), "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)F`, "/L"],
      ["C:\\Windows\\System32\\icacls.exe", join(home, "run"), "/remove:g", ...TREE.map((x) => `*${x}`), "/T", "/C", "/L"]]);
    const made2 = icacls();
    protectHomeItemsWin(home, made2.deps, { make: true });
    for (const f of ["credentials", "plugin-data", "browser", "quarantine", "runtimes", join("cache", "runs"), join("sdk", "file-history")]) expect(existsSync(join(home, f))).toBe(true);
    // The old layout's folders are never made.
    for (const f of ["file-history", "tasks", "image-prep", "backups"]) expect(existsSync(join(home, f))).toBe(false);
    expect(made2.calls.some((c) => c[1] === join(home, "credentials") && c.includes(`*${SID}:(OI)(CI)F`))).toBe(true);
  });

  test("a link at an item (a symlink or junction): never touched, said; a secrets file with two names: locked (its list is the file's), said", () => {
    const home = temp();
    const outside = temp();
    mkdirSync(join(outside, "target"));
    symlinkSync(join(outside, "target"), join(home, "run"));
    writeFileSync(join(outside, "elsewhere.txt"), "x");
    linkSync(join(outside, "elsewhere.txt"), join(home, "secrets.enc"));
    const { calls, deps } = icacls();
    const r = protectHomeItemsWin(home, deps);
    expect(calls).toEqual([["C:\\Windows\\System32\\icacls.exe", join(home, "secrets.enc"), "/inheritance:r", "/grant:r", `*${SID}:F`, "/L"]]);
    expect(r.links).toEqual([join(home, "run")]);
    expect(r.manyNames).toEqual([{ path: join(home, "secrets.enc"), names: 2 }]);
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

  test("the credential folders at once (one past its time goes on behind), the caches and the pattern items behind; a folder already locked and seen to the end is left", async () => {
    const home = temp();
    const stateDir = temp();
    for (const d of ["run", "credentials", "browser", "plugin-data", "quarantine", join("sdk", "file-history"), join("projects", "p1")]) mkdirSync(join(home, d), { recursive: true });
    writeFileSync(join(home, "secrets.enc"), "x");
    writeFileSync(join(home, "projects", "p1", "s.provider-state.jsonl"), "x");
    writeFileSync(join(home, "projects", "p1", "s.jsonl"), "x");
    const sync: string[] = [];
    const later: string[] = [];
    const timeouts = new Map<string, number | undefined>();
    const deps: HomeRegistryDeps = { run: (a, t) => { sync.push(a[1]!); timeouts.set(a[1]!, t); return a[1]!.endsWith("browser") ? -1 : 0; }, runAsync: async (a) => { if (!isTree(a)) later.push(a[1]!); return a[1]!.endsWith("quarantine") ? 5 : 0; }, userSid: SID, systemRoot: "C:\\Windows", listOf: () => NOT_OWN, stateDir, treeReach: () => TREE };
    const r = protectHomeItemsWin(home, deps, { foldersInBackground: true });
    expect(sync.sort()).toEqual([join(home, "run"), join(home, "credentials"), join(home, "browser"), join(home, "plugin-data"), join(home, "secrets.enc")].sort());
    // Only the browser's walk is bounded on the start's path; the credential folders go to the end.
    expect([...timeouts.entries()].filter(([, t]) => t !== undefined).map(([p]) => p)).toEqual([join(home, "browser")]);
    expect(await r.folders).toEqual([join(home, "quarantine")]);
    // browser ran past its time: its walk went on behind; the caches and the pattern item behind too.
    expect(later.sort()).toEqual([join(home, "browser"), join(home, "quarantine"), join(home, "sdk", "file-history"), join(home, "projects", "p1", "s.provider-state.jsonl")].sort());
    // A second start: every folder whose lock was seen to the end and whose list is right is left; quarantine (failed) is done again.
    const again: string[] = [];
    const r2 = protectHomeItemsWin(home, { ...deps, run: (a) => { again.push(a[1]!); return 0; }, runAsync: async (a) => { if (!isTree(a)) again.push(a[1]!); return 0; }, listOf: (p) => (p.endsWith(".jsonl") || p.endsWith("secrets.enc") || !p.endsWith("quarantine") ? OWN : NOT_OWN) }, { foldersInBackground: true });
    await r2.folders;
    expect(again).toEqual([join(home, "quarantine")]);
  });

  test("behind: the credential folders' tree passes before any cache is locked; a tree pass that fails is said with icacls' count and first path, and how many starts in a row", async () => {
    const home = temp();
    const stateDir = temp();
    for (const d of ["run", "credentials", "runtimes", "plugin-data", "quarantine", join("cache", "runs")]) mkdirSync(join(home, d), { recursive: true });
    const order: string[] = [];
    const out = "C:\\h\\plugin-data\\p\\f9.txt: Access is denied.\r\nSuccessfully processed 40 files; Failed processing 3 files";
    const deps: HomeRegistryDeps = {
      run: () => 0, userSid: SID, systemRoot: "C:\\Windows", listOf: () => NOT_OWN, stateDir, treeReach: () => TREE,
      runAsyncOut: async (a) => { order.push(`${isTree(a) ? "tree" : "lock"} ${a[1]}`); return isTree(a) && a[1]!.endsWith("plugin-data") ? { code: 2, out } : { code: 0, out: "" }; },
      runAsync: async (a) => { order.push(`${isTree(a) ? "tree" : "lock"} ${a[1]}`); return 0; },
    };
    const r = protectHomeItemsWin(home, deps, { foldersInBackground: true });
    expect(await r.folders).toEqual([join(home, "plugin-data")]);
    const firstCache = order.findIndex((o) => o.startsWith("lock "));
    const trees = order.map((o, i) => [o, i] as const).filter(([o]) => o.startsWith("tree ") && ["run", "credentials", "runtimes", "plugin-data"].some((d) => o.endsWith(join(home, d))));
    expect(trees.length).toBe(4);
    expect(firstCache).toBeGreaterThan(-1);
    expect(trees.every(([, i]) => i < firstCache)).toBe(true);
    // A cache's own tree pass follows its lock.
    expect(order.indexOf(`tree ${join(home, "quarantine")}`)).toBeGreaterThan(order.indexOf(`lock ${join(home, "quarantine")}`));
    expect(r.treeWhy?.get(join(home, "plugin-data"))).toBe("3 file(s) not processed, the first: C:\\h\\plugin-data\\p\\f9.txt");
    // The next start walks it again, and says it is the second in a row; one that ends clean clears the count.
    const r2 = protectHomeItemsWin(home, { ...deps, listOf: (p) => (p.endsWith("plugin-data") ? NOT_OWN : OWN) }, { foldersInBackground: true });
    await r2.folders;
    expect(r2.treeWhy?.get(join(home, "plugin-data"))).toContain("it has failed at 2 starts in a row, and each start walks it again");
    const r3 = protectHomeItemsWin(home, { ...deps, runAsyncOut: async () => ({ code: 0, out: "" }), listOf: (p) => (p.endsWith("plugin-data") ? NOT_OWN : OWN) }, { foldersInBackground: true });
    expect(await r3.folders).toEqual([]);
    expect(readdirSync(join(stateDir, "failing"))).toEqual([]);
  });

  test("a first lock cut off half way (no mark: its list right, its tree perhaps not) is done again at the next start", () => {
    const home = temp();
    mkdirSync(join(home, "credentials"));
    const { calls, deps } = icacls();
    protectHomeItemsWin(home, { ...deps, run: (a) => { calls.push([...a]); return 1; }, listOf: () => OWN });
    expect(calls.map((c) => c[1])).toEqual([join(home, "credentials")]);
    calls.length = 0;
    // Its own list reads right, but no mark: the lock again (its walk) and the pass over its tree, then the mark.
    protectHomeItemsWin(home, { ...deps, listOf: () => OWN });
    expect(calls.map((c) => [c[1], isTree(c)])).toEqual([[join(home, "credentials"), false], [join(home, "credentials"), true]]);
    calls.length = 0;
    protectHomeItemsWin(home, { ...deps, listOf: () => OWN });
    expect(calls).toEqual([]);
  });

  test("another engine's allow on an item (the sandbox group, a pool account, Users...) is taken off before the lock, and said", () => {
    const home = temp();
    mkdirSync(join(home, "credentials"));
    const { calls, deps } = icacls();
    const r = protectHomeItemsWin(home, { ...deps, listOf: () => ({ own: false, reach: ["S-1-5-21-9-9-9-1005", "S-1-5-32-545"], unknown: [] }) });
    expect(calls.filter((c) => !isTree(c)).map((c) => c.slice(1).join(" "))).toEqual([
      `${join(home, "credentials")} /remove:g *S-1-5-21-9-9-9-1005 /L`, `${join(home, "credentials")} /remove:g *S-1-5-32-545 /L`,
      `${join(home, "credentials")} /inheritance:r /grant:r *${SID}:(OI)(CI)F /L`,
    ]);
    expect(r.removed).toEqual([{ path: join(home, "credentials"), sid: "S-1-5-21-9-9-9-1005" }, { path: join(home, "credentials"), sid: "S-1-5-32-545" }]);
  });

  test("an entry that can't be taken off (icacls refuses, or an alias this can't resolve) never stops the lock; it is kept and said", () => {
    const home = temp();
    mkdirSync(join(home, "credentials"));
    const { calls, deps } = icacls();
    const r = protectHomeItemsWin(home, { ...deps, run: (a) => { calls.push([...a]); return a.includes("/remove:g") && !isTree(a) ? 5 : 0; }, listOf: () => ({ own: false, reach: ["S-1-5-32-545"], unknown: ["ZZ"] }) });
    expect(calls.some((c) => c.includes("/inheritance:r"))).toBe(true);
    expect(r.failed).toEqual([]);
    expect(r.kept).toEqual([{ path: join(home, "credentials"), trustee: "S-1-5-32-545" }, { path: join(home, "credentials"), trustee: "ZZ" }]);
  });

  test("the verdict: own only when protected, owned by someone trusted, with the person's full entry and no allow anyone else could use", () => {
    const me = SID;
    expect(itemListVerdict(`O:${me}G:${me}D:P(A;OICI;FA;;;${me})(A;OICI;FA;;;SY)`, me)).toEqual(OWN);
    // A domain's group (no local pool account is in one) is no way in; the machine's own aliases are SIDs (IIS_IUSRS, ED, WR).
    expect(itemListVerdict(`O:${me}D:P(A;OICI;FA;;;${me})(A;;FR;;;DA)`, me).own).toBe(true);
    expect(itemListVerdict(`O:${me}D:P(A;OICI;FA;;;${me})(A;;FR;;;IS)(A;;FR;;;ED)(A;;FR;;;WR)`, me).reach).toEqual(["S-1-5-32-568", "S-1-5-9", "S-1-5-33"]);
    // An alias it doesn't know: never own, and named apart (the lock goes on).
    expect(itemListVerdict(`O:${me}D:P(A;OICI;FA;;;${me})(A;;FR;;;ZZ)`, me)).toEqual({ own: false, reach: [], unknown: ["ZZ"] });
    // An INHERITED allow for the group is not stripped (icacls /remove:g takes only explicit ones): the lock's /inheritance:r takes it.
    expect(itemListVerdict(`O:${me}D:AI(A;OICI;FA;;;${me})(A;OICIID;0x1200a9;;;S-1-5-21-1-2-3-1100)`, me)).toEqual({ own: false, reach: [], unknown: [] });
    // A program's own sandbox (an AppContainer, Chromium's) is fine.
    expect(itemListVerdict(`O:${me}D:P(A;OICI;FA;;;${me})(A;OICI;0x1200a9;;;S-1-15-2-1-2-3)(A;OICI;0x1200a9;;;AC)`, me).own).toBe(true);
    // Another engine's grant: the sandbox group's or a pool account's allow, Users, Everyone, srt-win's capability: taken off.
    expect(itemListVerdict(`O:${me}D:P(A;OICI;FA;;;${me})(A;OICI;0x1200a9;;;S-1-5-21-1-2-3-1100)(A;;FR;;;BU)(A;;FR;;;WD)(A;;FR;;;S-1-15-3-1024-9)`, me))
      .toEqual({ own: false, reach: ["S-1-5-21-1-2-3-1100", "S-1-5-32-545", "S-1-1-0", "S-1-15-3-1024-9"], unknown: [] });
    expect(itemListVerdict(`O:${me}D:AI(A;OICI;FA;;;${me})`, me).own).toBe(false); // not protected
    expect(itemListVerdict(`O:${me}D:P(A;OICIID;FA;;;${me})`, me).own).toBe(false); // inherited
    expect(itemListVerdict(`O:S-1-5-21-7-7-7-1001D:P(A;OICI;FA;;;${me})`, me).own).toBe(false); // owned by someone else
    expect(itemListVerdict(`O:${me}D:P(A;OICI;0x1200a9;;;${me})`, me).own).toBe(false); // the person's entry isn't full
  });

  test("the person who is this machine's built-in Administrator: SDDL's LA is them (owner and entry), by the SID Windows gives the alias; for anyone else LA is no way in and not their entry", () => {
    const admin = "S-1-5-21-1-2-3-500";
    const la = (a: string) => (a === "LA" ? admin : null);
    expect(itemListVerdict("O:BAD:PAI(A;OICI;FA;;;LA)", admin, la)).toEqual({ own: true, reach: [], unknown: [] });
    expect(itemListVerdict("O:LAD:PAI(A;OICI;FA;;;LA)", admin, la).own).toBe(true);
    // Another person: LA's entry is kept (no pool account is that account) but it is not theirs: their own entry missing.
    expect(itemListVerdict("O:BAD:PAI(A;OICI;FA;;;LA)", SID, la)).toEqual({ own: false, reach: [], unknown: [] });
    expect(itemListVerdict(`O:BAD:PAI(A;OICI;FA;;;LA)(A;OICI;FA;;;${SID})`, SID, la).own).toBe(true);
    // A domain administrator whose RID is 500 is not this machine's Administrator: the alias resolves to another SID.
    expect(itemListVerdict("O:BAD:PAI(A;OICI;FA;;;LA)", "S-1-5-21-9-9-9-500", la).own).toBe(false);
    // The alias can't be answered: LA is no one's, and the list is simply locked again.
    expect(itemListVerdict("O:BAD:PAI(A;OICI;FA;;;LA)", admin, () => null).own).toBe(false);
    // The admin's list with the group's allow beside it still reads as a way in.
    expect(itemListVerdict("O:BAD:PAI(A;OICI;FA;;;LA)(A;OICI;0x1200a9;;;S-1-5-21-1-2-3-1100)", admin, la)).toEqual({ own: false, reach: ["S-1-5-21-1-2-3-1100"], unknown: [] });
  });

  test("icacls refusing: the item is said as failed", () => {
    const home = temp();
    mkdirSync(join(home, "credentials"));
    expect(protectHomeItemsWin(home, { ...icacls().deps, run: () => 1 }).failed).toEqual([join(home, "credentials")]);
  });
});

describe("the engine's start, its main thread free", () => {
  /** An icacls that takes its time; `ticks` counts what else the thread did in it. */
  const slow = (codeOf: (argv: readonly string[]) => number = () => 0) => {
    const said: string[] = [];
    let running = 0, ticks = 0;
    const timer = setInterval(() => { if (running > 0) ticks++; }, 1);
    const runAsync = async (argv: readonly string[]): Promise<number> => {
      if (running > 0 && !said.some((x) => x.startsWith("behind"))) said.push("behind: two at once");
      running++;
      await Bun.sleep(15);
      running--;
      said.push(argv[1]!);
      return codeOf(argv);
    };
    return { said, runAsync, ticks: () => ticks, stop: () => clearInterval(timer) };
  };

  test("each lock is waited for, one after the other, and other work goes on meanwhile; the start goes on only once the credential folders are locked", async () => {
    const home = temp(), stateDir = temp();
    const w = slow();
    try {
      await bootstrapHomeWinLater(home, "after", { runAsync: w.runAsync, runAsyncOut: async () => ({ code: 0, out: "" }), userSid: SID, systemRoot: "C:\\Windows", listOf: () => NOT_OWN, stateDir, treeReach: () => TREE });
      expect(w.said.slice(0, 5).sort()).toEqual(["browser", "credentials", "plugin-data", "run", "runtimes"].map((d) => join(home, d)));
      expect(w.ticks()).toBeGreaterThan(5);
    } finally { w.stop(); }
  });

  test("one that ran out of time isn't one that failed: the browsers' folder goes on behind, a credential folder counts as not locked", async () => {
    for (const [name, late] of [["browser", true], ["credentials", false]] as const) {
      const home = temp(), stateDir = temp(), report = () => JSON.parse(readFileSync(join(stateDir, "reports", readdirSync(join(stateDir, "reports"))[0]!), "utf8")) as { failed: string[] };
      const w = slow((argv) => (argv[1] === join(home, name) ? -1 : 0));
      const err = console.error;
      const lines: string[] = [];
      console.error = (l: string) => void lines.push(l);
      try {
        await bootstrapHomeWinLater(home, "after", { runAsync: w.runAsync, runAsyncOut: async () => ({ code: 0, out: "" }), userSid: SID, systemRoot: "C:\\Windows", listOf: () => NOT_OWN, stateDir, treeReach: () => TREE });
        expect([name, report().failed]).toEqual([name, late ? [] : [join(home, name)]]);
        expect(lines.some((l) => l.includes("couldn't be given an access list"))).toBe(!late);
      } finally { console.error = err; w.stop(); }
    }
  });
});
