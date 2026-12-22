import { describe, expect, test } from "bun:test";
import { MOUNT_CACHE } from "@waifucave/moss-protocol";
import { EngineGrants, RefusedChanges } from "../../src/mount/grants";
import { MountError } from "../../src/mount/link";
import { mountRequests } from "../../src/mount/requests";

// A live folder's reads reuse a file's attributes for up to MOUNT_CACHE.attrTtlMs in place of a tree.stat beside every
// piece; a change on the other computer is seen within that bound; a write through the folder drops them at once.
const MIB = 1 << 20;

// `afresh`: a handler made for every request, as a Mac's helper has it (daemon.ts); `grants`: the engine's (one per
// engine wiring) when two mounts of one engine are set up.
function setup(o: { afresh?: boolean; grants?: EngineGrants } = {}) {
  let clock = 1_000;
  const grants = o.grants ?? new EngineGrants(() => clock);
  grants.settle(EngineGrants.key("b_luna", "t1", "cmd-a"), [{ id: "gA", session: "b_luna", computer: "Beta", folder: "home/Beta/proj", expiresAt: 10_000_000_000 }]);
  grants.take(EngineGrants.key("b_luna", "t1", "cmd-a"), "live-a");
  // The other computer's file: its bytes, changed there or by a write through the folder.
  const files = new Map<string, Buffer>([["home/Beta/proj/big.bin", Buffer.alloc(4 * MIB, 0x61)]]);
  const asked = { stat: 0, read: 0 };
  const statOf = (path: string) => {
    const b = files.get(path);
    return b === undefined ? null : { path, type: "file", size: b.length, modifiedAt: clock, id: "f1" };
  };
  const holder = {
    async stat(path: string) {
      asked.stat++;
      return statOf(path);
    },
    async read(path: string, o: { offset: number; length: number }) {
      asked.read++;
      const b = files.get(path) ?? Buffer.alloc(0);
      return { encoding: "base64", data: b.subarray(o.offset, o.offset + o.length).toString("base64") };
    },
    async writeAt(path: string, offset: number, d: { data: string }) {
      const add = Buffer.from(d.data, "base64");
      const was = files.get(path) ?? Buffer.alloc(0);
      const next = Buffer.alloc(Math.max(was.length, offset + add.length));
      was.copy(next);
      add.copy(next, offset);
      files.set(path, next);
      return statOf(path);
    },
  };
  const deps = {
    computer: "Beta", grants, refused: new RefusedChanges(), sessions: () => ["b_luna"],
    reach: () => ({ holder, call: {} }), now: () => clock,
  } as unknown as Parameters<typeof mountRequests>[0];
  const once = mountRequests(deps);
  const requests: typeof once = (method, p, sig) => (o.afresh ? mountRequests(deps) : once)(method, p, sig);
  const signal = new AbortController().signal;
  const read = (offset: number, length = MIB) => requests("mount.read", { path: "proj/big.bin", offset, length }, signal) as Promise<{ data: string; eof: boolean; attr: { size: number } }>;
  const write = (offset: number, bytes: number) => requests("mount.write", { path: "proj/big.bin", offset, data: Buffer.alloc(bytes, 0x62).toString("base64") }, signal) as Promise<{ attr: { size: number } }>;
  const writeOutside = () => requests("mount.write", { path: "elsewhere/x.bin", offset: 0, data: "eA==" }, signal);
  return { read, write, writeOutside, asked, files, grants, tick: (ms: number) => { clock += ms; } };
}

