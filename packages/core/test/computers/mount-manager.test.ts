// The mount manager (src/mount/manager.ts, lane XC's engine slice 1): where another computer's files are a live folder
// in a bot's shell, `<scratch>/home/<Computer>`, keyed by scratch folder, and what the bot is told when none can be
// had. No mount is made here: a fake starter stands for the helper, and "command" scope only makes and lists points.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { MountInvalidators } from "../../src/mount/invalidators";
import { LiveMounts } from "../../src/fence/live-mounts";
import { MountManager, endedAfterLine, endedDuringLine, offlineLine, unsafeSegment, type MountHandle, type MountManagerOptions, type MountSupport, type OtherComputer, type PointFs } from "../../src/mount/manager";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const POSIX = process.platform !== "win32";
const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

function scratchDir(): string {
  // The disk's own spelling, as the manager reads it (Windows: the long names, not a short 8.3 one).
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), "mount-manager-")));
  dirs.push(d);
  const s = join(d, "scratch", "ada");
  mkdirSync(s, { recursive: true });
  return s;
}

/** A session-scoped mount that only records: `gone` settles when the test says, `end` when the test lets it. */
class FakeHandle implements MountHandle {
  readonly mountId = "fake-mount-0001";
  ended: string[] = [];
  #gone!: (why: string) => void;
  readonly gone = new Promise<string>((r) => { this.#gone = r; });
  release: () => void = () => {};
  hold = false;
  die(why: string): void { this.#gone(why); }
  end(reason: string): Promise<void> {
    this.ended.push(reason);
    if (!this.hold) return Promise.resolve();
    return new Promise((r) => { this.release = r; });
  }
}

/** A starter as the tests write it: `start` alone (it mounts by handle unless the row says otherwise). */
type TestStarter = { byHandle?: boolean; start: (o: { computer: string; point: string; expect: string; sessions: readonly string[] }) => Promise<MountHandle>; clearLeftover?: (o: { point: string; expect: string }) => Promise<true | string> };

function make(o: { support?: MountSupport; others?: OtherComputer[]; starter?: TestStarter; verify?: MountManagerOptions["verify"]; os?: Os; fs?: PointFs; profileGuard?: () => true | string; startRetryMs?: number[]; log?: (line: string) => void } = {}) {
  const live = new LiveMounts();
  const others = o.others ?? [{ name: "Studio", online: true }];
  const m = new MountManager({
    os: o.os ?? os, live, support: () => o.support ?? { scope: "command" }, others: () => others,
    ...(o.starter ? { starter: { byHandle: o.starter.byHandle ?? true, start: o.starter.start, ...(o.starter.clearLeftover ? { clearLeftover: o.starter.clearLeftover } : {}) } } : {}), profileGuard: o.profileGuard ?? (() => true),
    ...(o.verify ? { verify: o.verify } : {}), ...(o.fs ? { fs: o.fs } : {}), ...(o.startRetryMs ? { startRetryMs: o.startRetryMs } : {}), ...(o.log ? { log: o.log } : {}),
    ...(POSIX ? { uid: process.getuid!() } : {}),
  });
  return { m, live, others };
}

describe("the mount manager: the point", () => {
  test("command scope: home/<Environment> made 0700 in the scratch folder, listed live; an offline environment gets none", async () => {
    const scratch = scratchDir();
    const { m, live } = make({ others: [{ name: "Studio", online: true }, { name: "Laptop", online: false }] });
    m.attach("s1", scratch);
    const points = await m.prepare("s1");
    expect(points.map(({ computer, point }) => ({ computer, point }))).toEqual([{ computer: "Studio", point: join(scratch, "home", "Studio") }]);
    expect(live.points()).toEqual([join(scratch, "home", "Studio")]);
    expect(existsSync(join(scratch, "home", "Laptop"))).toBe(false);
    if (POSIX) {
      expect(statSync(join(scratch, "home")).mode & 0o777).toBe(0o700);
      expect(statSync(join(scratch, "home", "Studio")).mode & 0o777).toBe(0o700);
    }
    expect(m.notes("s1")).toEqual([]);
    expect(m.canMount()).toBe(true);
  });

  test("a link planted at home/ is never followed: unavailable, nothing made where it points", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const elsewhere = join(scratch, "..", "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(scratch, "home"));
    const { m, live } = make();
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(live.points()).toEqual([]);
    expect(lstatSync(join(scratch, "home")).isSymbolicLink()).toBe(true); // left as it is
    const [line] = m.notes("s1");
    expect(line).toContain("The live folder for Studio could not be made here");
    expect(line).toContain("home/ in your scratch folder is a link");
    expect(line).toContain("`cd home/Studio/…`");
  });

  test("a link or a file at home/<Environment>: unavailable, left as it is", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    mkdirSync(join(scratch, "home"));
    symlinkSync(join(scratch, ".."), join(scratch, "home", "Studio"));
    writeFileSync(join(scratch, "home", "Laptop"), "mine");
    const { m } = make({ others: [{ name: "Studio", online: true }, { name: "Laptop", online: true }] });
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    const notes = m.notes("s1").join("\n");
    expect(notes).toContain("home/Studio in your scratch folder is a link");
    expect(notes).toContain("home/Laptop in your scratch folder isn't a folder");
    expect(lstatSync(join(scratch, "home", "Studio")).isSymbolicLink()).toBe(true);
  });

  test("a point that holds the bot's own files: unavailable, naming the folder to move or empty; nothing removed", async () => {
    const scratch = scratchDir();
    mkdirSync(join(scratch, "home", "Studio"), { recursive: true });
    writeFileSync(join(scratch, "home", "Studio", "notes.txt"), "mine");
    const { m } = make();
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    expect(m.notes("s1")[0]).toContain("home/Studio in your scratch folder holds files of yours from before, read-only to you now");
    expect(readdirSync(join(scratch, "home", "Studio"))).toEqual(["notes.txt"]);
  });

  test("the upgrade path: a bot-made home/ with its files, now held, then mount support arrives: nothing of the bot's deleted or shadowed, each line said once", async () => {
    const scratch = scratchDir();
    mkdirSync(join(scratch, "home", "Studio"), { recursive: true });
    writeFileSync(join(scratch, "home", "notes.md"), "mine");
    writeFileSync(join(scratch, "home", "Studio", "draft.txt"), "draft");
    let support: MountSupport = { none: "no helper yet" };
    const live = new LiveMounts();
    const starts: string[] = [];
    const m = new MountManager({
      os, live, support: () => support, others: () => [{ name: "Studio", online: true }, { name: "Laptop", online: true }],
      starter: { byHandle: true, start: async (s) => { starts.push(s.computer); return new FakeHandle(); } }, profileGuard: () => true,
      homeHeld: () => true, ...(POSIX ? { uid: process.getuid!() } : {}),
    });
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    // Held from this version on, support or not: what of its own is there, read-only to it now, and the way out.
    const first = m.notes("s1");
    expect(first.length).toBe(1);
    expect(first[0]).toContain("Your scratch folder's home/ holds things of yours from before (notes.md)");
    expect(first[0]).toContain("none of your file tools (Write, Edit, NotebookEdit) can change, move or remove them");
    expect(first[0]).toContain("ask the person to move them out");
    await m.prepare("s1");
    expect(m.notes("s1")).toEqual([]);
    support = { scope: "session" }; // the helper arrives
    const points = await m.prepare("s1");
    // Laptop's point is new and empty: mounted; Studio's holds the bot's draft: never mounted over (no shadowing).
    expect(points.map((p) => p.computer)).toEqual(["Laptop"]);
    expect(starts).toEqual(["Laptop"]);
    // (On Windows the helper makes Laptop's point itself; this starter is a stand-in, so none is there.)
    expect(readdirSync(join(scratch, "home")).sort()).toEqual(os === "windows" ? ["Studio", "notes.md"] : ["Laptop", "Studio", "notes.md"]);
    expect(readdirSync(join(scratch, "home", "Studio"))).toEqual(["draft.txt"]);
    const said = m.notes("s1");
    expect(said.length).toBe(1);
    expect(said[0]).toContain("home/Studio in your scratch folder holds files of yours from before, read-only to you now");
    expect(said[0]).toContain("copy what you need out of it, then ask the person to move or empty that folder");
    await m.prepare("s1");
    expect(m.notes("s1")).toEqual([]);
  });

  test("support goes, or the guard says no: every live folder ends at the next command (never kept past what allowed it)", async () => {
    for (const lose of ["support", "guard"] as const) {
      const scratch = scratchDir();
      let support: MountSupport = { scope: "session" };
      let guard: true | string = true;
      const handles: FakeHandle[] = [];
      const live = new LiveMounts();
      const m = new MountManager({
        os, live, support: () => support, others: () => [{ name: "Studio", online: true }],
        starter: { byHandle: true, start: async () => { const h = new FakeHandle(); handles.push(h); return h; } }, profileGuard: () => guard,
        ...(POSIX ? { uid: process.getuid!() } : {}),
      });
      m.attach("s1", scratch);
      expect((await m.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
      expect(live.points().length).toBe(1);
      if (lose === "support") support = { none: "the helper went" };
      else guard = "not every sandbox denies writes to the live folders' place yet";
      expect(await m.prepare("s1")).toEqual([]);
      expect(handles[0]!.ended.length).toBe(1);
      expect(live.points()).toEqual([]);
      expect(m.folders("s1")).toEqual([]);
      // The guard's reason is said once; support gone says nothing (the prompt never promised a live folder then).
      expect(m.notes("s1").length).toBe(lose === "guard" ? 1 : 0);
    }
  });

  test("a variant spelling on a disk that folds case (`Home`) doesn't stand in for home/", async () => {
    const scratch = scratchDir();
    // The disk's answer faked: realpath gives the case the bot made.
    const real: PointFs = {
      lstat: (p) => lstatSync(p), mkdir: (p, mode) => mkdirSync(p, { mode }), readdir: (p) => readdirSync(p),
      realpath: (p) => { const r = realpathSync.native(p); return r === join(scratch, "home") ? join(scratch, "Home") : r; },
    };
    const { m } = make({ fs: real });
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    expect(m.notes("s1")[0]).toContain("is spelt differently on disk (Home)");
  });

  test("home/ renamed and a link put in its place after the point was made: the next command finds it, the place ends", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const { m, live } = make();
    m.attach("s1", scratch);
    expect((await m.prepare("s1")).length).toBe(1);
    renameSync(join(scratch, "home"), join(scratch, "home2"));
    symlinkSync(join(scratch, "home2"), join(scratch, "home"));
    expect(await m.prepare("s1")).toEqual([]);
    expect(live.points()).toEqual([]);
    expect(m.notes("s1")[0]).toContain("home/ in your scratch folder is a link");
  });

  test("a point that doesn't exist yet is made at the command, even when home/ was removed meanwhile", async () => {
    const scratch = scratchDir();
    const { m, others } = make();
    m.attach("s1", scratch);
    await m.prepare("s1");
    rmSync(join(scratch, "home"), { recursive: true });
    // Made again, the same way, before the next command; a computer paired later gets its point then too.
    others.push({ name: "Laptop", online: true });
    expect((await m.prepare("s1")).map((p) => p.computer).sort()).toEqual(["Laptop", "Studio"]);
    expect(existsSync(join(scratch, "home", "Studio"))).toBe(true);
    expect(existsSync(join(scratch, "home", "Laptop"))).toBe(true);
  });

  test("names: one plain folder, never memory, never two environments on one folded folder", async () => {
    expect(unsafeSegment("Studio", "linux")).toBeUndefined();
    expect(unsafeSegment("memory", "linux")).toContain("memory");
    expect(unsafeSegment("MEMORY", "macos")).toContain("memory");
    expect(unsafeSegment("a/b", "linux")).toBeDefined();
    expect(unsafeSegment("..", "linux")).toBeDefined();
    expect(unsafeSegment("a\nb", "linux")).toBeDefined();
    expect(unsafeSegment("CON", "windows")).toBeDefined();
    expect(unsafeSegment("a.", "windows")).toBeDefined();
    const scratch = scratchDir();
    const { m } = make({ os: "macos", others: [{ name: "Studio", online: true }, { name: "studio", online: true }] });
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    expect(m.notes("s1").every((l) => l.includes("another environment's name is the same folder"))).toBe(true);
  });
});

describe("the mount manager: no live folder here", () => {
  test("none on this environment at all: nothing made, nothing told (the prompt said only cp and mv); a helper later counts", async () => {
    const scratch = scratchDir();
    let support: MountSupport = { none: "no mount helper for Linux on this environment yet" };
    const live = new LiveMounts();
    const m = new MountManager({ os, live, support: () => support, others: () => [{ name: "Studio", online: true }] });
    m.attach("s1", scratch);
    expect(m.canMount()).toBe(false);
    expect(await m.prepare("s1")).toEqual([]);
    expect(m.notes("s1")).toEqual([]);
    expect(existsSync(join(scratch, "home"))).toBe(false);
    support = { scope: "command" };
    expect((await m.prepare("s1")).length).toBe(1);
  });

  test("none for one computer: told once per session and environment, never retried on its own", async () => {
    const scratch = scratchDir();
    const { m } = make({ starter: { start: async () => { throw new Error("the helper exited at once"); } }, support: { scope: "session" } });
    m.attach("s1", scratch);
    m.attach("s2", scratch);
    await m.prepare("s1");
    expect(m.notes("s1")).toEqual(["The live folder for Studio could not be made here (the helper exited at once); `cd home/Studio/…` to run a command there, and the copy commands (`cp`, `mv` between home/<Environment>/ paths) still work."]);
    await m.prepare("s1");
    expect(m.notes("s1")).toEqual([]);
    expect(m.notes("s2").length).toBe(1); // the bot's other session is told too
  });

  test("a launcher that failed before its ready byte: unavailable and unlisted; tried again once the environment changes", async () => {
    const scratch = scratchDir();
    const { m, live, others } = make();
    m.attach("s1", scratch);
    await m.prepare("s1");
    m.commandFailed("s1", "Studio", "bubblewrap isn't where the launcher accepts it");
    expect(live.points()).toEqual([]);
    expect(await m.prepare("s1")).toEqual([]);
    expect(m.notes("s1")[0]).toContain("(bubblewrap isn't where the launcher accepts it)");
    others[0]!.online = false;
    await m.computersChanged();
    others[0]!.online = true;
    await m.computersChanged();
    expect((await m.prepare("s1")).length).toBe(1);
  });

  test("session scope without a starter is none at all; a starter that throws: unavailable with its reason", async () => {
    const scratch = scratchDir();
    const a = make({ support: { scope: "session" } });
    a.m.attach("s1", scratch);
    expect(await a.m.prepare("s1")).toEqual([]);
    expect(a.m.canMount()).toBe(false);
    expect(a.m.notes("s1")).toEqual([]);
    const b = make({ support: { scope: "session" }, starter: { start: async () => { throw new Error("the helper exited at once"); } } });
    b.m.attach("s9", scratchDir());
    await b.m.prepare("s9");
    expect(b.m.notes("s9")[0]).toContain("(the helper exited at once)");
  });
});

describe("the mount manager: an environment just back", () => {
  const REFUSED = "moss-mount: the mount was refused (input/output error): this environment's folder is unavailable here";
  test("a mount the kernel refused while the environment's link settled is tried again, and then it is live", async () => {
    let tries = 0;
    const lines: string[] = [];
    const { m, live } = make({ support: { scope: "session" }, startRetryMs: [10, 10, 10], log: (l) => lines.push(l), starter: { start: async () => { if (++tries < 3) throw new Error(REFUSED); return new FakeHandle(); } } });
    m.attach("s1", scratchDir());
    await m.prepare("s1");
    expect([tries, m.notes("s1"), live.points().length]).toEqual([3, [], 1]);
    // The engine's log says the retry fired and what it cost.
    expect(lines.filter((l) => /^mount: Studio mounted on try 3, [0-9.]+ s after the first$/.test(l))).toHaveLength(1);
  });

  test("still refused after the tries: unavailable, and the bot is told to try again in a moment", async () => {
    let tries = 0;
    const { m, live } = make({ support: { scope: "session" }, startRetryMs: [10, 10], starter: { start: async () => { tries++; throw new Error(REFUSED); } } });
    m.attach("s1", scratchDir());
    await m.prepare("s1");
    expect([tries, live.points()]).toEqual([3, []]);
    expect(m.notes("s1")[0]).toContain("try again in a moment");
  });

  test("a refusal of another kind is told at once, never tried again", async () => {
    let tries = 0;
    const { m } = make({ support: { scope: "session" }, startRetryMs: [10, 10], starter: { start: async () => { tries++; throw new Error("the helper exited at once"); } } });
    m.attach("s1", scratchDir());
    await m.prepare("s1");
    expect(tries).toBe(1);
    expect(m.notes("s1")[0]).not.toContain("try again in a moment");
  });
});

describe("the mount manager: a missing piece the person can install", () => {
  test("none to tell (Windows: WinFsp isn't installed): said once per session and environment; once installed, the folder comes", async () => {
    const scratch = scratchDir();
    let support: MountSupport = { none: "WinFsp isn't installed on this environment; install it from https://winfsp.dev", tell: true };
    const h = new FakeHandle();
    const live = new LiveMounts();
    const m = new MountManager({
      os, live, support: () => support, others: () => [{ name: "Studio", online: true }, { name: "Laptop", online: false }],
      starter: { byHandle: true, start: async () => h }, profileGuard: () => true, ...(POSIX ? { uid: process.getuid!() } : {}),
    });
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    expect(m.notes("s1")).toEqual(["The live folder for Studio could not be made here (WinFsp isn't installed on this environment; install it from https://winfsp.dev); `cd home/Studio/…` to run a command there, and the copy commands (`cp`, `mv` between home/<Environment>/ paths) still work."]);
    await m.prepare("s1");
    expect(m.notes("s1")).toEqual([]);
    support = { scope: "session" };
    expect((await m.prepare("s1")).length).toBe(1);
    await m.close("s1");
  });

  test("Windows: a folder of the bot's already at the point is never mounted over; it is said once", async () => {
    const scratch = scratchDir();
    mkdirSync(join(scratch, "home", "Studio"), { recursive: true });
    writeFileSync(join(scratch, "home", "Studio", "draft.txt"), "draft");
    const starts: string[] = [];
    const { m } = make({ os: "windows", support: { scope: "session" }, starter: { start: async (s) => { starts.push(s.computer); return new FakeHandle(); } } });
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    expect(starts).toEqual([]);
    expect(m.notes("s1")[0]).toContain("home/Studio in your scratch folder holds files of yours from before");
    expect(readdirSync(join(scratch, "home", "Studio"))).toEqual(["draft.txt"]);
  });

  test("Windows: the helper makes the point itself; the manager hands it the scratch folder's and home's identities only", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const seen: { point: string; expect: string }[] = [];
    const { m } = make({ os: "windows", support: { scope: "session" }, starter: { start: async (s) => { seen.push({ point: s.point, expect: s.expect }); return new FakeHandle(); } } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    const id = (p: string) => { const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; };
    expect(seen).toEqual([{ point: join(scratch, "home", "Studio"), expect: [scratch, join(scratch, "home")].map(id).join(",") }]);
    expect(existsSync(join(scratch, "home", "Studio"))).toBe(false);
    // The next command keeps it: the same two folders, checked again, are the ones it was made in.
    expect((await m.prepare("s1")).length).toBe(1);
    expect(seen.length).toBe(1);
    expect(m.notes("s1")).toEqual([]);
    await m.close("s1");
  });
});

describe("the mount manager: THE HARD GUARD (the security review's conditions 1 and 2)", () => {
  test("a session-scoped mount is never had without a by-handle helper AND the profile denies in place", async () => {
    const h = new FakeHandle();
    let starts = 0;
    const start = async () => { starts++; return h; };
    for (const o of [{ byHandle: false, guard: () => true as const, said: false }, { byHandle: true, guard: () => "MOSS's home folder has a * or ? in its path, which a sandbox pattern can't spell exactly", said: true }, { byHandle: true, guard: undefined, said: true }]) {
      const live = new LiveMounts();
      const m = new MountManager({
        os, live, support: () => ({ scope: "session" }), others: () => [{ name: "Studio", online: true }],
        starter: { byHandle: o.byHandle, start }, ...(o.guard ? { profileGuard: o.guard } : {}),
      });
      m.attach("s1", scratchDir());
      expect(m.canMount()).toBe(false);
      expect(await m.prepare("s1")).toEqual([]);
      // No helper that mounts by handle: nothing said (nothing promised one); the guard's own reason: said once.
      expect(m.notes("s1").length).toBe(o.said ? 1 : 0);
    }
    expect(starts).toBe(0);
  });

  test("the helper is given the three folders' identities, scratch, home and the point, read without following a link", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const seen: string[] = [];
    const { m } = make({ support: { scope: "session" }, starter: { start: async (s) => { seen.push(s.expect); return new FakeHandle(); } } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    const id = (p: string) => { const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; };
    expect(seen).toEqual([[scratch, join(scratch, "home"), join(scratch, "home", "Studio")].map(id).join(",")]);
  });

  test("command scope: each command's point comes with the identities as checked before it", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const read: string[] = [];
    const fs: PointFs = {
      lstat: (x) => lstatSync(x), mkdir: (x, mode) => mkdirSync(x, { mode }), readdir: (x) => readdirSync(x), realpath: (x) => realpathSync.native(x),
      identity: (x) => { read.push(x); const st = lstatSync(x, { bigint: true }); return `${st.dev}:${st.ino}`; },
    };
    const { m } = make({ fs });
    m.attach("s1", scratch);
    const onDisk = () => { const base = realpathSync.native(scratch); return [base, join(base, "home"), join(base, "home", "Studio")].map((x) => { const st = lstatSync(x, { bigint: true }); return `${st.dev}:${st.ino}`; }).join(","); };
    const [p] = await m.prepare("s1");
    expect(p!.expect).toMatch(/^\d+:\d+,\d+:\d+,\d+:\d+$/);
    expect(p!.expect).toBe(onDisk());
    rmSync(join(scratch, "home"), { recursive: true });
    read.length = 0;
    const [q] = await m.prepare("s1"); // made again, and its identities read AFRESH from the disk
    expect(read.length).toBeGreaterThanOrEqual(3);
    expect(q!.expect).toBe(onDisk());
    // A volume that gives a new folder a new number (APFS) shows a new string; ext4 may hand the freed numbers straight
    // back, so on Linux the same string is the same truth (manager.ts `#point`: a dev:ino proves "a folder with that number").
    if (process.platform === "darwin") expect(q!.expect).not.toBe(p!.expect);
  });
});

describe("the mount manager: a session-scoped mount's life", () => {
  test("one mount per scratch folder: shared by the bot's sessions, started once, ended with the last", async () => {
    const scratch = scratchDir();
    const handles: FakeHandle[] = [];
    let starts = 0;
    const { m, live } = make({ support: { scope: "session" }, starter: { start: async () => { starts++; await Bun.sleep(5); const h = new FakeHandle(); handles.push(h); return h; } } });
    m.attach("main", scratch);
    m.attach("side", scratch);
    await Promise.all([m.prepare("main"), m.prepare("side")]);
    expect(starts).toBe(1);
    expect(live.points()).toEqual([join(scratch, "home", "Studio")]);
    expect(m.sessionsAt(join(scratch, "home", "Studio"))).toEqual(["main", "side"]);
    await m.detach("main");
    expect(handles[0]!.ended).toEqual([]);
    await m.detach("side");
    expect(handles[0]!.ended).toEqual(["the session ended"]);
    expect(live.points()).toEqual([]);
  });

  test("listed through its end, unlisted in the same step as the kernel mount goes", async () => {
    const scratch = scratchDir();
    const h = new FakeHandle();
    h.hold = true;
    const { m, live } = make({ support: { scope: "session" }, starter: { start: async () => h } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    const ending = m.detach("s1");
    await Bun.sleep(1);
    expect(live.points()).toEqual([join(scratch, "home", "Studio")]); // still mounted: still a stop for every walker
    h.release();
    await ending;
    expect(live.points()).toEqual([]);
  });

  test("a mount that ends by itself while its environment is still online: unlisted at once, made again at the next command (once, not on every command)", async () => {
    const scratch = scratchDir();
    let n = 0;
    const hs: FakeHandle[] = [];
    const lines: string[] = [];
    const { m, live } = make({ support: { scope: "session" }, log: (l) => lines.push(l), starter: { start: async () => { n++; const h = new FakeHandle(); hs.push(h); return h; } } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    hs[0]!.die("the link was lost");
    await Bun.sleep(1);
    expect(live.points()).toEqual([]);
    expect(lines.some((l) => l.includes("ended by itself: the link was lost"))).toBe(true);
    expect((await m.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
    expect(n).toBe(2);
    expect(live.points()).toEqual([join(scratch, "home", "Studio")]);
    await m.prepare("s1");
    expect(n).toBe(2);
  });

  test("a start that fails stays unavailable: told once, not tried again until something changes", async () => {
    const scratch = scratchDir();
    let n = 0;
    const { m, others } = make({ support: { scope: "session" }, starter: { start: async () => { n++; throw new Error("no helper answered"); } } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    await m.prepare("s1");
    expect(n).toBe(1);
    expect(m.notes("s1")).toEqual([expect.stringContaining("no helper answered")]);
    others[0]!.online = false; await m.computersChanged();
    others[0]!.online = true; await m.computersChanged();
    await m.prepare("s1");
    expect(n).toBe(2);
  });

  test("a mount that ends by itself during a command: that command's note says files written through it may be incomplete", async () => {
    const scratch = scratchDir();
    const hs: FakeHandle[] = [];
    const { m } = make({ support: { scope: "session" }, starter: { start: async () => { const h = new FakeHandle(); hs.push(h); return h; } } });
    await m.before("s1", scratch);
    hs[0]!.die("the helper's link closed");
    await Bun.sleep(1);
    const notes = m.notes("s1");
    expect(notes).toContain(endedDuringLine("Studio"));
    expect(endedDuringLine("Studio")).toBe("The live folder for Studio ended during this command: files written through it may be incomplete; check them.");
  });

  test("a mount that ends by itself just after a command: the next command's note says so; long after one, no such line", async () => {
    const scratch = scratchDir();
    const hs: FakeHandle[] = [];
    const { m } = make({ support: { scope: "session" }, starter: { start: async () => { const h = new FakeHandle(); hs.push(h); return h; } } });
    await m.before("s1", scratch);
    expect(m.notes("s1")).toEqual([]);
    hs[0]!.die("the helper's link closed");
    await Bun.sleep(1);
    await m.before("s1", scratch);
    expect(m.notes("s1")).toContain(endedAfterLine("Studio"));

    const scratch2 = scratchDir();
    const hs2: FakeHandle[] = [];
    const b = make({ support: { scope: "session" }, starter: { start: async () => { const h = new FakeHandle(); hs2.push(h); return h; } } });
    b.m.attach("s2", scratch2);
    await b.m.prepare("s2");
    hs2[0]!.die("the helper's link closed");
    await Bun.sleep(1);
    expect(b.m.notes("s2").some((l) => l.includes("may be incomplete"))).toBe(false);
  });

  test("an environment that goes offline while its live folder is had: the bot is told once, in a plain line; back online, it is made again", async () => {
    const scratch = scratchDir();
    const { m, others } = make({ support: { scope: "command" }, others: [{ name: "Studio", online: true }] });
    m.attach("s1", scratch);
    expect((await m.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
    others[0]!.online = false;
    await m.computersChanged();
    expect(await m.prepare("s1")).toEqual([]);
    expect(m.notes("s1")).toEqual([offlineLine("Studio")]);
    expect(m.notes("s1")).toEqual([]);
    others[0]!.online = true;
    await m.computersChanged();
    expect((await m.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
  });

  test("an environment that goes off or is unpaired, and main moving: the mount ends", async () => {
    const scratch = scratchDir();
    const hs: FakeHandle[] = [];
    const { m, live, others } = make({ support: { scope: "session" }, others: [{ name: "Studio", online: true }, { name: "Laptop", online: true }], starter: { start: async () => { const h = new FakeHandle(); hs.push(h); return h; } } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    expect(live.points().length).toBe(2);
    others[0]!.online = false;
    others.splice(1, 1);
    await m.computersChanged();
    expect(hs.map((h) => h.ended[0]).sort()).toEqual(["Laptop was unpaired", "Studio is off"]);
    expect(live.points()).toEqual([]);
    others[0]!.online = true;
    await m.computersChanged();
    await m.prepare("s1");
    await m.endAll("this environment is no longer main");
    expect(hs[2]!.ended).toEqual(["this environment is no longer main"]);
    expect(live.points()).toEqual([]);
  });

  test("before each later command: the mount read back (never by touching the point itself); gone from there, it ends", async () => {
    const scratch = scratchDir();
    const point = join(scratch, "home", "Studio");
    let mounted = false;
    let there = true;
    const touched: string[] = [];
    const fs: PointFs = {
      lstat: (p) => { if (mounted && p === point) touched.push(p); return lstatSync(p); },
      mkdir: (p, mode) => mkdirSync(p, { mode }), readdir: (p) => readdirSync(p),
      realpath: (p) => { if (mounted && p === point) touched.push(p); return realpathSync.native(p); },
      identity: (p) => { if (mounted && p === point) touched.push(p); const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; },
    };
    const h = new FakeHandle();
    const seen: string[] = [];
    const { m, live } = make({ fs, support: { scope: "session" }, starter: { start: async () => h }, verify: (p, handle) => { seen.push(`${p} ${handle.mountId}`); return there; } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    mounted = true;
    await m.prepare("s1");
    expect(touched).toEqual([]);
    expect(seen).toEqual([`${point} fake-mount-0001`, `${point} fake-mount-0001`]);
    there = false;
    expect(await m.prepare("s1")).toEqual([]);
    expect(h.ended.length).toBe(1);
    expect(live.points()).toEqual([]);
    expect(m.notes("s1")[0]).toContain("is no longer at home/Studio");
  });

  test("home/ renamed away while a mount is live (the table keeps the old text) and made again: another folder, the mount ends", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const h = new FakeHandle();
    const { m, live } = make({ support: { scope: "session" }, starter: { start: async () => h }, verify: () => true });
    m.attach("s1", scratch);
    expect((await m.prepare("s1")).length).toBe(1);
    renameSync(join(scratch, "home"), join(scratch, "home-away"));
    mkdirSync(join(scratch, "home", "Studio"), { recursive: true });
    expect(await m.prepare("s1")).toEqual([]);
    expect(h.ended.length).toBe(1);
    expect(live.points()).toEqual([]);
    expect(m.notes("s1")[0]).toContain("isn't the one the live folder for Studio was made in");
  });

  test("a mount that didn't land at its folder is ended, never listed", async () => {
    const h = new FakeHandle();
    const { m, live } = make({ support: { scope: "session" }, starter: { start: async () => h }, verify: () => false });
    m.attach("s1", scratchDir());
    expect(await m.prepare("s1")).toEqual([]);
    expect(h.ended).toEqual(["it didn't land at its folder"]);
    expect(live.points()).toEqual([]);
  });

  test("the session ends while its mount starts: the new mount ends at once, never listed", async () => {
    let let_go = undefined as (() => void) | undefined;
    const h = new FakeHandle();
    const { m, live } = make({ support: { scope: "session" }, starter: { start: () => new Promise((r) => { let_go = () => r(h); }) } });
    m.attach("s1", scratchDir());
    const p = m.prepare("s1");
    // (Until it is starting, however long that takes on a busy computer.)
    for (let i = 0; i < 2_000 && let_go === undefined; i++) await Bun.sleep(1);
    await m.detach("s1");
    let_go!();
    await p;
    expect(h.ended).toEqual(["ended while it started"]);
    expect(live.points()).toEqual([]);
  });
});

describe("the mount manager: condition 13 (a session mount is live only while its helper is)", () => {
  test("before a command, a helper that is no longer alive (stopped, or its link closed) means no live folder: ended (by force, in the starter) and the bot told", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const h = new FakeHandle();
    let alive = true;
    (h as MountHandle).alive = () => alive;
    const { m, live } = make({ support: { scope: "session" }, starter: { start: async () => h }, verify: () => true });
    m.attach("s1", scratch);
    expect((await m.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
    alive = false; // the mount table still reads right (verify: true), the helper is gone
    expect(await m.prepare("s1")).toEqual([]);
    expect(h.ended).toEqual(["the live folder for Studio is gone (its helper stopped)"]);
    expect(live.points()).toEqual([]);
    expect(m.notes("s1").join("\n")).toContain("the live folder for Studio is gone (its helper stopped)");
  });

  test("a start first clears what an earlier engine left on the point (never adopting it); one it can't clear keeps the point unused, with the reason", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const asked: { point: string; expect: string }[] = [];
    let starts = 0;
    const ok = make({ support: { scope: "session" }, starter: { start: async () => { starts++; return new FakeHandle(); }, clearLeftover: async (o) => { asked.push(o); return true; } } });
    ok.m.attach("s1", scratch);
    expect((await ok.m.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
    expect(asked.map((a) => a.point)).toEqual([join(scratch, "home", "Studio")]);
    expect(asked[0]!.expect).toMatch(/^\d+:\d+,\d+:\d+$/); // the scratch folder's and home's identities only
    expect(starts).toBe(1);
    const other = scratchDir();
    const no = make({ support: { scope: "session" }, starter: { start: async () => { starts++; return new FakeHandle(); }, clearLeftover: async () => "an earlier live folder at home/Studio in your scratch folder couldn't be taken down (moss-mount: busy)" } });
    no.m.attach("s2", other);
    expect(await no.m.prepare("s2")).toEqual([]);
    expect(starts).toBe(1);
    expect(no.m.notes("s2").join("\n")).toContain("couldn't be taken down (moss-mount: busy)");
  });
});

describe("the mount manager: a session-scoped point is listed before its mount is made", () => {
  test("listed while the helper starts (so the runtime's walk stops name it before the mount exists), and off again when the start fails, is ended under it, or doesn't land", async () => {
    for (const how of ["fails", "ended", "no-land", "ok"] as const) {
      const scratch = scratchDir();
      const point = join(scratch, "home", "Studio");
      let release!: (h: FakeHandle | Error) => void;
      const starting = new Promise<FakeHandle>((resolve, reject) => { release = (h) => (h instanceof Error ? reject(h) : resolve(h)); });
      const seen: string[][] = [];
      const { m, live } = make({
        support: { scope: "session" },
        starter: { start: () => { seen.push(live.points()); return starting; } },
        verify: () => how !== "no-land",
      });
      m.attach("s1", scratch);
      const prepared = m.prepare("s1");
      for (let i = 0; i < 100 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      // The helper is still starting: the point is already named, and nothing is mounted yet.
      expect(seen).toEqual([[point]]);
      expect(live.points()).toEqual([point]);
      if (how === "fails") release(new Error("the helper could not start"));
      else {
        const h = new FakeHandle();
        if (how === "ended") await m.detach("s1");
        release(h);
      }
      await prepared;
      expect([how, live.points()]).toEqual(how === "ok" ? [how, [point]] : [how, []]);
    }
  });
});

describe("the mount manager: a session mount's helper is told to drop what it kept", () => {
  test("registered while the mount is live, told through the handle, let go when the mount ends or the helper is gone", async () => {
    const scratch = scratchDir();
    const inv = new MountInvalidators();
    const handle = new FakeHandle();
    const told: string[] = [];
    (handle as unknown as { invalidate: () => void }).invalidate = () => { told.push("dropped"); };
    const live = new LiveMounts();
    const m = new MountManager({
      os, live, support: () => ({ scope: "session" }), others: () => [{ name: "Studio", online: true }], invalidators: inv,
      starter: { byHandle: true, start: async () => handle }, profileGuard: () => true, ...(POSIX ? { uid: process.getuid!() } : {}),
      verify: () => true,
    });
    m.attach("s1", scratch);
    await m.prepare("s1");
    expect(inv.invalidate("Studio")).toBe(1);
    expect(inv.invalidate("Laptop")).toBe(0);
    expect(told).toEqual(["dropped"]);
    await m.detach("s1");
    expect(inv.size).toBe(0);
    expect(inv.invalidate("Studio")).toBe(0);
    expect(told).toEqual(["dropped"]);
  });
});

describe("the mount manager: an entry swapped for a link", () => {
  test("a scratch folder that is a link to another folder gets no point and nothing is made where it leads", async () => {
    const root = scratchDir();
    mkdirSync(join(root, "elsewhere"), { recursive: true });
    symlinkSync(join(root, "elsewhere"), join(root, "entry"));
    const { m, live } = make();
    m.attach("s1", join(root, "entry"));
    expect(await m.prepare("s1")).toEqual([]);
    expect(live.points()).toEqual([]);
    expect(readdirSync(join(root, "elsewhere"))).toEqual([]);
    expect(m.notes("s1").join("\n")).toContain("scratch folder isn't a plain folder");
  });
});

// Linux alone (`/proc`): the block is not registered elsewhere.
if (process.platform === "linux") describe("the mount manager: the point is walked through handles (Linux)", () => {
  test("home/ swapped for a link after it was opened: the point is made in the folder that was opened, nothing is made where the link leads, and the point is refused", async () => {
    const scratch = scratchDir();
    const elsewhere = scratchDir();
    mkdirSync(join(scratch, "home"));
    let swapped = 0;
    const m = new MountManager({
      os: "linux", live: new LiveMounts(), support: () => ({ scope: "command" }), others: () => [{ name: "Studio", online: true }], profileGuard: () => true,
      uid: process.getuid!(),
      afterHomeOpened: () => { swapped++; renameSync(join(scratch, "home"), join(scratch, "home.moved")); symlinkSync(elsewhere, join(scratch, "home")); },
    });
    m.attach("s1", scratch);
    expect(await m.prepare("s1")).toEqual([]);
    const told = m.notes("s1").join("\n"); // said once
    console.log(`mount-manager handle walk: swapped ${swapped}x; in the opened home ${JSON.stringify(readdirSync(join(scratch, "home.moved")))}; at the link's target ${JSON.stringify(readdirSync(elsewhere))}; told ${JSON.stringify(told.slice(0, 120))}`);
    expect(swapped).toBe(1);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(told).toContain("isn't where it was made");
  });
  test("an ordinary walk: the point is made 0700 through the handles and its identities are the opened folders' own", async () => {
    const scratch = scratchDir();
    const m = new MountManager({ os: "linux", live: new LiveMounts(), support: () => ({ scope: "command" }), others: () => [{ name: "Studio", online: true }], profileGuard: () => true, uid: process.getuid!() });
    m.attach("s1", scratch);
    const [p] = await m.prepare("s1");
    expect(p!.point).toBe(join(scratch, "home", "Studio"));
    expect(p!.expect!.split(",").length).toBe(3);
    expect(statSync(join(scratch, "home", "Studio")).mode & 0o777).toBe(0o700);
    expect(p!.expect).toBe([scratch, join(scratch, "home"), p!.point].map((x) => { const st = statSync(x, { bigint: true }); return `${st.dev}:${st.ino}`; }).join(","));
  });
});


describe("the mount manager: an end says why, and a command that meets one waits for it", () => {
  test("every end writes one line with its reason: a live mount, one still starting, one not live", async () => {
    const scratch = scratchDir();
    const lines: string[] = [];
    const { m, others } = make({ support: { scope: "session" }, others: [{ name: "Studio", online: true }, { name: "Laptop", online: true }], log: (l) => lines.push(l), starter: { start: async (o) => { if (o.computer === "Laptop") await new Promise(() => {}); return new FakeHandle(); } } });
    m.attach("s1", scratch);
    void m.prepare("s1");
    await Bun.sleep(20);
    const point = join(scratch, "home", "Studio");
    others[0]!.online = false;
    others[1]!.online = false;
    await m.computersChanged();
    expect(lines).toContain(`mount: ended Studio at ${point}: Studio is off`);
    expect(lines).toContain("mount: Laptop ended before it was live: Laptop is off");
    // A place that is neither live nor starting (unavailable) is dropped with its reason too.
    const b = make({ support: { scope: "session" }, log: (l) => lines.push(l), starter: { start: async () => { throw new Error("no helper answered"); } } });
    b.m.attach("s2", scratchDir());
    await b.m.prepare("s2");
    await b.m.detach("s2");
    expect(lines).toContain("mount: Studio (unavailable) dropped: the session ended");
  });

  test("main moving away ends the mount with its own reason in the line", async () => {
    const scratch = scratchDir();
    const lines: string[] = [];
    const { m } = make({ support: { scope: "session" }, log: (l) => lines.push(l), starter: { start: async () => new FakeHandle() } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    await m.endAll("this environment is no longer main");
    expect(lines).toContain(`mount: ended Studio at ${join(scratch, "home", "Studio")}: this environment is no longer main`);
  });

  test("a command that arrives while the place is ending waits for the end and makes it again", async () => {
    const scratch = scratchDir();
    const hs: FakeHandle[] = [];
    const { m, live } = make({ support: { scope: "session" }, starter: { start: async () => { const h = new FakeHandle(); h.hold = hs.length === 0; hs.push(h); return h; } } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    const ending = m.endAll("the helper's link was reset");
    await Bun.sleep(1);
    expect(m.state("s1").get("Studio")?.kind).toBe("ending");
    let done = false;
    const command = m.before("s1", scratch).then(() => { done = true; });
    await Bun.sleep(30);
    expect(done).toBe(false); // it waits: the old mount is still going away
    hs[0]!.release();
    await ending;
    await command;
    expect(hs.length).toBe(2);
    expect(m.state("s1").get("Studio")?.kind).toBe("live");
    expect(live.points()).toEqual([join(scratch, "home", "Studio")]);
  });

  test("two ends of one place are one: the second waits for the first, nothing is dropped from under it", async () => {
    const scratch = scratchDir();
    const h = new FakeHandle();
    h.hold = true;
    const { m, live } = make({ support: { scope: "session" }, starter: { start: async () => h } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    const first = m.endAll("one");
    await Bun.sleep(1);
    let second = false;
    const again = m.endAll("two").then(() => { second = true; });
    await Bun.sleep(20);
    expect(second).toBe(false);
    expect(live.points().length).toBe(1);
    h.release();
    await Promise.all([first, again]);
    expect(live.points()).toEqual([]);
    expect(h.ended).toEqual(["one"]);
  });

  test("a place that is ending for an environment that is off is never waited for", async () => {
    const scratch = scratchDir();
    const h = new FakeHandle();
    h.hold = true;
    const { m, others } = make({ support: { scope: "session" }, starter: { start: async () => h } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    others[0]!.online = false;
    const ending = m.computersChanged();
    await Bun.sleep(1);
    const t0 = Date.now();
    expect(await m.prepare("s1")).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(200);
    h.release();
    await ending;
  });

  test("a place that went away with its folder moved and the environment online is made again at the next command", async () => {
    if (!POSIX) return;
    const scratch = scratchDir();
    const hs: FakeHandle[] = [];
    let alive = true;
    const { m } = make({ support: { scope: "session" }, verify: () => true, starter: { start: async () => { const h = new FakeHandle(); (h as MountHandle).alive = () => alive; hs.push(h); return h; } } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    alive = false;
    expect(await m.prepare("s1")).toEqual([]); // ended: its helper stopped
    alive = true;
    expect((await m.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
    expect(hs.length).toBe(2);
  });

  test("a mount that ends after a file tool's wait or re-make is told as ending just after, never during a command", async () => {
    const scratch = scratchDir();
    const hs: FakeHandle[] = [];
    const { m } = make({ support: { scope: "session" }, starter: { start: async () => { const h = new FakeHandle(); hs.push(h); return h; } } });
    await m.before("s1", scratch, { forFileTool: true });
    hs[0]!.die("the helper's link closed");
    await Bun.sleep(1);
    await m.before("s1", scratch, { forFileTool: true });
    const notes = m.notes("s1");
    expect(notes).toContain(endedAfterLine("Studio"));
    expect(notes).not.toContain(endedDuringLine("Studio"));
  });

  test("an end whose helper fails is one line carrying the reason and the error", async () => {
    const scratch = scratchDir();
    const lines: string[] = [];
    const h = new FakeHandle();
    (h as MountHandle).end = () => Promise.reject(new Error("unmount refused"));
    const { m } = make({ support: { scope: "session" }, log: (l) => lines.push(l), starter: { start: async () => h } });
    m.attach("s1", scratch);
    await m.prepare("s1");
    await m.endAll("the engine stops");
    expect(lines.filter((l) => l.includes("the engine stops"))).toEqual([`mount: ended Studio at ${join(scratch, "home", "Studio")}: the engine stops; the helper's end failed: unmount refused`]);
  });
});

describe("the place belongs to the by-folder sessions that use it", () => {
  test("a bot's by-folder session keeps the place; an attached session of the bot (it never calls before, and its close finds nothing) neither starts it nor keeps it", async () => {
    const scratch = scratchDir();
    const { m, live } = make();
    // Only a by-folder session asks for a live folder (the driver's gate): the attached one is never attached to the place.
    await m.before("by-folder", scratch);
    expect(m.sessionCount()).toBe(1);
    expect(live.points()).toEqual([join(scratch, "home", "Studio")]);
    await m.close("attached"); // an attached session ending: nothing of its own to let go
    expect(m.sessionCount()).toBe(1);
    expect(live.points()).toEqual([join(scratch, "home", "Studio")]);
    await m.close("by-folder");
    expect(m.sessionCount()).toBe(0);
  });

  test("an attached session alone leaves no place and no count", async () => {
    const scratch = scratchDir();
    const { m, live } = make();
    await m.close("attached");
    expect(m.sessionCount()).toBe(0);
    expect(live.points()).toEqual([]);
    expect(existsSync(join(scratch, "home"))).toBe(false);
  });
});
