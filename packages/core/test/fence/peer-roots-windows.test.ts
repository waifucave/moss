// The Windows peer folder's grant record and forgets, the unchecked list (lane PW, docs/windows-peer-folder.md §3b, §4),
// the quarantine's own place, and the spawner's flow, with srt-win, icacls and PowerShell faked (argv pinned).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { PeerRoots, forgetDone } from "../../src/fence/peer-roots-windows";
import { MOVED_NOTICE_WINDOW_MS, ownerTrusted, PEER_FOLDER_MOVED_TEXT, peerFolderSpawnerWindows, quarantineFor, quarantineSddlOk } from "../../src/fence/peer-folder-windows-spawner";
import { HOLDER_NOTICE_WINDOW_MS } from "../../src/computers/fenced-executor";
import { moveAside } from "../../src/fence/peer-folder-windows";
import type { FencedRun, FencedSpawner } from "../../src/fence/spawn";
import { FakeWinFs } from "./win-fake-fs";

const SID = "S-1-5-21-1-2-3-1001";
const LAUNCHER = "C:\\Program Files\\MOSS Sandbox\\x\\srt-win.exe";
const status = (roots: string[]) => JSON.stringify({ persistent_grants: { roots } });

function rig(o: { persistent?: string[]; forgetCode?: number; inFlight?: string[] } = {}) {
  const home = mkdtempSync(join(tmpdir(), "pw-roots-"));
  mkdirSync(join(home, "run"), { recursive: true });
  const calls: string[][] = [];
  let now = 1_000_000;
  const persistent = o.persistent ?? [];
  const roots = new PeerRoots({
    mossHome: home, launcher: LAUNCHER, now: () => now, inFlight: () => o.inFlight ?? [],
    exec: async (argv) => {
      calls.push([...argv]);
      if (argv[1] === "user") return { code: 0, stdout: status(persistent), stderr: "" };
      if (argv[1] === "acl" && argv[2] === "forget") return { code: o.forgetCode ?? 0, stdout: JSON.stringify([{ path: argv[4], status: "removed" }]), stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    },
  });
  return { home, roots, calls, tick: (ms: number) => { now += ms; } };
}
const FOLDER = "C:\\Users\\me\\proj";
const forgets = (calls: string[][]) => calls.filter((c) => c[2] === "forget");

describe("the grant record and its forgets (§4)", () => {
  test("recorded before the grant; forgotten after 10 idle minutes with srt-win acl forget <root>, by argv; the record emptied", async () => {
    const r = rig();
    expect(await r.roots.noteCall(FOLDER, "7:9", "Alpha")).toBeUndefined();
    expect(r.roots.roots()).toEqual([expect.objectContaining({ path: FOLDER, id: "7:9", computer: "Alpha", wasRoot: false })]);
    r.tick(9 * 60_000);
    await r.roots.tick();
    expect(forgets(r.calls)).toEqual([]);
    r.tick(2 * 60_000);
    await r.roots.tick();
    expect(forgets(r.calls)).toEqual([[LAUNCHER, "acl", "forget", "--json", FOLDER]]);
    expect(r.roots.roots()).toEqual([]);
  });

  test("a folder that already was a root (in user status at its first call) is never forgotten", async () => {
    const r = rig({ persistent: [FOLDER] });
    await r.roots.noteCall(FOLDER, "7:9", "Alpha");
    r.tick(60 * 60_000);
    await r.roots.tick();
    expect(forgets(r.calls)).toEqual([]);
    expect(r.roots.roots()).toEqual([]);
  });

  test("a peer-only root a local session grants since is never forgotten; a peer's own grant changes nothing", async () => {
    const r = rig();
    await r.roots.noteCall(FOLDER, "7:9", "Alpha");
    r.roots.noteGrant([FOLDER], { kind: "peer" } as unknown as Caller);
    expect(r.roots.roots()[0]!.wasRoot).toBe(false);
    r.roots.noteGrant(["c:\\users\\me\\PROJ"], { kind: "session", sessionId: "s" } as Caller);
    expect(r.roots.roots()[0]!.wasRoot).toBe(true);
    await r.roots.tick(true);
    expect(forgets(r.calls)).toEqual([]);
  });

  test("a forget waits while a command in flight opens the root, and while a peer call to it runs", async () => {
    const r = rig({ inFlight: [FOLDER] });
    await r.roots.noteCall(FOLDER, "7:9", "Alpha");
    r.tick(11 * 60_000);
    await r.roots.tick();
    expect(forgets(r.calls)).toEqual([]);
    const q = rig();
    await q.roots.noteCall(FOLDER, "7:9", "Alpha");
    let release!: () => void;
    const running = q.roots.withFolder(FOLDER, () => new Promise<void>((done) => { release = done; }));
    const forgetting = q.roots.forget(FOLDER);
    await Bun.sleep(10);
    expect(forgets(q.calls)).toEqual([]);
    release();
    await running;
    expect(await forgetting).toBe(true);
  });

  test("a forget that fails stays recorded, and is tried again", async () => {
    const r = rig({ forgetCode: 1 });
    await r.roots.noteCall(FOLDER, "7:9", "Alpha");
    expect(await r.roots.forget(FOLDER)).toBe(false);
    expect(r.roots.roots().length).toBe(1);
    expect(forgetDone({ code: 0, stdout: "[{\"path\":\"C:\\\\x\",\"status\":\"failed\"}]" }, "C:\\x")).toBe(false);
    expect(forgetDone({ code: 0, stdout: "[{\"path\":\"\\\\\\\\?\\\\C:\\\\x\",\"status\":\"absent\"}]" }, "C:\\x")).toBe(true);
  });

  test("the engine's stop forgets every peer-only root", async () => {
    const r = rig();
    await r.roots.noteCall(FOLDER, "7:9", "Alpha");
    await r.roots.noteCall("C:\\Users\\me\\other", "7:10", "Alpha");
    await r.roots.stop();
    expect(forgets(r.calls).length).toBe(2);
    expect(r.roots.roots()).toEqual([]);
  });

  test("the next start after a crash: a recorded root still persistent is forgotten before any call; one no longer a root leaves the record", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-roots-"));
    mkdirSync(join(home, "run"), { recursive: true });
    writeFileSync(join(home, "run", "peer-roots.json"), JSON.stringify({ version: 1, unchecked: [], roots: [
      { path: FOLDER, id: "7:9", computer: "Alpha", first: 1, last: 1, wasRoot: false },
      { path: "C:\\Users\\me\\old", id: "7:8", computer: "Alpha", first: 1, last: 1, wasRoot: false },
    ] }));
    const calls: string[][] = [], said: string[] = [];
    const roots = new PeerRoots({ mossHome: home, launcher: LAUNCHER, log: (line) => said.push(line), exec: async (argv) => {
      calls.push([...argv]);
      if (argv[1] === "user") return { code: 0, stdout: status([FOLDER]), stderr: "" };
      return { code: 0, stdout: JSON.stringify([{ path: argv[4], status: "removed" }]), stderr: "" };
    } });
    await roots.start();
    expect(forgets(calls)).toEqual([[LAUNCHER, "acl", "forget", "--json", FOLDER]]);
    expect(roots.roots()).toEqual([]);
    // Both are said, each in its own words: the one taken back now, and the one that was gone.
    expect(said).toEqual([
      `[peer-folder] the grant another environment's commands had on ${FOLDER} was taken back`,
      "[peer-folder] the grant another environment's commands had on C:\\Users\\me\\old was gone already at this start",
    ]);
  });

  test("the start's forget waits for the start duties (srt-win's lock runs crash recovery first); the stop waits too, bounded", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-roots-"));
    mkdirSync(join(home, "run"), { recursive: true });
    writeFileSync(join(home, "run", "peer-roots.json"), JSON.stringify({ version: 1, unchecked: [], roots: [
      { path: FOLDER, id: "7:9", computer: "Alpha", first: 1, last: 1, wasRoot: false },
    ] }));
    const calls: string[][] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const roots = new PeerRoots({ mossHome: home, launcher: LAUNCHER, afterStartDuties: () => gate, exec: async (argv) => {
      calls.push([...argv]);
      if (argv[1] === "user") return { code: 0, stdout: status([FOLDER]), stderr: "" };
      return { code: 0, stdout: JSON.stringify([{ path: argv[4], status: "removed" }]), stderr: "" };
    } });
    const started = roots.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(forgets(calls)).toEqual([]); // user status is read-only and may run; no acl forget before the gate opens
    open();
    await started;
    expect(forgets(calls)).toEqual([[LAUNCHER, "acl", "forget", "--json", FOLDER]]);
    // A stop while the gate is shut gives up at its own bound and runs no forget.
    const home2 = mkdtempSync(join(tmpdir(), "pw-roots-"));
    mkdirSync(join(home2, "run"), { recursive: true });
    writeFileSync(join(home2, "run", "peer-roots.json"), JSON.stringify({ version: 1, unchecked: [], roots: [
      { path: FOLDER, id: "7:9", computer: "Alpha", first: 1, last: 1, wasRoot: false },
    ] }));
    const calls2: string[][] = [];
    const shut = new PeerRoots({ mossHome: home2, launcher: LAUNCHER, afterStartDuties: () => new Promise<void>(() => {}), exec: async (argv) => { calls2.push([...argv]); return { code: 0, stdout: "[]", stderr: "" }; } });
    await shut.stop(50);
    expect(forgets(calls2)).toEqual([]);
  });

  test("user status that can't be read at a first call: no folder", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-roots-"));
    mkdirSync(join(home, "run"), { recursive: true });
    const roots = new PeerRoots({ mossHome: home, launcher: LAUNCHER, exec: async () => ({ code: 3, stdout: "", stderr: "" }) });
    expect(await roots.noteCall(FOLDER, "7:9", "Alpha")).toContain("user status");
  });
});

