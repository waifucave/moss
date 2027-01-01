// A bot's own socket disk on a Mac (fence/socket-disk), over a FAKE disk layer: no `hdiutil` is ever called here (the real calls run only on a GitHub-hosted runner, socket-disk.darwin.test.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiskError, SocketDisks, socketDiskWanted, type DiskOps, type Measure } from "../../src/fence/socket-disk/disks";
import { MOUNT_POINT_MAX, SOCKET_PATH_MAX, diskPaths, shortAlias } from "../../src/fence/socket-disk/paths";
import { parseInfo } from "../../src/fence/socket-disk/hdiutil";
import { socketDiskCommandSandbox } from "../../src/fence/socket-disk/hook";
import { darwinDescribe } from "../helpers/darwin-only";
import { writeRuntimeBotProfile } from "../helpers/runtime-profile";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings, sandboxSettingsOf } from "../../src/fence/sandbox-settings";
import type { Caller } from "@waifucave/moss-protocol";
import { sandboxedBatch } from "./seatbelt-batch";

const made: string[] = [];
afterEach(() => { while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true }); });
const tmpHome = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "sd-"))); made.push(d); return d; };

/** A disk layer that mounts nothing: it keeps a table, and `isVolumeRoot` answers from it. */
class FakeOps implements DiskOps {
  gui = true;
  mounts = new Map<string, string>();
  calls: string[] = [];
  attachFailures: DiskError[] = [];
  attachHangs = false;
  attachDelayMs = 0;
  detachFails = false;
  detachHangs = false;
  /** A file a detach leaves in the folder (the folder then cannot be removed). */
  leaveFile = false;
  attachedHangs = false;
  async guiSession() { return this.gui; }
  async create(image: string) { this.calls.push("create"); writeFileSync(image, "img"); }
  async attach(image: string, mountPoint: string) {
    this.calls.push("attach");
    if (this.attachHangs) return new Promise<void>(() => undefined);
    if (this.attachDelayMs > 0) await new Promise((r) => setTimeout(r, this.attachDelayMs));
    const f = this.attachFailures.shift();
    if (f !== undefined) throw f;
    this.mounts.set(mountPoint, image);
  }
  async detach(mountPoint: string) { this.calls.push("detach"); if (this.detachHangs) return new Promise<void>(() => undefined); if (this.detachFails) throw new DiskError("hdiutil: Resource busy", false); this.mounts.delete(mountPoint); if (this.leaveFile) writeFileSync(join(mountPoint, "left"), "x"); }
  async attached() { if (this.attachedHangs) return new Promise<{ image: string; mountPoint: string }[]>(() => undefined); return [...this.mounts].map(([mountPoint, image]) => ({ image, mountPoint })); }
}
const make = (home: string, ops: FakeOps, extra: Partial<ConstructorParameters<typeof SocketDisks>[0]> = {}) => new SocketDisks({ home, ops, isVolumeRoot: (p) => ops.mounts.has(p), sleep: async () => undefined, mountPointMax: 400, uid: process.getuid?.(), ...extra });

describe("where a bot's disk lives, and how long a socket's path can be", () => {
  test("a plain bot id is the folder's name; the limit is what the socket's own name leaves", () => {
    expect(MOUNT_POINT_MAX).toBe(SOCKET_PATH_MAX - 1 - 24);
    const p = diskPaths("/h/.moss", "luna");
    expect(p).toMatchObject({ ok: true, alias: "luna", mountPoint: "/h/.moss/sockets/luna", image: "/h/.moss/socket-disks/luna.sparseimage", usedShortAlias: false });
  });
  test("a short alias starts with a character no plain id can start with, so no plain id is ever another bot's alias", () => {
    const plain = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
    for (const id of ["pack/luna", "b".repeat(60), "a name with spaces", "luna", "x/y/z"]) expect(plain.test(shortAlias(id)), shortAlias(id)).toBe(false);
    // The alias anyone can compute for `pack/luna` is not a name a bot can be given as a plain id: the folder it would take is a different one.
    const alias = shortAlias("pack/luna");
    expect(diskPaths("/h/.moss", alias)).toMatchObject({ ok: true, usedShortAlias: true });
    expect((diskPaths("/h/.moss", alias) as { alias: string }).alias).not.toBe(alias);
  });
  test("a bot id that is long or not a plain name takes its short alias, and says so", () => {
    const home = "/Users/someone/.moss-home";
    const long = "b".repeat(60);
    const p = diskPaths(home, long);
    expect(p).toMatchObject({ ok: true, alias: shortAlias(long), usedShortAlias: true });
    if (p.ok) expect(Buffer.byteLength(p.mountPoint)).toBeLessThanOrEqual(MOUNT_POINT_MAX);
    expect(diskPaths("/h", "a name with spaces / and a slash")).toMatchObject({ ok: true, usedShortAlias: true });
  });
  test("a home so long that even the short alias does not fit is refused, and the reason names the limit", () => {
    const p = diskPaths(`/${"x".repeat(90)}`, "luna");
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toContain(`at most ${SOCKET_PATH_MAX}`);
  });
});