describe("a live folder's reads reuse a file's attributes within the bound", () => {
  test("a second read inside the bound asks no stat", async () => {
    const s = setup();
    const first = await s.read(0);
    expect(s.asked.stat).toBe(1);
    expect(first.attr.size).toBe(4 * MIB);
    expect(first.eof).toBe(false);
    s.tick(MOUNT_CACHE.attrTtlMs - 1);
    const second = await s.read(MIB);
    expect(s.asked.stat).toBe(1);
    expect(s.asked.read).toBe(2);
    expect(second.attr.size).toBe(4 * MIB);
    expect(second.eof).toBe(false);
    expect(Buffer.from(second.data, "base64").length).toBe(MIB);
  });

  test("the piece at the file's end asks the size afresh, and says the end", async () => {
    const s = setup();
    await s.read(0);
    const last = await s.read(3 * MIB);
    expect(s.asked.stat).toBe(2);
    expect(last.eof).toBe(true);
  });

  test("a change on the other environment is seen within the bound", async () => {
    const s = setup();
    await s.read(0);
    // Beta's file grows there, not through the folder.
    s.files.set("home/Beta/proj/big.bin", Buffer.alloc(6 * MIB, 0x61));
    s.tick(MOUNT_CACHE.attrTtlMs);
    const after = await s.read(MIB);
    expect(s.asked.stat).toBe(2);
    expect(after.attr.size).toBe(6 * MIB);
  });

  test("a file shrunk on the other environment inside the bound: a short read asks the size, never a stale one", async () => {
    const s = setup();
    await s.read(0);
    s.files.set("home/Beta/proj/big.bin", Buffer.alloc(MIB + 10, 0x61));
    const short = await s.read(MIB);
    expect(short.attr.size).toBe(MIB + 10);
    expect(short.eof).toBe(true);
  });

  test("a write through the folder drops the kept attributes at once", async () => {
    const s = setup();
    await s.read(0);
    expect(s.asked.stat).toBe(1);
    // Grows the file by 2 MiB, inside the bound.
    expect((await s.write(4 * MIB, 2 * MIB)).attr.size).toBe(6 * MIB);
    const after = await s.read(MIB);
    expect(s.asked.stat).toBe(2);
    expect(after.attr.size).toBe(6 * MIB);
    expect(after.eof).toBe(false);
  });

  test("a change that errors still drops the kept attributes", async () => {
    const s = setup();
    await s.read(0);
    expect(s.asked.stat).toBe(1);
    // A write under no grant is refused (EROFS) before it reaches the holder: the kept attributes go all the same.
    expect(await s.writeOutside().then(() => "ok", (e: unknown) => (e instanceof MountError ? e.errno : String(e)))).toBe("EROFS");
    await s.read(MIB);
    expect(s.asked.stat).toBe(2);
  });

  test("a stat begun before a write through the folder is not kept", async () => {
    const s = setup();
    // The read's stat and the write run side by side: whatever size the stat saw, the next read asks again.
    await Promise.all([s.read(0), s.write(4 * MIB, MIB)]);
    const statsBefore = s.asked.stat;
    const after = await s.read(MIB);
    expect(s.asked.stat).toBe(statsBefore + 1);
    expect(after.attr.size).toBe(5 * MIB);
  });

  test("a handler made afresh for every request (a Mac's): the second read inside the bound asks no stat", async () => {
    const s = setup({ afresh: true });
    await s.read(0);
    s.tick(MOUNT_CACHE.attrTtlMs - 1);
    const second = await s.read(MIB);
    expect(s.asked.stat).toBe(1);
    expect(second.attr.size).toBe(4 * MIB);
    // The kernel's real pattern: 1 MiB pieces, four in flight, each by its own handler; the end piece asks the size.
    const t = setup({ afresh: true });
    await t.read(0);
    const pieces = await Promise.all([MIB, 2 * MIB, 3 * MIB].map((off) => t.read(off)));
    expect(pieces.map((x) => x.eof)).toEqual([false, false, true]);
    expect(t.asked.stat).toBe(2);
  });

  test("a write through one mount of an environment drops what another mount of it kept", async () => {
    const a = setup();
    const b = setup({ grants: a.grants });
    await a.read(0);
    expect(a.asked.stat).toBe(1);
    await b.write(0, 1);
    await a.read(MIB);
    expect(a.asked.stat).toBe(2);
  });

  test("two engines never share what they kept", async () => {
    const a = setup();
    const b = setup();
    await a.read(0);
    await b.read(MIB);
    expect(b.asked.stat).toBe(1);
  });
});