describe("the unchecked list (§3, §3b)", () => {
  test("a folder on it, or inside or above one on it, gets no folder until the person clears it", () => {
    const r = rig();
    expect(r.roots.uncheckedWhy(FOLDER)).toBeUndefined();
    r.roots.markUnchecked(FOLDER, "x couldn't be moved aside");
    expect(r.roots.uncheckedWhy(FOLDER)).toContain("the person here has to look");
    expect(r.roots.uncheckedWhy(`${FOLDER}\\sub`)).toBeDefined();
    expect(r.roots.uncheckedWhy("C:\\Users\\me")).toBeDefined();
    expect(r.roots.uncheckedWhy("C:\\Users\\me\\other")).toBeUndefined();
    expect(r.roots.clearUnchecked(FOLDER)).toBe(true);
    expect(r.roots.uncheckedWhy(FOLDER)).toBeUndefined();
    expect(JSON.parse(readFileSync(join(r.home, "run", "peer-roots.json"), "utf8")).unchecked).toEqual([]);
  });

  test("a record that can't be read is never overwritten by a new unchecked folder; the folder holds for this engine run", () => {
    const r = rig();
    const bad = "{not json";
    writeFileSync(join(r.home, "run", "peer-roots.json"), bad);
    r.roots.markUnchecked(FOLDER, "x");
    expect(readFileSync(join(r.home, "run", "peer-roots.json"), "utf8")).toBe(bad);
    // Readable again (the person mended it): the in-memory entry still holds.
    writeFileSync(join(r.home, "run", "peer-roots.json"), JSON.stringify({ version: 1, roots: [], unchecked: [] }));
    expect(r.roots.uncheckedWhy(FOLDER)).toContain("has to look");
    expect(r.roots.unchecked()?.map((u) => u.path)).toEqual([FOLDER]);
  });

  test("a write that fails still holds the folder for this engine run", () => {
    const r = rig();
    // The record's place made a folder: a write (a rename onto it) fails.
    mkdirSync(join(r.home, "run", "peer-roots.json"));
    r.roots.markUnchecked(FOLDER, "x");
    expect(r.roots.uncheckedWhy(FOLDER)).toBeDefined();
  });

  test("a record that can't be read counts every folder as unchecked (fails closed)", () => {
    const r = rig();
    writeFileSync(join(r.home, "run", "peer-roots.json"), "{not json");
    expect(r.roots.uncheckedWhy("C:\\Users\\me\\anything")).toContain("can't be read");
  });
});