describe("making and attaching the disk", () => {
  test("the first command makes the image, attaches it, records it and reports what it cost; the second makes nothing", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const seen: Measure[] = [];
    const d = make(home, ops, { measure: (m) => seen.push(m) });
    const a = await d.ensure("luna");
    expect(a).toEqual({ ok: true, root: join(home, "sockets", "luna") });
    expect(ops.calls).toEqual(["create", "attach"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ bot: "luna", created: true, attempts: 1 });
    expect(existsSync(join(home, "socket-disks", "records.json"))).toBe(true);
    await d.ensure("luna");
    expect(ops.calls).toEqual(["create", "attach"]);
  });
  test("two commands at once share one attach; two bots get two roots", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    const [x, y, z] = await Promise.all([d.ensure("luna"), d.ensure("luna"), d.ensure("nova")]);
    expect(x).toEqual(y);
    expect(z).toEqual({ ok: true, root: join(home, "sockets", "nova") });
    expect(ops.calls.filter((c) => c === "attach")).toHaveLength(2);
  });
  test("\"Resource temporarily unavailable\" is tried again, within the budget, and the tries are counted", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const seen: Measure[] = [];
    ops.attachFailures = [new DiskError("hdiutil: Resource temporarily unavailable", true), new DiskError("hdiutil: Resource temporarily unavailable", true)];
    const r = await make(home, ops, { measure: (m) => seen.push(m) }).ensure("luna");
    expect(r.ok).toBe(true);
    expect(seen[0]!.attempts).toBe(3);
  });
  test("tries that never clear fall back with the reason and the count, not a hang", async () => {
    const home = tmpHome(); const ops = new FakeOps();
    ops.attachFailures = Array.from({ length: 50 }, () => new DiskError("Resource temporarily unavailable", true));
    let t = 0;
    const r = await make(home, ops, { now: () => t, sleep: async (ms) => { t += ms; }, budgetMs: 5_000 }).ensure("luna");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/Resource temporarily unavailable.*\d+ tries/);
    expect(ops.mounts.size).toBe(0);
  });
  test("an attach that does not answer is given up on at the budget, with the budget in the reason", async () => {
    const home = tmpHome(); const ops = new FakeOps(); ops.attachHangs = true;
    const started = Date.now();
    const r = await make(home, ops, { budgetMs: 120 }).ensure("luna");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("took longer than");
  });
  test("a failed create (exit 1, no words) is tried once more and the first reason is logged; no space is not", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const logs: string[] = []; let n = 0;
    const real = ops.create.bind(ops);
    ops.create = async (image: string) => { n++; if (n === 1) throw new DiskError("making the disk image failed (hdiutil 1: )", false); return real(image); };
    const r = await make(home, ops, { log: (l) => logs.push(l) }).ensure("luna");
    expect(r.ok).toBe(true);
    expect(n).toBe(2);
    expect(logs.some((l) => /hdiutil 1: \).*trying once more/.test(l))).toBe(true);
    const home2 = tmpHome(); const ops2 = new FakeOps(); let m = 0;
    ops2.create = async () => { m++; throw new DiskError("hdiutil: No space left on device", false); };
    expect((await make(home2, ops2).ensure("luna")).ok).toBe(false);
    expect(m).toBe(1);
    const home3 = tmpHome(); const ops3 = new FakeOps(); let k = 0;
    ops3.create = async () => { k++; throw new DiskError("making the disk image failed (hdiutil 1: )", false); };
    const r3 = await make(home3, ops3).ensure("luna");
    expect(r3.ok).toBe(false);
    expect(k).toBe(2);
    if (!r3.ok) expect(r3.reason).toContain("2 tries");
  });
  test("an error that is not the busy kind is not tried again", async () => {
    const home = tmpHome(); const ops = new FakeOps(); ops.attachFailures = [new DiskError("a disk images policy blocks it", false)];
    const r = await make(home, ops).ensure("luna");
    expect(r.ok).toBe(false);
    expect(ops.calls.filter((c) => c === "attach")).toHaveLength(1);
    if (!r.ok) expect(r.reason).toContain("policy blocks it");
  });
  test("a session without the person's GUI gets no disk, and says why", async () => {
    const home = tmpHome(); const ops = new FakeOps(); ops.gui = false;
    const r = await make(home, ops).ensure("luna");
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain("person's own session");
    expect(ops.calls).toEqual([]);
  });
  test("the engine's folders are made 0700, and a mount point that is a link, not empty, or already a disk is refused", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    await d.ensure("luna");
    expect(statMode(join(home, "sockets")) & 0o077).toBe(0);
    expect(statMode(join(home, "socket-disks")) & 0o077).toBe(0);
    mkdirSync(join(home, "sockets", "full")); writeFileSync(join(home, "sockets", "full", "x"), "");
    expect((await d.ensure("full")).ok).toBe(false);
    symlinkSync(tmpHome(), join(home, "sockets", "linked"));
    const l = await d.ensure("linked");
    expect(l.ok).toBe(false);
    expect(ops.mounts.has(join(home, "sockets", "linked"))).toBe(false);
    mkdirSync(join(home, "sockets", "taken"));
    ops.mounts.set(join(home, "sockets", "taken"), "someone's image");
    expect((await d.ensure("taken")).ok).toBe(false);
  });
  test("past the most disks the next bot falls back, with the number in the reason", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops, { maxDisks: 2 });
    await d.ensure("a1"); await d.ensure("a2");
    const r = await d.ensure("a3");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("2 socket disks");
  });
});

const statMode = (p: string): number => { const { statSync } = require("node:fs") as typeof import("node:fs"); return statSync(p).mode; };

