// The session-scoped starter (src/mount/helper-starter.ts, lane XC's engine slice 2) with a fake helper that is this
// test's own client on the channel's real socket (so the kernel names this process as the peer): the token only on
// stdin, never on argv; live on hello and the ready byte; a helper that exits, never mounts or loses its link fails the
// start with a plain reason and is killed; `end` says mount.end and waits for the exit; a lost link or an exit is `gone`.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOUNT_PROTOCOL } from "@waifucave/moss-protocol";
import { HelperStarter, pointVolumeProblem, stuckMountLine, unmountArgv, type SpawnedHelper, type UnmountOrder, type UnmountOutcome } from "../../src/mount/helper-starter";
import type { MountEntry } from "../../src/mount/macos-mounts";

const POSIX = process.platform !== "win32";
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** The run folder: this test process's own temp root itself (a folder under it would push a socket's path past the
 *  kernel's 104 bytes on macOS); its `mounts/` goes after each test. */
function runDir(): string {
  const d = tmpdir();
  dirs.push(join(d, "mounts"));
  return d;
}

/** The manager's retry pattern (manager.ts, the start loop), copied: a reason matching it is tried again. */
const RETRIED = /mount was refused|input\/output error|timed out/i;
type Behaviour = { hello?: boolean; ready?: boolean; exitAt?: "start" | "never"; stderr?: string; wrongToken?: boolean };