describe("the quarantine's place (§3b)", () => {
  const SDDL_OK = `O:${SID}G:${SID}D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${SID})`;
  test("its SDDL: the user owns it, a protected DACL of exactly the user and SYSTEM", () => {
    expect(quarantineSddlOk(SDDL_OK, SID)).toBe(true);
    expect(quarantineSddlOk("O:LAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;LA)", "S-1-5-21-1-2-3-500")).toBe(true);
    expect(quarantineSddlOk(`O:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${SID})`, SID)).toBe(false); // owned by Administrators
    expect(quarantineSddlOk(`O:${SID}D:AI(A;OICI;FA;;;SY)(A;OICI;FA;;;${SID})`, SID)).toBe(false); // not protected
    expect(quarantineSddlOk(`O:${SID}D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${SID})(A;OICI;FA;;;WD)`, SID)).toBe(false); // a third entry
    expect(quarantineSddlOk(`O:${SID}D:PAI(A;OICI;FA;;;SY)(A;OICI;0x1200a9;;;${SID})`, SID)).toBe(false); // not full control
  });

  const OWNED_BASE = "O:BAG:BAD:AI(A;OICIIO;FA;;;CO)";
  const exec = (sddl: string, calls: string[][], base = OWNED_BASE) => async (argv: readonly string[], o?: { env?: Record<string, string> }) => {
    calls.push([...argv, ...(o?.env ? [`env:${JSON.stringify(o.env)}`] : [])]);
    return { code: 0, stdout: argv[0]!.endsWith("powershell.exe") ? `${base}\r\n${sddl}\r\n` : "", stderr: "" };
  };
  const base = { sid: SID, systemRoot: "C:\\Windows", writeRoots: [] as string[] };

  test("the MOSS home's on the folder's volume; else the person's profile on it; a drive-root one only on another volume, made with a pinned icacls argv", async () => {
    const fs = new FakeWinFs().mkdirp("C:\\Users\\me\\.moss").mkdirp("C:\\Users\\me\\proj");
    const calls: string[][] = [];
    expect(await quarantineFor("C:\\Users\\me\\proj", 7n, { ...base, mossHome: "C:\\Users\\me\\.moss", fs, exec: exec(SDDL_OK, calls) })).toMatchObject({ qdir: "C:\\Users\\me\\.moss\\quarantine" });
    // The MOSS home on another volume: the person's own profile on the folder's volume.
    const fsP = new FakeWinFs().mkdirp("D:\\moss-home", 9n).mkdirp("C:\\Users\\me\\proj");
    expect(await quarantineFor("C:\\Users\\me\\proj", 7n, { ...base, mossHome: "D:\\moss-home", userHome: "C:\\Users\\me", fs: fsP, exec: exec(SDDL_OK, calls) })).toMatchObject({ qdir: "C:\\Users\\me\\AppData\\Local\\MOSS\\quarantine" });
    expect(fsP.exists("C:\\Users\\me\\AppData\\Local\\MOSS\\quarantine")).toBe(true);
    expect(calls).toEqual([]);
    // Neither on it: the drive's root.
    const fs2 = new FakeWinFs().mkdirp("D:\\moss-home", 9n).mkdirp("D:\\Users\\me", 9n).mkdirp("C:\\work\\proj");
    const got = await quarantineFor("C:\\work\\proj", 7n, { ...base, mossHome: "D:\\moss-home", userHome: "D:\\Users\\me", fs: fs2, exec: exec(SDDL_OK, calls) });
    expect(got).toMatchObject({ qdir: `C:\\.moss-quarantine\\${SID}` });
    expect(calls.slice(0, 3)).toEqual([
      // The base the engine made: protected, nothing inherited from the drive's root (the security reviewer's item 2).
      ["C:\\Windows\\System32\\icacls.exe", "C:\\.moss-quarantine", "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-11:(RX,AD)"],
      ["C:\\Windows\\System32\\icacls.exe", `C:\\.moss-quarantine\\${SID}`, "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"],
      ["C:\\Windows\\System32\\icacls.exe", `C:\\.moss-quarantine\\${SID}`, "/setowner", `*${SID}`],
    ]);
    // The paths reach PowerShell in its environment, never in its code.
    expect(calls[3]!.join(" ")).toContain("$env:MOSS_QUARANTINE_BASE");
    expect(calls[3]!.at(-1)).toContain(`C:\\\\.moss-quarantine\\\\${SID}`);
  });

  test("a drive-root .moss-quarantine another user owns, a <SID> folder not ours, a link, a write root at the volume's root, a mounted volume: none", async () => {
    const other = { ...base, mossHome: "D:\\moss-home" };
    const fs = () => new FakeWinFs().mkdirp("D:\\moss-home", 9n).mkdirp("C:\\Users\\me\\proj").mkdirp(`C:\\.moss-quarantine\\${SID}`);
    expect(await quarantineFor("C:\\Users\\me\\proj", 7n, { ...other, fs: fs(), exec: exec(SDDL_OK, [], "O:S-1-5-21-9-9-9-1002D:AI(A;;FA;;;S-1-5-21-9-9-9-1002)") })).toEqual({ why: expect.stringContaining("isn't owned by the user, SYSTEM or Administrators") });
    expect(await quarantineFor("C:\\Users\\me\\proj", 7n, { ...other, fs: fs(), exec: exec(`O:S-1-5-21-9-9-9-1002D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${SID})`, []) })).toEqual({ why: expect.stringContaining("isn't MOSS's own") });
    const linked = new FakeWinFs().mkdirp("D:\\moss-home", 9n).mkdirp("C:\\Users\\me\\proj").link("C:\\.moss-quarantine", "C:\\Users\\other");
    expect(await quarantineFor("C:\\Users\\me\\proj", 7n, { ...other, fs: linked, exec: exec("", []) })).toEqual({ why: expect.stringContaining("isn't a plain folder") });
    expect(await quarantineFor("C:\\Users\\me\\proj", 7n, { ...other, writeRoots: ["C:\\"], fs: fs(), exec: exec("", []) })).toEqual({ why: expect.stringContaining("root of C:") });
    expect(await quarantineFor("C:\\Users\\me\\proj", 8n, { ...other, fs: fs(), exec: exec("", []) })).toEqual({ why: expect.stringContaining("mounted") });
    expect(ownerTrusted("O:SYD:", SID) && ownerTrusted("O:BAD:", SID) && ownerTrusted(`O:${SID}D:`, SID) && !ownerTrusted("O:WDD:", SID)).toBe(true);
  });

  test("the drive-root quarantine is held open for the walk: both levels, checked again once held; one swapped before the hold, or not holdable, is refused", async () => {
    const fs = new FakeWinFs().mkdirp("D:\\moss-home", 9n).mkdirp("C:\\Users\\me\\proj");
    const holds: string[][] = [];
    let released = 0;
    const holdOpen = (paths: readonly string[]) => { holds.push([...paths]); return () => { released++; }; };
    const q = await quarantineFor("C:\\Users\\me\\proj", 7n, { ...base, mossHome: "D:\\moss-home", fs, exec: exec(SDDL_OK, []), holdOpen });
    if ("why" in q) throw new Error(q.why);
    const r = q.hold!();
    expect(typeof r).toBe("function");
    expect(holds).toEqual([["C:\\.moss-quarantine", `C:\\.moss-quarantine\\${SID}`]]);
    (r as () => void)();
    expect(released).toBe(1);
    // Swapped in the instant before the hold: the check after the hold sees it, the handles are let go.
    fs.rename("C:\\.moss-quarantine", "C:\\old-q");
    fs.mkdirp(`C:\\.moss-quarantine\\${SID}`);
    expect(q.hold!()).toEqual({ why: expect.stringContaining("changed") });
    expect(released).toBe(2);
    const q2 = await quarantineFor("C:\\Users\\me\\proj", 7n, { ...base, mossHome: "D:\\moss-home", fs, exec: exec(SDDL_OK, []), holdOpen: () => undefined });
    if ("why" in q2) throw new Error(q2.why);
    expect(q2.hold!()).toEqual({ why: expect.stringContaining("couldn't be held open") });
  });

  test("a quarantine swapped after its check (a junction, or another folder at its path): the rename right after is refused", async () => {
    const fs = new FakeWinFs().mkdirp("D:\\moss-home", 9n).mkdirp("C:\\Users\\me\\proj").file("C:\\Users\\me\\proj\\.envrc");
    const q = await quarantineFor("C:\\Users\\me\\proj", 7n, { ...base, mossHome: "D:\\moss-home", fs, exec: exec(SDDL_OK, []) });
    if ("why" in q) throw new Error(q.why);
    expect(q.qok()).toBeUndefined();
    fs.rename("C:\\.moss-quarantine", "C:\\old-q");
    fs.link("C:\\.moss-quarantine", "C:\\Users\\other");
    expect(q.qok()).toContain("changed");
    const r = moveAside("C:\\Users\\me\\proj\\.envrc", fs.idOf("C:\\Users\\me\\proj\\.envrc"), { root: "C:\\Users\\me\\proj", qdir: q.qdir, fs, qok: q.qok });
    expect("why" in r).toBe(true);
    expect(fs.exists("C:\\Users\\me\\proj\\.envrc")).toBe(true);
  });
});