describe("a disk that goes away under a running command", () => {
  test("the bot's commands are stopped, it is told once in one sentence, and the next command makes the disk again", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const told: string[] = [];
    let tick: (() => void) | undefined;
    const d = make(home, ops, { every: (fn) => { tick = fn; return () => { tick = undefined; }; }, tell: (_b, s) => told.push(s) });
    await d.ensure("luna");
    let stopped = 0;
    d.use("luna", () => { stopped++; });
    tick?.();
    expect(stopped).toBe(0);
    ops.mounts.clear(); // detached from outside
    tick?.();
    expect(stopped).toBe(1);
    expect(told).toHaveLength(1);
    expect(told[0]!.split(/[.!?]\s/).length).toBeLessThanOrEqual(2);
    tick?.();
    expect(told).toHaveLength(1);
    expect((await d.ensure("luna")).ok).toBe(true);
  });
  test("a command that ended is no longer watched", async () => {
    const home = tmpHome(); const ops = new FakeOps(); let stopped = 0;
    const d = make(home, ops, { every: () => () => undefined });
    await d.ensure("luna");
    const end = d.use("luna", () => { stopped++; });
    end();
    ops.mounts.clear();
    d.check();
    expect(stopped).toBe(0);
  });
});

describe("taking the disk away", () => {
  test("deleting a bot detaches its disk and deletes its image, mount point and record", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    await d.ensure("luna"); await d.ensure("nova");
    await d.remove("luna");
    expect(ops.mounts.has(join(home, "sockets", "luna"))).toBe(false);
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(false);
    expect(existsSync(join(home, "sockets", "luna"))).toBe(false);
    expect(readdirSync(join(home, "socket-disks")).sort()).toEqual(["nova.sparseimage", "records.json"]);
    expect(ops.mounts.has(join(home, "sockets", "nova"))).toBe(true);
  });
  test("uninstalling or resetting leaves no attached disk and no image, mount point or record behind (and a stray file of ours goes too)", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    await d.ensure("luna"); await d.ensure("nova");
    writeFileSync(join(home, "socket-disks", "stray.sparseimage"), "x");
    await d.removeAll();
    expect(ops.mounts.size).toBe(0);
    expect(existsSync(join(home, "socket-disks"))).toBe(false);
    expect(existsSync(join(home, "sockets"))).toBe(false);
  });
  test("a disk an earlier run left attached is detached at start, only when image (device and inode) and mount point are the recorded ones", async () => {
    const home = tmpHome(); const ops = new FakeOps();
    const first = make(home, ops);
    await first.ensure("luna"); await first.ensure("nova");
    // a crash: a new engine, the disks still attached
    const next = make(home, ops);
    // another program's disk, and a disk of the same name at the recorded mount point but a swapped image file
    ops.mounts.set(join(tmpHome(), "elsewhere"), join(tmpHome(), "theirs.dmg"));
    writeFileSync(join(home, "socket-disks", "nova.new"), "another file now"); renameSync(join(home, "socket-disks", "nova.new"), join(home, "socket-disks", "nova.sparseimage")); // a different file under the recorded name
    const reaped = await next.reapOrphans();
    expect(reaped).toEqual(["luna"]);
    expect(ops.mounts.has(join(home, "sockets", "luna"))).toBe(false);
    expect(ops.mounts.has(join(home, "sockets", "nova"))).toBe(true);
    expect([...ops.mounts.keys()].some((k) => k.endsWith("elsewhere"))).toBe(true);
  });
});

describe("the engine's stop and its next start", () => {
  test("the engine's stop detaches each socket disk it attached, forced, and leaves the images", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const logs: string[] = [];
    const d = make(home, ops, { log: (l) => logs.push(l) });
    for (const b of ["a1", "a2", "a3"]) await d.ensure(b);
    await d.shutdown();
    expect(ops.mounts.size).toBe(0);
    expect(d.attachedBots).toEqual([]);
    expect(ops.calls.filter((c) => c === "detach")).toHaveLength(3);
    expect(readdirSync(join(home, "socket-disks")).filter((f) => f.endsWith(".sparseimage")).sort()).toEqual(["a1.sparseimage", "a2.sparseimage", "a3.sparseimage"]);
  });
  test("a disk that is still attached but no longer held (a removal whose detach did not finish) is detached by the stop, by the engine's own record", async () => {
    const home = tmpHome(); const ops = new FakeOps();
    const d = make(home, ops);
    await d.ensure("luna");
    ops.detachFails = true;
    expect(await d.remove("luna")).toBe(false); // the disk stays, and the bot is no longer held
    expect(d.attachedBots).toEqual([]);
    ops.detachFails = false;
    await d.shutdown();
    expect(ops.mounts.size).toBe(0);
  });
  test("an attach still going when the engine stops is finished and detached by the stop, and nothing new is attached after it", async () => {
    const home = tmpHome(); const ops = new FakeOps(); ops.attachDelayMs = 80;
    const d = make(home, ops);
    const first = d.ensure("luna");
    await new Promise((r) => setTimeout(r, 20));
    await d.shutdown();
    expect((await first).ok).toBe(false);
    expect(ops.mounts.size).toBe(0);
    const later = await d.ensure("nova");
    expect(later.ok).toBe(false);
    expect(ops.mounts.size).toBe(0);
  });
  test("a detach that does not answer does not hold the stop: it ends at the bound with one line, and the next start lets go of the disk", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const logs: string[] = [];
    const d = make(home, ops, { log: (l) => logs.push(l) });
    await d.ensure("luna");
    ops.detachHangs = true;
    const t0 = Date.now();
    await d.shutdown(60);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(logs.filter((l) => l.includes("did not wait longer"))).toHaveLength(1);
    expect(logs.join("\n")).toContain("luna");
    ops.detachHangs = false;
    expect(await make(home, ops).reapOrphans()).toEqual(["luna"]);
    expect(ops.mounts.size).toBe(0);
  });
  test("a start finds its own leftover on a bot's mount point (no record of it) and lets go of it, and the bot gets its disk", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const logs: string[] = [];
    const mp = join(home, "sockets", "luna");
    mkdirSync(join(home, "sockets"), { recursive: true }); mkdirSync(join(home, "socket-disks"), { recursive: true }); mkdirSync(mp);
    ops.mounts.set(mp, join(home, "socket-disks", "luna.sparseimage"));
    const r = await make(home, ops, { log: (l) => logs.push(l) }).ensure("luna");
    expect(r).toEqual({ ok: true, root: mp });
    expect(logs.some((l) => l.includes("an earlier run's disk at its mount point was detached"))).toBe(true);
    expect(ops.calls).toContain("detach");
    expect(ops.mounts.get(mp)).toBeDefined();
  });
  test("a leftover that will not detach falls back with the reason and one log line", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const logs: string[] = [];
    const mp = join(home, "sockets", "luna");
    mkdirSync(join(home, "sockets"), { recursive: true }); mkdirSync(join(home, "socket-disks"), { recursive: true }); mkdirSync(mp);
    ops.mounts.set(mp, join(home, "socket-disks", "luna.sparseimage"));
    ops.detachFails = true;
    const r = await make(home, ops, { log: (l) => logs.push(l) }).ensure("luna");
    expect(r.ok).toBe(false);
    expect(logs.filter((l) => l.includes("would not detach")).length).toBeGreaterThan(0);
  });
});