/** A fake helper: on its token it connects to `--socket`, says hello, and writes its ready byte, as told. */
function fakeSpawn(b: Behaviour, seen: { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void } }) {
  return (argv: readonly string[]): SpawnedHelper => {
    seen.argv = argv;
    let exited = false;
    let exitWith!: (c: number | null) => void;
    const exit = new Promise<number | null>((r) => { exitWith = (c) => { exited = true; r(c); }; });
    (seen as { die?: (c: number | null) => void }).die = (c) => { if (!exited) exitWith(c); };
    let readyNow!: () => void;
    const ready = new Promise<void>((r) => { readyNow = r; });
    const socket = argv[argv.indexOf("--socket") + 1]!;
    return {
      pid: process.pid, running: () => !exited, exit, ready, stderr: () => b.stderr ?? "",
      kill: () => { seen.killed = true; if (!exited) exitWith(null); },
      giveToken: (line) => {
        if (b.exitAt === "start") { queueMicrotask(() => exitWith(2)); return; }
        void (async () => {
          const s = await Bun.connect({ unix: socket, socket: {
            data(_s, d) { const lines = new TextDecoder().decode(d).split("\n").filter((l) => l !== ""); seen.got.push(...lines); if (b.ready !== false) readyNow(); if (lines.some((l) => l.includes("\"mount.end\""))) exitWith(0); },
            close() { if (b.exitAt !== "never") exitWith(0); },
          } });
          seen.client = s;
          if (b.hello === false) return;
          const token = b.wrongToken ? "0".repeat(64) : line.trim();
          s.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "mount.hello", params: { protocol: MOUNT_PROTOCOL, token, os: "macos", mechanism: "nfs3" } })}\n`);
        })();
      },
    };
  };
}

function starter(run: string, b: Behaviour, seen: { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void } }) {
  return new HelperStarter({
    runDir: run, helperPath: () => "/opt/moss/moss-mount", requests: () => async () => ({ ok: true }), writable: () => false,
    readyMs: 300, endMs: 200, spawn: fakeSpawn(b, seen), ...(POSIX ? { uid: process.getuid!() } : {}),
  });
}

describe("the session-scoped starter", () => {
  test("live on hello and the ready byte; the token only on stdin; the socket gone once taken", async () => {
    if (!POSIX) return;
    const run = runDir();
    const seen = { got: [] as string[], killed: false } as { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void } };
    const h = await starter(run, {}, seen).start({ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4", sessions: ["b_luna"] });
    expect(h.mountId).toMatch(/^m_[A-Za-z0-9_-]{16}$/);
    expect(seen.argv!.slice(0, 1)).toEqual(["/opt/moss/moss-mount"]);
    expect(seen.argv!.slice(3)).toEqual(["--mount", "/s/home/Studio", "--expect", "1:2,1:3,1:4", "--ready-fd", "3"]);
    expect(seen.argv!.some((a) => /^[0-9a-f]{64}$/.test(a))).toBe(false);
    const hello = JSON.parse(seen.got[0]!).result;
    expect(hello).toMatchObject({ mountId: h.mountId, computer: "Studio", writable: false });
    expect(readdirSync(join(run, "mounts"))).toEqual([]);
    await h.end("the session ended");
    expect(seen.killed).toBe(false); // it exited on mount.end, as a helper does
    expect(seen.got.map((l) => JSON.parse(l).method)).toContain("mount.end");
  });

  test("the write lock: mount.writable true while a granted command holds it, false once the last hold ends (each hold ends once)", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false } as { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void } };
    const h = await starter(runDir(), {}, seen).start({ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4", sessions: ["b_luna"] });
    const writable = async () => { await Bun.sleep(50); return seen.got.map((l) => JSON.parse(l)).filter((m) => m.method === "mount.writable").map((m) => m.params.writable); };
    const a = h.holdWritable!();
    const b = h.holdWritable!();
    expect(await writable()).toEqual([true]);
    a(); a();
    expect(await writable()).toEqual([true]);
    b();
    expect(await writable()).toEqual([true, false]);
    await h.end("the session ended");
  });

  test("a helper that exits at once: the start fails with its stderr's first line", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false };
    await expect(starter(runDir(), { exitAt: "start", stderr: "\nmount_nfs: can't mount: Operation not permitted\nmore" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] }))
      .rejects.toThrow("mount_nfs: can't mount: Operation not permitted");
  });

  test("a refusal behind a test build's trace lines: the reason is the refusal line, which the manager's retry pattern matches", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false };
    const err = "moss-mount trace: stage hello answered at +3 ms\nmoss-mount trace: #1 mount.getattr asked 0 answered after 4 ms: busy\nmoss-mount: the mount was refused (input/output error): this environment's folder is unavailable here\n";
    const why = await starter(runDir(), { exitAt: "start", stderr: err }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] }).then(() => "", (e: Error) => e.message);
    expect(why).toBe("moss-mount: the mount was refused (input/output error): this environment's folder is unavailable here");
    expect(RETRIED.test(why)).toBe(true);
  });

  test("a refusal with no trace lines gives the same reason, retried as before", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false };
    const why = await starter(runDir(), { exitAt: "start", stderr: "moss-mount: the mount was refused (timed out)\n" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] }).then(() => "", (e: Error) => e.message);
    expect(RETRIED.test(why)).toBe(true);
  });

  test("another error behind trace lines is its own reason and is not retried", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false };
    const why = await starter(runDir(), { exitAt: "start", stderr: "moss-mount trace: stage home opened at +2 ms\nmoss-mount: no such folder\n" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] }).then(() => "", (e: Error) => e.message);
    expect(why).toBe("moss-mount: no such folder");
    expect(RETRIED.test(why)).toBe(false);
  });

  test("a helper that never mounts: killed at the deadline, the start fails plainly, nothing left listening", async () => {
    if (!POSIX) return;
    const run = runDir();
    const seen = { got: [] as string[], killed: false };
    await expect(starter(run, { ready: false, exitAt: "never" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] })).rejects.toThrow("didn't mount in time");
    expect(seen.killed).toBe(true);
    expect(existsSync(join(run, "mounts")) ? readdirSync(join(run, "mounts")) : []).toEqual([]);
  });

  test("a wrong token: the link ends, the start fails, the helper is killed", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false };
    await expect(starter(runDir(), { wrongToken: true, ready: false, exitAt: "never" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] })).rejects.toThrow("link ended");
    expect(seen.killed).toBe(true);
  });

  test("a live mount whose link is lost is gone, and its helper killed", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false } as { got: string[]; killed: boolean; client?: { end(): void } };
    const h = await starter(runDir(), { exitAt: "never" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] });
    seen.client!.end();
    expect(await h.gone).toBe("the helper's link closed");
    expect(seen.killed).toBe(true);
  });

  test("no helper for this computer: refused before anything is made", async () => {
    const run = runDir();
    const s = new HelperStarter({ runDir: run, helperPath: () => undefined, requests: () => async () => ({}), writable: () => false });
    await expect(s.start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] })).rejects.toThrow("no mount helper");
    expect(existsSync(join(run, "mounts"))).toBe(false);
  });
});

/** A world with a mount table: the fake helper's mount shows there once it is ready (its source names the mount id the
 *  hello gave), and the forced unmount (`--unmount`) is recorded and takes the entry away. */
function tableWorld(o: { outcome?: UnmountOutcome; leftover?: MountEntry; told?: string[] } = {}) {
  const seen = { got: [] as string[], killed: false } as { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void }; die?: (c: number | null) => void };
  const orders: { order: UnmountOrder; at: number }[] = [];
  let mounted = true;
  const point = "/s/home/Studio";
  const mountIdSeen = () => { try { return JSON.parse(seen.got[0] ?? "{}").result?.mountId as string | undefined; } catch { return undefined; } };
  const table = (): MountEntry[] => [
    ...(o.leftover ? [o.leftover] : []),
    ...(mounted && mountIdSeen() ? [{ fstype: "nfs", on: point, from: `localhost:/moss-${mountIdSeen()}-00ff`, fsid: [5, -7] as [number, number] }] : []),
  ];
  const make = (b: Behaviour) => new HelperStarter({
    runDir: runDir(), helperPath: () => "/opt/moss/moss-mount", requests: () => async () => ({ ok: true }), writable: () => false,
    readyMs: 300, endMs: 200, spawn: fakeSpawn(b, seen), ...(POSIX ? { uid: process.getuid!() } : {}),
    table, unmount: async (order) => { orders.push({ order, at: Date.now() }); if ((o.outcome ?? "gone") === "gone") { mounted = false; if (o.leftover) o.leftover = undefined; } return o.outcome ?? "gone"; },
    ...(o.told ? { tellPerson: (t: string) => o.told!.push(t) } : {}),
  });
  return { seen, orders, point, make, unmounted: () => !mounted, mountIdSeen };
}

describe("condition 13: a helper that is gone never leaves its mount behind", () => {
  test("the helper killed hard: the engine takes the mount down at once, by its fsid, before `gone` says so; alive() is false", async () => {
    if (!POSIX) return;
    const w = tableWorld();
    const h = await w.make({ exitAt: "never" }).start({ computer: "Studio", point: w.point, expect: "1:2,1:3,1:4", sessions: [] });
    expect(h.alive!()).toBe(true);
    const t0 = Date.now();
    w.seen.die!(null); // SIGKILL
    expect(await h.gone).toBe("the mount helper exited (signal)");
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(w.orders.map((x) => x.order)).toEqual([{ point: w.point, expect: "1:2,1:3", fsid: [5, -7], from: `localhost:/moss-${w.mountIdSeen()}-00ff` }]);
    expect(w.unmounted()).toBe(true);
    expect(h.alive!()).toBe(false);
    // The order the helper runs (lane FS's flags).
    expect(unmountArgv("/opt/moss/moss-mount", w.orders[0]!.order)).toEqual(["/opt/moss/moss-mount", "--unmount", "--mount", w.point, "--expect", "1:2,1:3", "--fsid", "5:-7", "--from", `localhost:/moss-${w.mountIdSeen()}-00ff`]);
  });

  test("a forced unmount refused (or timed out) leaves the kernel mount: the PERSON is told once for that point, to restart this Mac; a taken-down one tells no one", async () => {
    if (!POSIX) return;
    const told: string[] = [];
    const w = tableWorld({ outcome: { refused: "the unmount didn't finish in time" }, told });
    const h = await w.make({ exitAt: "never" }).start({ computer: "Studio", point: w.point, expect: "1:2,1:3,1:4", sessions: [] });
    w.seen.die!(null);
    await h.gone;
    expect(told).toEqual([stuckMountLine("Studio", w.point)]);
    expect(told[0]).toContain("restart this Mac");
    const fine: string[] = [];
    const ok = tableWorld({ told: fine });
    const h2 = await ok.make({ exitAt: "never" }).start({ computer: "Studio", point: ok.point, expect: "1:2,1:3,1:4", sessions: [] });
    ok.seen.die!(null);
    await h2.gone;
    expect(fine).toEqual([]);
  });

  test("the helper alive but its link closed: the same (the helper killed, the mount taken down, not alive)", async () => {
    if (!POSIX) return;
    const w = tableWorld();
    const h = await w.make({ exitAt: "never" }).start({ computer: "Studio", point: w.point, expect: "1:2,1:3,1:4", sessions: [] });
    w.seen.client!.end();
    expect(await h.gone).toBe("the helper's link closed");
    expect(w.seen.killed).toBe(true);
    expect(w.orders.length).toBe(1);
    expect(h.alive!()).toBe(false);
  });

  test("an end the engine asks for: a helper that unmounts by itself needs nothing more; one that leaves its mount gets it taken down", async () => {
    if (!POSIX) return;
    const a = tableWorld();
    const ha = await a.make({}).start({ computer: "Studio", point: a.point, expect: "1:2,1:3,1:4", sessions: [] });
    // This fake helper exits on mount.end but leaves its entry: the engine takes it down.
    await ha.end("the session ended");
    expect(a.orders.length).toBe(1);
    expect(a.unmounted()).toBe(true);
  });

  test("the next start never adopts a MOSS mount it finds on the point: it is taken down first; something else there, or a refusal, keeps the point unused", async () => {
    if (!POSIX) return;
    const leftover = (): MountEntry => ({ fstype: "nfs", on: "/s/home/Studio", from: "localhost:/moss-m_earlier00000000-abcd", fsid: [9, 9] });
    const w = tableWorld({ leftover: leftover() });
    expect(await w.make({}).clearLeftover({ point: w.point, expect: "1:2,1:3" })).toBe(true);
    expect(w.orders.map((x) => x.order)).toEqual([{ point: w.point, expect: "1:2,1:3", fsid: [9, 9], from: "localhost:/moss-m_earlier00000000-abcd" }]);
    const refused = tableWorld({ leftover: leftover(), outcome: { refused: "moss-mount: something else is mounted over this environment's folder: left as it is" } });
    expect(await refused.make({}).clearLeftover({ point: refused.point, expect: "1:2,1:3" })).toContain("couldn't be taken down (moss-mount: something else is mounted over");
    const foreign = tableWorld({ leftover: { fstype: "smbfs", on: "/s/home/Studio", from: "//server/share", fsid: [1, 1] } });
    expect(await foreign.make({}).clearLeftover({ point: foreign.point, expect: "1:2,1:3" })).toContain("something MOSS didn't make is mounted at home/Studio");
    expect(foreign.orders).toEqual([]);
    const empty = tableWorld();
    expect(await empty.make({}).clearLeftover({ point: empty.point, expect: "1:2,1:3" })).toBe(true);
    expect(empty.orders).toEqual([]);
  });
});

describe("the point's volume, checked at each mount (the review's item 4)", () => {
  test("the point on the home's volume (APFS or Mac OS Extended): fine; a volume attached at the scratch folder, its home/ or the point: refused; another type: refused", () => {
    const root = { fstype: "apfs", on: "/", from: "/dev/disk3s1" };
    const point = "/Users/u/.moss/scratch/luna/home/Studio", run = "/Users/u/.moss/run";
    expect(pointVolumeProblem(point, run, () => [root])).toBeUndefined();
    for (const at of ["/Users/u/.moss/scratch/luna", "/Users/u/.moss/scratch/luna/home", point]) expect(pointVolumeProblem(point, run, () => [root, { fstype: "apfs", on: at, from: "/dev/disk9s1" }])).toContain("another volume");
    expect(pointVolumeProblem(point, run, () => [{ fstype: "msdos", on: "/", from: "/dev/disk2s1" }])).toContain("msdos");
    expect(pointVolumeProblem(point, run, () => undefined)).toBeUndefined(); // the engine's own guard refuses then
  });
});