describe("the spawner (peer-folder-windows-spawner.ts)", () => {
  const ROOT = "C:\\Users\\me\\proj";
  const PEER = { kind: "peer", device: "d_alpha" } as unknown as Caller;
  function setup(o: { fsName?: string; plant?: (fs: FakeWinFs) => void; race?: (fs: FakeWinFs) => void; caller?: Caller; noticed?: Map<string, number>; now?: () => number } = {}) {
    const fs = new FakeWinFs().mkdirp("C:\\Users\\me\\.moss").file(`${ROOT}\\.envrc`).file(`${ROOT}\\repo\\.git\\HEAD`).file(`${ROOT}\\a.txt`);
    const home = mkdtempSync(join(tmpdir(), "pw-spawn-"));
    mkdirSync(join(home, "run"), { recursive: true });
    const execs: string[][] = [];
    const roots = new PeerRoots({ mossHome: home, launcher: LAUNCHER, exec: async (argv) => {
      execs.push([...argv]);
      if (argv[1] === "acl" && argv[2] === "forget") return { code: 0, stdout: JSON.stringify([{ path: argv[4], status: "removed" }]), stderr: "" };
      return { code: 0, stdout: status([]), stderr: "" };
    } });
    const closed: string[] = [];
    const notices: { kind: string; text: string; where: Record<string, string | undefined> }[] = [];
    const ran: { checked?: { root: string; stamped: readonly string[] }; verified?: string | undefined }[] = [];
    const inner = (checked?: { root: string; stamped: readonly string[]; verify: () => string | undefined }): FencedSpawner => ({
      available: true,
      run: async () => {
        // As win-fenced does: the stamps, then the verify, then the launch (refused when it says something changed).
        o.race?.(fs);
        const verified = checked?.verify();
        ran.push(checked === undefined ? {} : { checked: { root: checked.root, stamped: checked.stamped }, verified });
        if (verified !== undefined) return { kind: "refused", reason: verified };
        if (checked !== undefined) o.plant?.(fs);
        return { kind: "exited", code: 0, stdout: "ok", stderr: "", shell: "git-bash" };
      },
    });
    const policy = { allowWrite: ["C:\\Users\\me\\AppData\\Local\\Temp\\p", ROOT], denyWrite: [`${ROOT}\\**\\*.[gG][iI][tT]`, `${ROOT}\\**\\.[eE][nN][vV][rR][cC]`], denyRead: [] };
    const sp = peerFolderSpawnerWindows({
      folder: { path: ROOT, denyWrite: policy.denyWrite }, root: "C:\\Users\\me\\AppData\\Local\\Temp\\p",
      fence: { policy: () => policy as never }, inner, roots, fs,
      quarantine: { mossHome: "C:\\Users\\me\\.moss", sid: SID, systemRoot: "C:\\Windows", exec: async () => ({ code: 0, stdout: "", stderr: "" }) },
      volume: () => ({ fs: o.fsName ?? "NTFS", serial: 7n }), spelling: { long: (p) => p },
      close: (p) => { closed.push(p); return undefined; }, notice: (n) => notices.push(n),
      computerName: (d) => (d === "d_alpha" ? "Alpha" : undefined),
      ...(o.noticed ? { noticed: o.noticed } : {}), ...(o.now ? { now: o.now } : {}),
    });
    const run = () => sp.run({ command: "x", cwd: ROOT, env: {}, timeoutMs: 1000, who: { caller: o.caller ?? PEER } } as FencedRun);
    return { fs, roots, ran, run, closed, notices, execs };
  }

  test("the fence stamps exactly the held entries recorded; a planted .git is moved aside after, and said in the note", async () => {
    const s = setup({ plant: (fs) => fs.file(`${ROOT}\\new\\.git\\hooks\\post-checkout`) });
    const r = await s.run();
    expect(s.ran).toEqual([{ checked: { root: ROOT, stamped: expect.arrayContaining([`${ROOT}\\.envrc`, `${ROOT}\\repo\\.git`]) }, verified: undefined }]);
    expect(r.kind === "exited" && r.note).toContain(`${ROOT}\\new\\.git (a held name the command made) was moved aside`);
    expect(s.fs.exists(`${ROOT}\\new\\.git`)).toBe(false);
    expect(s.roots.roots()).toEqual([expect.objectContaining({ path: ROOT, computer: "Alpha" })]);
  });

  test("a rename between the record and the stamps (a local command in the same folder): the launch is refused", async () => {
    const s = setup({ race: (fs) => { fs.rename(`${ROOT}\\repo`, `${ROOT}\\repo-old`); fs.mkdirp(`${ROOT}\\repo\\.git`); } });
    const r = await s.run();
    expect(r).toEqual({ kind: "refused", reason: expect.stringContaining("changed before the command started") });
  });

  test("what is moved aside is closed to other accounts, and the person is told where it went (the environment by name, never a device id)", async () => {
    const s = setup({ plant: (fs) => fs.file(`${ROOT}\\new\\.git\\hooks\\post-checkout`) });
    const r = await s.run();
    expect(s.closed.length).toBe(1);
    expect(s.notices).toEqual([{ kind: "peer-folder-moved-aside", text: PEER_FOLDER_MOVED_TEXT, where: { computer: "Alpha", folder: ROOT, file: "C:\\Users\\me\\.moss\\quarantine" } }]);
    expect(r.kind === "exited" && r.note).not.toContain("C:\\Users\\me\\.moss\\quarantine");
    const anon = setup({ caller: { kind: "peer", device: "dev_0123456789abcdef" } as unknown as Caller, plant: (fs) => fs.file(`${ROOT}\\x\\.envrc`) });
    await anon.run();
    expect(anon.notices[0]?.where.computer).toBe("another environment");
    expect(JSON.stringify(anon.notices)).not.toContain("dev_0123456789abcdef");
    // Plain words on who can open what was moved: the person and the system (win-close.ts `closedSddl`), within the
    // notice's 400 characters.
    expect(PEER_FOLDER_MOVED_TEXT).toContain("which only you and the system can open");
    // The security reviewer's item 4: moving back blindly can run code.
    expect(PEER_FOLDER_MOVED_TEXT).toContain("They can run code when you use the folder (git hooks, editor tasks, direnv): move back only what you recognise and have looked at.");
    expect(PEER_FOLDER_MOVED_TEXT.length).toBeLessThanOrEqual(400);
  });

  test("one moved-aside notice per folder per hour, the same window as the holder's notice; the log line every time", async () => {
    expect(MOVED_NOTICE_WINDOW_MS).toBe(HOLDER_NOTICE_WINDOW_MS);
    const noticed = new Map<string, number>();
    let t = 1_000;
    const plant = (fs: FakeWinFs) => fs.file(`${ROOT}\\new${t}\\.envrc`);
    const a = setup({ noticed, now: () => t, plant });
    await a.run();
    t += 60_000;
    const b = setup({ noticed, now: () => t, plant });
    await b.run();
    expect(a.notices.length + b.notices.length).toBe(1);
    t += MOVED_NOTICE_WINDOW_MS;
    const c = setup({ noticed, now: () => t, plant });
    await c.run();
    expect(c.notices.length).toBe(1);
  });

  test("a volume that isn't NTFS: temp only, and the bot is told why in words", async () => {
    const s = setup({ fsName: "ReFS" });
    const r = await s.run();
    expect(s.ran).toEqual([{}]);
    expect(r.kind === "exited" && r.note).toContain(`not NTFS`);
    expect(r.kind === "exited" && r.note).toContain(`so it ran without access to ${ROOT}`);
  });

  test("a move that fails puts the folder on the unchecked list: end problems now, and the next call gets no folder", async () => {
    const s = setup({ plant: (fs) => { fs.file(`${ROOT}\\x\\.envrc`); fs.failRename.set(`${ROOT}\\x\\.envrc`.toLowerCase(), "EPERM"); } });
    const r = await s.run();
    expect(r.kind === "exited" && r.endProblems?.unswept.length).toBeGreaterThan(0);
    expect(r.kind === "exited" && r.endProblems?.notMoved[0]?.path).toBe(`${ROOT}\\x\\.envrc`);
    // The grant is taken back as soon as this call lets go of the folder (the security reviewer's order, point 2).
    await s.roots.withFolder(ROOT, async () => {});
    expect(s.execs.filter((c) => c[1] === "acl" && c[2] === "forget").map((c) => c[4])).toEqual([ROOT]);
    expect(s.roots.roots()).toEqual([]);
    const again = await s.run();
    expect(s.ran.at(-1)).toEqual({});
    expect(again.kind === "exited" && again.note).toContain("has to look at it first");
  });
});