describe("what the command's sandbox gets", () => {
  const base = () => ({ enabled: true, filesystem: { allowWrite: ["/work"] } }) as never;
  const settled = async (d: SocketDisks, bot: string) => { for (let i = 0; i < 50 && (d.pending(bot) || (d.rootOf(bot) === undefined && d.refusal(bot) === undefined)); i++) await new Promise((r) => setTimeout(r, 2)); };
  type Got = { unixSocketRoots?: string[]; unixSocketRootsAllowMovesIn?: unknown; filesystem: { allowWrite: string[]; denyWrite?: string[]; allowWriteWithin?: string[] } };
  test("its own root as the one place for sockets and as a write root, and never the moves-in switch; no command waited for the disk", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    const hook = socketDiskCommandSandbox({ disks: d, home })({ id: "s", scratch: "/s", bot: "luna" }, base)!;
    await settled(d, "luna"); // the bot's session opening started the disk; the commands below only read it
    expect(ops.calls).toEqual(["create", "attach"]);
    const s = (await (hook.sandboxFor as unknown as () => Promise<Record<string, unknown>>)()) as Got;
    expect(s.unixSocketRoots).toEqual([join(home, "sockets", "luna")]);
    expect(s.filesystem.allowWrite).toEqual(["/work", join(home, "sockets", "luna")]);
    expect("unixSocketRootsAllowMovesIn" in s).toBe(false);
    // The settings do not deny the sockets folder (it did not exist when they were drawn): nothing is named in allowWriteWithin.
    expect(s.filesystem.allowWriteWithin).toBeUndefined();
  });
  test("a command that runs before the disk is attached gets the settings as they are, at once, and says nothing; the next one has the root", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops); const told: string[] = [];
    ops.attachHangs = true;
    const hook = socketDiskCommandSandbox({ disks: d, home, tell: (_b, x) => told.push(x) })({ id: "s", scratch: "/s", bot: "luna" }, base)!;
    const f = hook.sandboxFor as unknown as () => Promise<Record<string, unknown>>;
    const t0 = Date.now();
    expect(await f()).toEqual({ enabled: true, filesystem: { allowWrite: ["/work"] } });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(d.pending("luna")).toBe(true);
    expect(told).toEqual([]);
    ops.attachHangs = false;
    d.begin("nova"); await settled(d, "nova");
    expect(d.rootOf("nova")).toBe(join(home, "sockets", "nova"));
  });
  test("the sockets folder is named in allowWriteWithin exactly when the session's settings deny it", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    const denied = () => ({ enabled: true, filesystem: { allowWrite: ["/work"], denyWrite: [join(home, "sockets")] } }) as never;
    const hook = socketDiskCommandSandbox({ disks: d, home })({ id: "s", scratch: "/s", bot: "luna" }, denied)!;
    await settled(d, "luna");
    const s = (await (hook.sandboxFor as unknown as () => Promise<Record<string, unknown>>)()) as Got;
    expect(s.filesystem.allowWriteWithin).toEqual([join(home, "sockets")]);
    expect(s.filesystem.denyWrite).toEqual([join(home, "sockets")]);
  });
  test("without a disk the settings stay as they were, and the bot is told once why", async () => {
    const home = tmpHome(); const ops = new FakeOps(); ops.gui = false; const told: string[] = [];
    const d = make(home, ops);
    const hook = socketDiskCommandSandbox({ disks: d, home, tell: (_b, s) => told.push(s) })({ id: "s", scratch: "/s", bot: "luna" }, base)!;
    const f = hook.sandboxFor as unknown as () => Promise<Record<string, unknown>>;
    await settled(d, "luna");
    expect(await f()).toEqual({ enabled: true, filesystem: { allowWrite: ["/work"] } });
    await f();
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("inside the sandbox");
    expect(ops.calls).toEqual([]); // no second try for every command
  });
  test("the answer is the session's settings whole: every field it had stays, only the write roots, the sockets-within list and the socket roots change", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    const rich = () => ({ enabled: true, autoAllowBashIfSandboxed: false, denyLaunchServices: true, network: { allowedDomains: ["a.example"], deniedDomains: ["b.example"] }, launcher: { kind: "x", stages: [1, 2] }, excludedCommands: ["docker"],
      filesystem: { allowWrite: ["/work"], denyWrite: ["/no"], denyRead: ["/secret"], allowRead: ["/r"], allowReadWithin: ["/rw"], allowGitConfig: false, enforceWriteRootsInFileTools: true } }) as never;
    const hook = socketDiskCommandSandbox({ disks: d, home })({ id: "s", scratch: "/s", bot: "luna" }, rich)!;
    await settled(d, "luna");
    const answer = (await (hook.sandboxFor as unknown as () => Promise<Record<string, unknown>>)()) as Record<string, unknown> & { filesystem: Record<string, unknown> };
    const root = join(home, "sockets", "luna");
    const expected = JSON.parse(JSON.stringify(rich())) as Record<string, unknown> & { filesystem: Record<string, unknown> };
    (expected.filesystem as { allowWrite: string[] }).allowWrite.push(root);
    expected.unixSocketRoots = [root];
    delete expected.excludedCommands; // a command that is excluded runs outside the sandbox and never asks the hook; the runtime refuses an answer that names any
    expect(answer).toEqual(expected);
  });
  test("an answer's own end lets go of that command's watch (once), and the session's end of the rest", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    const stopped: string[] = [];
    const hook = socketDiskCommandSandbox({ disks: d, home })({ id: "s", scratch: "/s", bot: "luna", stop: () => stopped.push("stop") }, base)!;
    await settled(d, "luna");
    const f = hook.sandboxFor as unknown as () => Promise<object>;
    const a = await f(); await f();
    const ended = (hook as unknown as { ended(x: object): void }).ended;
    ended(a); ended(a); // the second does nothing
    ops.mounts.clear(); d.check(); // the disk goes away: only the command still running is stopped
    expect(stopped).toEqual(["stop"]);
  });
  test("a session with no bot (a coding session) gets none", () => {
    const home = tmpHome();
    const hook = socketDiskCommandSandbox({ disks: make(home, new FakeOps()), home })({ id: "s", scratch: "/s" }, base);
    expect(hook).toBeUndefined();
  });
});

describe("hdiutil's own table", () => {
  test("the image file and mount point of each attached image are read from info's plist", () => {
    const plist = `<plist><dict><key>images</key><array><dict><key>image-path</key><string>/h/a &amp; b.sparseimage</string><key>system-entities</key><array><dict><key>mount-point</key><string>/h/sockets/luna</string></dict></array></dict><dict><key>image-path</key><string>/x/other.dmg</string><key>system-entities</key><array><dict><key>dev-entry</key><string>/dev/disk9</string></dict></array></dict></array></dict></plist>`;
    expect(parseInfo(plist)).toEqual([{ image: "/h/a & b.sparseimage", mountPoint: "/h/sockets/luna" }]);
  });
});

// The bot's profile is drawn when its turn starts; the engine's two folders are made by the first disk, after that. A command of a session drawn BEFORE they existed must not be able to write in them (the image
// folder holds the records and the images the engine deletes by path), at any level. Only sandbox-exec on temp folders: no disk call.
darwinDescribe("the engine's folders made after a session's profile was drawn", () => {
  test("a command cannot write the image folder or make anything in the sockets folder, at fully automatic or below", () => {
    const base = realpathSync(mkdtempSync("/tmp/sd-later-")); made.push(base);
    const H = join(base, "h"), M = join(H, ".moss"), scratch = join(M, "scratch", "luna");
    for (const d of [H, M, scratch]) mkdirSync(d, { recursive: true });
    for (const level of ["automatic", "ask-risky"] as const) {
      const profile = readFileSync(writeRuntimeBotProfile({ mossHome: M, scratch, home: H, out: join(base, `p-${level}.sb`), bot: "luna", level, temp: base }), "utf8");
      mkdirSync(join(M, "sockets"), { recursive: true }); mkdirSync(join(M, "socket-disks"), { recursive: true });
      const done = sandboxedBatch(profile, [
        { id: "image-folder", script: 'touch "$1/records.json"', args: [join(M, "socket-disks")] },
        { id: "sockets-folder", script: 'mkdir "$1/x"', args: [join(M, "sockets")] },
        { id: "control", script: 'touch "$1/ok"', args: [scratch] },
      ]);
      expect([level, done["image-folder"]!.status !== 0, done["sockets-folder"]!.status !== 0, done.control!.status]).toEqual([level, true, true, 0]);
      rmSync(join(M, "sockets"), { recursive: true, force: true }); rmSync(join(M, "socket-disks"), { recursive: true, force: true });
    }
  });
});

// What every kind of caller may write, drawn the way the engine draws it for a macOS command: neither the image folder nor the sockets folder (nor anything in them) is a write root of anyone's, and no
// write root that holds them lets them through (they are denied by name once they exist, and a folder made later is shut by the engine's own folder rule, shown for a bot's profile just above).
darwinDescribe("the folders the socket disk uses are no caller's write root", () => {
  const callers: [string, Caller][] = [
    ["a coding session", { kind: "session", sessionId: "s_code" as never, sessionKind: "code" as never }],
    ["a bot's session", { kind: "session", sessionId: "s_bot" as never, sessionKind: "bot" as never, bot: "luna" as never }],
    ["a plugin", { kind: "plugin", pluginId: "pack/tool" as never }],
    ["the user's own client", { kind: "user", client: "app" as never }],
    ["another environment's call", { kind: "peer", device: "dev_other" as never }],
  ];
  for (const existing of [true, false]) {
    test(`${existing ? "with" : "without"} the two folders on disk, no write root of ${callers.map(([n]) => n).join(", ")} is inside them or holds them undenied`, () => {
      const home = tmpHome(); const M = join(home, ".moss");
      mkdirSync(join(M, "scratch", "luna"), { recursive: true }); mkdirSync(join(home, "Documents"), { recursive: true });
      if (existing) { mkdirSync(join(M, "sockets"), { recursive: true }); mkdirSync(join(M, "socket-disks"), { recursive: true }); }
      const fence = new MossFence({ os: "macos", home, mossHome: M });
      const guarded = [join(M, "sockets"), join(M, "socket-disks")];
      for (const [name, caller] of callers) {
        const policy = fence.forCaller(caller).policy();
        const drawn = [sandboxSettingsOf(policy, M)];
        if (caller.kind === "session" && caller.bot !== undefined) drawn.push(botSandboxSettings(policy, { mossHome: fence.mossHome, userHome: fence.home, level: "automatic", os: "macos", ownFolders: [join(M, "scratch", "luna")] }));
        for (const s of drawn) {
          const roots = s.filesystem?.allowWrite ?? [], denied = s.filesystem?.denyWrite ?? [];
          for (const g of guarded) {
            const inside = roots.filter((r) => r === g || r.startsWith(`${g}/`));
            expect(inside, `${name}: write roots inside ${g}`).toEqual([]);
            const holders = roots.filter((r) => g.startsWith(`${r}/`));
            for (const h of holders) expect(denied.includes(g) || existing === false, `${name}: ${h} holds ${g}, which must be denied by name`).toBe(true);
          }
        }
      }
    });
  }
});

describe("one disk is one bot's: the image is the recorded file, a late call leaves nothing behind, and a disk that will not detach keeps its files", () => {
  test("an alias that another bot's record or disk holds is refused, and the other bot's disk is not touched", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    const alias = shortAlias("pack/luna");
    expect(await d.ensure("pack/luna")).toMatchObject({ ok: true });
    const before = [...ops.calls];
    // The alias is held by another bot's record (a name that hashed to the same alias): the bot that asks is refused with no call made.
    const e = make(home, ops, { mountPointMax: 400 });
    const records = JSON.parse(readFileSync(join(home, "socket-disks", "records.json"), "utf8")) as { disks: Record<string, { bot: string }> };
    expect(records.disks[alias]!.bot).toBe("pack/luna");
    records.disks[alias]!.bot = "someone-else"; writeFileSync(join(home, "socket-disks", "records.json"), JSON.stringify(records));
    const r = await e.ensure("pack/luna");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("another bot's");
    expect(ops.calls).toEqual(before);
  });
  test("an existing image is attached only when it is the recorded file; a replaced one, a link and one with no record are refused and left where they are", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    await d.ensure("luna");
    await d.shutdown();
    const image = join(home, "socket-disks", "luna.sparseimage");
    const attaches = () => ops.calls.filter((c) => c === "attach").length;
    expect(attaches()).toBe(1);
    // the same file again: attached
    expect((await make(home, ops).ensure("luna")).ok).toBe(true);
    expect(attaches()).toBe(2);
    await d.shutdown(); ops.mounts.clear();
    // swapped for another file under the same name (a new inode)
    writeFileSync(`${image}.x`, "bot-made content"); renameSync(`${image}.x`, image);
    const swapped = await make(home, ops).ensure("luna");
    expect(swapped.ok).toBe(false);
    if (!swapped.ok) expect(swapped.reason).toContain("not the file the engine made");
    expect(readFileSync(image, "utf8")).toBe("bot-made content"); // never repaired by deleting
    // a link in its place
    rmSync(image); symlinkSync(join(home, "elsewhere.img"), image); writeFileSync(join(home, "elsewhere.img"), "x");
    const linked = await make(home, ops).ensure("luna");
    expect(linked.ok).toBe(false);
    if (!linked.ok) expect(linked.reason).toContain("not a plain file");
    // an image no record names
    writeFileSync(join(home, "socket-disks", "nova.sparseimage"), "found");
    const unknown = await make(home, ops).ensure("nova");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.reason).toContain("no record");
    expect(readFileSync(join(home, "socket-disks", "nova.sparseimage"), "utf8")).toBe("found");
    expect(attaches()).toBe(2); // none of the three refusals attached anything
  });
  test("the same image is attached after a restart of the computer, which numbers its volumes anew", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    await d.ensure("luna");
    await d.shutdown(); ops.mounts.clear();
    const file = join(home, "socket-disks", "records.json");
    const records = JSON.parse(readFileSync(file, "utf8")) as { disks: Record<string, { imageDev: string }> };
    records.disks.luna!.imageDev = String(Number(records.disks.luna!.imageDev) + 1); writeFileSync(file, JSON.stringify(records));
    expect(await make(home, ops).ensure("luna")).toMatchObject({ ok: true });
  });
  test("an attach that ends after the budget is detached, the bot is refused until it ends, and then it gets a disk", async () => {
    const home = tmpHome(); const ops = new FakeOps(); ops.attachDelayMs = 80;
    const d = make(home, ops, { budgetMs: 25 });
    const late = await d.ensure("luna");
    expect(late.ok).toBe(false);
    const meanwhile = await d.ensure("luna");
    expect(meanwhile.ok).toBe(false);
    if (!meanwhile.ok) expect(meanwhile.reason).toContain("still finishing");
    for (let i = 0; i < 100 && ops.mounts.size > 0 || ops.calls.at(-1) !== "detach"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(ops.calls.at(-1)).toBe("detach");
    expect(ops.mounts.size).toBe(0);
    ops.attachDelayMs = 0;
    await new Promise((r) => setTimeout(r, 20));
    expect((await make(home, ops).ensure("luna")).ok).toBe(true);
  });
  test("a disk table that does not answer is given up on at the budget (the first open, the reap, the reset), not waited for", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops, { budgetMs: 40 });
    await d.ensure("luna");
    ops.attachedHangs = true;
    const t0 = Date.now();
    expect(await d.reapOrphans()).toEqual([]);
    await d.removeAll();
    expect(Date.now() - t0).toBeLessThan(3_000);
    const fresh = tmpHome(); const o2 = new FakeOps(); o2.attachedHangs = true;
    const r = await make(fresh, o2, { budgetMs: 40 }).ensure("luna");
    expect(r.ok).toBe(false);
    expect(o2.mounts.size).toBe(0); // the attach that could not be checked was detached
  });
  test("a disk that will not detach keeps its image and its record, and says so", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const lines: string[] = []; const d = make(home, ops, { log: (l) => lines.push(l) });
    await d.ensure("luna");
    ops.detachFails = true;
    expect(await d.remove("luna")).toBe(false);
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "socket-disks", "records.json"), "utf8")).disks.luna).toBeDefined();
    expect(lines.join("\n")).toContain("image and record were kept");
    // the reset keeps it too, and the folder that holds it
    expect(await d.removeAll()).toBe(1);
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(true);
    expect(existsSync(join(home, "socket-disks", "records.json"))).toBe(true);
    ops.detachFails = false;
    expect(await d.remove("luna")).toBe(true);
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(false);
  });
  test("the first open waits for the reap at the start, so it never meets a disk the reap is about to detach", async () => {
    const home = tmpHome(); const ops = new FakeOps();
    await make(home, ops).ensure("luna"); // an earlier run's disk, left attached
    const next = make(home, ops);
    const order: string[] = [];
    const attached = ops.attached.bind(ops);
    ops.attached = async () => { await new Promise((r) => setTimeout(r, 30)); return attached(); };
    const origDetach = ops.detach.bind(ops); ops.detach = async (m: string) => { order.push("detach"); return origDetach(m); };
    const origAttach = ops.attach.bind(ops); ops.attach = async (i, m) => { order.push("attach"); return origAttach(i, m); };
    const reaping = next.reapOrphans();
    const opened = await next.ensure("luna");
    expect(await reaping).toEqual(["luna"]);
    expect(opened.ok).toBe(true);
    expect(order).toEqual(["detach", "attach"]);
  });
});

describe("the mount point goes with the disk: a process that kept the path cannot use it", () => {
  test("every way a disk is detached (a bot's removal, the engine's stop, the reap at start, the reset) leaves no folder at the mount point", async () => {
    const home = tmpHome(); const ops = new FakeOps();
    const mp = (b: string) => join(home, "sockets", b);
    const d = make(home, ops);
    for (const b of ["a1", "a2", "a3", "a4"]) await d.ensure(b);
    expect(existsSync(mp("a1"))).toBe(true);
    await d.remove("a1");
    expect(existsSync(mp("a1"))).toBe(false);
    await d.shutdown();
    expect(existsSync(mp("a2"))).toBe(false);
    // a crash: the disks of a new engine's predecessor are still attached
    const e = make(home, ops);
    for (const b of ["b1", "b2"]) await e.ensure(b);
    const next = make(home, ops);
    expect((await next.reapOrphans()).sort()).toEqual(["b1", "b2"]);
    expect(existsSync(mp("b1"))).toBe(false);
    expect(existsSync(mp("b2"))).toBe(false);
    await next.ensure("b1"); // the path is made again by the engine itself for the next attach
    expect(existsSync(mp("b1"))).toBe(true);
    await next.removeAll();
    expect(existsSync(join(home, "sockets"))).toBe(false);
  });
  test("a folder that cannot be removed after the detach is left and said so: nothing treats the disk as gone, and its image and record stay", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const lines: string[] = [];
    const d = make(home, ops, { log: (l) => lines.push(l) });
    await d.ensure("luna");
    ops.leaveFile = true; // the detach leaves something in the folder
    expect(await d.remove("luna")).toBe(false);
    expect(lines.join("\n")).toContain("could not be removed");
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "socket-disks", "records.json"), "utf8")).disks.luna).toBeDefined();
  });
});

describe("a mounted folder the person renamed", () => {
  test("remove finds the disk by its image and detaches it where it is; the image is never deleted while it is attached", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops); const lines: string[] = [];
    const e = make(home, ops, { log: (l) => lines.push(l) });
    await d.ensure("luna");
    const old = join(home, "sockets", "luna"), moved = join(home, "moved-by-the-person");
    const image = ops.mounts.get(old)!;
    ops.mounts.delete(old); ops.mounts.set(moved, image); // renamed while mounted: the old path is gone, the disk is attached at the new one
    rmSync(old, { recursive: true, force: true });
    expect(await e.remove("luna")).toBe(true);
    expect(ops.mounts.has(moved)).toBe(false); // detached where it was
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(false);
  });
  test("when it cannot be detached there, the image and the record stay, and it is said", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const lines: string[] = []; const d = make(home, ops, { log: (l) => lines.push(l) });
    await d.ensure("luna");
    const old = join(home, "sockets", "luna"), moved = join(home, "moved-by-the-person");
    const image = ops.mounts.get(old)!;
    ops.mounts.delete(old); ops.mounts.set(moved, image); rmSync(old, { recursive: true, force: true });
    ops.detachFails = true;
    expect(await d.remove("luna")).toBe(false);
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "socket-disks", "records.json"), "utf8")).disks.luna).toBeDefined();
    expect(lines.join("\n")).toContain("still attached at");
  });
  test("a disk table that does not answer keeps the image too", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops, { budgetMs: 40 });
    await d.ensure("luna");
    ops.attachedHangs = true;
    expect(await d.remove("luna")).toBe(false);
    expect(existsSync(join(home, "socket-disks", "luna.sparseimage"))).toBe(true);
  });
});

describe("the disk never costs a bot its command", () => {
  const base = () => ({ enabled: true, filesystem: { allowWrite: ["/work"] } }) as never;
  test("a disk that cannot be made (a failing create, an attach that never answers, a refused attach) leaves every command with the session's own settings, one log line each way", async () => {
    for (const how of ["create fails", "attach hangs", "attach refused"]) {
      const home = tmpHome(); const ops = new FakeOps(); const logs: string[] = []; const told: string[] = [];
      if (how === "create fails") ops.create = async () => { throw new DiskError("hdiutil: No space left on device", false); };
      if (how === "attach hangs") ops.attachHangs = true;
      if (how === "attach refused") ops.attachFailures = [new DiskError("a policy blocks it", false)];
      const d = make(home, ops, { budgetMs: 60 });
      const hook = socketDiskCommandSandbox({ disks: d, home, log: (l) => logs.push(l), tell: (_b, x) => told.push(x) })({ id: "s", scratch: "/s", bot: "luna" }, base)!;
      const f = hook.sandboxFor as unknown as () => Promise<Record<string, unknown>>;
      for (let i = 0; i < 80 && d.refusal("luna") === undefined; i++) await new Promise((r) => setTimeout(r, 5));
      const t0 = Date.now();
      expect(await f(), how).toEqual({ enabled: true, filesystem: { allowWrite: ["/work"] } });
      expect(await f(), how).toEqual({ enabled: true, filesystem: { allowWrite: ["/work"] } });
      expect(Date.now() - t0).toBeLessThan(500);
      expect(logs.filter((l) => l.includes("run without the disk")), how).toHaveLength(1);
      expect(told, how).toHaveLength(1);
    }
  });
  test("anything in the disk's own part that throws still gives the command its settings", async () => {
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops); const logs: string[] = [];
    await d.ensure("luna");
    (d as unknown as { use: () => never }).use = () => { throw new Error("boom"); };
    const hook = socketDiskCommandSandbox({ disks: d, home, log: (l) => logs.push(l) })({ id: "s", scratch: "/s", bot: "luna" }, base)!;
    expect(await (hook.sandboxFor as unknown as () => Promise<unknown>)()).toEqual({ enabled: true, filesystem: { allowWrite: ["/work"] } });
    expect(logs.join("\n")).toContain("without the disk");
  });
});

describe("when the engine keeps socket disks", () => {
  test("on a Mac by default, off with MOSS_SOCKET_DISK=0, on with =1, never off a Mac, and none from a unit-test process unless it says =1", () => {
    expect(socketDiskWanted({ os: "macos", env: undefined, unitTest: false })).toBe(true);
    expect(socketDiskWanted({ os: "macos", env: "1", unitTest: false })).toBe(true);
    expect(socketDiskWanted({ os: "macos", env: "0", unitTest: false })).toBe(false);
    expect(socketDiskWanted({ os: "macos", env: undefined, unitTest: true })).toBe(false);
    expect(socketDiskWanted({ os: "macos", env: "1", unitTest: true })).toBe(true);
    for (const os of ["linux", "windows"]) for (const env of [undefined, "1"]) expect(socketDiskWanted({ os, env, unitTest: false })).toBe(false);
  });
});

describe("a bot's conversation settings (its outside-the-sandbox card is on)", () => {
  test("the answer, with or without a disk, never carries allowUnsandboxedCommands or excludedCommands (the runtime refuses an answer that does), and keeps the rest", async () => {
    const conv = () => ({ enabled: true, allowUnsandboxedCommands: true, excludedCommands: ["docker"], filesystem: { allowWrite: ["/work"] } }) as never;
    const home = tmpHome(); const ops = new FakeOps(); const d = make(home, ops);
    const hook = socketDiskCommandSandbox({ disks: d, home })({ id: "s", scratch: "/s", bot: "luna" }, conv)!;
    const f = hook.sandboxFor as unknown as () => Promise<Record<string, unknown>>;
    ops.attachHangs = true;
    expect(await f()).toEqual({ enabled: true, filesystem: { allowWrite: ["/work"] } }); // no disk yet
    const h2 = tmpHome(); const ops2 = new FakeOps(); const d2 = make(h2, ops2);
    const hook2 = socketDiskCommandSandbox({ disks: d2, home: h2 })({ id: "s", scratch: "/s", bot: "luna" }, conv)!;
    for (let i = 0; i < 50 && d2.rootOf("luna") === undefined; i++) await new Promise((r) => setTimeout(r, 4));
    const got = await (hook2.sandboxFor as unknown as () => Promise<Record<string, unknown>>)();
    expect("allowUnsandboxedCommands" in got).toBe(false);
    expect("excludedCommands" in got).toBe(false);
    expect(got.unixSocketRoots).toEqual([join(h2, "sockets", "luna")]);
    expect(got.enabled).toBe(true);
  });
});
