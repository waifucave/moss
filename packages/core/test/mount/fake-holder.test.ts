// The mount link's fake holder (src/mount/fake-holder.ts) answers the contract (`@waifucave/moss-protocol`'s mount.ts):
// its requests over a temp folder, its shapes, its error mapping. No socket and no mount: the handler alone.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOUNT_METHODS, MOUNT_PROTOCOL, mountErrnoOf } from "@waifucave/moss-protocol";
import { FakeHolder, MountRefusal } from "../../src/mount/fake-holder";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const token = "a".repeat(64);
async function ready(o: { readOnly?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fake-holder-")));
  temps.push(root);
  const h = new FakeHolder({ root, token, ...o });
  await h.handle("mount.hello", { protocol: MOUNT_PROTOCOL, token, os: "linux", mechanism: "fuse" });
  return { root, h };
}
const errnoOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof MountRefusal ? e.errno : "thrown"; } };

describe("the mount link's fake holder", () => {
  test("hello: the token and the protocol's major; nothing before it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fake-holder-")));
    temps.push(root);
    const h = new FakeHolder({ root, token });
    expect(await errnoOf(h.handle("mount.getattr", { path: "" }))).toBe("EACCES");
    expect(await errnoOf(h.handle("mount.hello", { protocol: MOUNT_PROTOCOL, token: "b".repeat(64), os: "linux", mechanism: "fuse" }))).toBe("EACCES");
    expect(await errnoOf(h.handle("mount.hello", { protocol: { major: 2, minor: 0 }, token, os: "linux", mechanism: "fuse" }))).toBe("ENOTSUP");
    const hello = await h.handle("mount.hello", { protocol: MOUNT_PROTOCOL, token, os: "linux", mechanism: "fuse" });
    expect(MOUNT_METHODS["mount.hello"].result.safeParse(hello).success).toBe(true);
  });

  test("create-exclusive, a write at an offset (zeros in the gap), setattr, read back; a stable id across a rename", async () => {
    const { root, h } = await ready();
    const made = await h.handle("mount.create", { path: "a.txt", exclusive: true }) as { attr: { id: string } };
    expect(await errnoOf(h.handle("mount.create", { path: "a.txt", exclusive: true }))).toBe("EEXIST");
    await h.handle("mount.write", { path: "a.txt", offset: 4, data: Buffer.from("hey").toString("base64") });
    expect(await h.handle("mount.fsync", { path: "a.txt" })).toEqual({ ok: true });
    expect(await errnoOf(h.handle("mount.fsync", { path: "absent.txt" }))).toBe("ENOENT");
    expect([...readFileSync(join(root, "a.txt"))]).toEqual([0, 0, 0, 0, 104, 101, 121]);
    const r = await h.handle("mount.read", { path: "a.txt", offset: 4, length: 10 }) as { data: string; eof: boolean };
    expect([Buffer.from(r.data, "base64").toString(), r.eof]).toEqual(["hey", true]);
    const t = await h.handle("mount.setattr", { path: "a.txt", size: 2, executable: true, mtimeMs: 1_000_000 }) as { attr: { size: number; mode: number; mtimeMs: number } };
    expect([t.attr.size, t.attr.mode, Math.round(t.attr.mtimeMs)]).toEqual([2, 0o755, 1_000_000]);
    await h.handle("mount.rename", { from: "a.txt", to: "b.txt" });
    const moved = await h.handle("mount.getattr", { path: "b.txt" }) as { attr: { id: string } };
    expect(moved.attr.id).toBe(made.attr.id);
    expect(MOUNT_METHODS["mount.getattr"].result.safeParse(moved).success).toBe(true);
  });

  test("rename's replace and noReplace; folders: mkdir, rmdir (not empty: ENOTEMPTY), unlink of a folder EISDIR; readdir pages", async () => {
    const { root, h } = await ready();
    writeFileSync(join(root, "x"), "1"); writeFileSync(join(root, "y"), "2");
    expect(await errnoOf(h.handle("mount.rename", { from: "x", to: "y", noReplace: true }))).toBe("EEXIST");
    await h.handle("mount.rename", { from: "x", to: "y" });
    expect(readFileSync(join(root, "y"), "utf8")).toBe("1");
    await h.handle("mount.mkdir", { path: "d" });
    writeFileSync(join(root, "d", "f"), "");
    expect(await errnoOf(h.handle("mount.rmdir", { path: "d" }))).toBe("ENOTEMPTY");
    expect(await errnoOf(h.handle("mount.unlink", { path: "d" }))).toBe("EISDIR");
    for (let i = 0; i < 5; i++) writeFileSync(join(root, "d", `n${i}`), "");
    const p1 = await h.handle("mount.readdir", { path: "d", limit: 4 }) as { entries: unknown[]; cookie?: string };
    const p2 = await h.handle("mount.readdir", { path: "d", limit: 4, cookie: p1.cookie }) as { entries: unknown[]; cookie?: string };
    expect([p1.entries.length, p2.entries.length, p2.cookie]).toEqual([4, 2, undefined]);
  });

  test("paths that leave the root are refused before any disk access; a missing file is null, not an error", async () => {
    const { h } = await ready();
    for (const path of ["../x", "/abs", "a//b", "./a"]) expect([path, await errnoOf(h.handle("mount.getattr", { path }))]).toEqual([path, "EINVAL"]);
    expect(await h.handle("mount.getattr", { path: "nope" })).toEqual({ attr: null });
    expect(await errnoOf(h.handle("mount.read", { path: "nope", offset: 0, length: 1 }))).toBe("ENOENT");
  });

  test("no write grant: every change EROFS, reads still work", async () => {
    const { root, h } = await ready({ readOnly: true });
    writeFileSync(join(root, "r"), "R");
    expect(await errnoOf(h.handle("mount.fsync", { path: "r" }))).toBe("EROFS");
    for (const [m, params] of [["mount.create", { path: "n", exclusive: true }], ["mount.write", { path: "r", offset: 0, data: "" }], ["mount.mkdir", { path: "d" }], ["mount.unlink", { path: "r" }], ["mount.rename", { from: "r", to: "s" }], ["mount.setattr", { path: "r", size: 0 }], ["mount.symlink", { path: "l", target: "r" }]] as const) {
      expect([m, await errnoOf(h.handle(m, params))]).toEqual([m, "EROFS"]);
    }
    expect(((await h.handle("mount.read", { path: "r", offset: 0, length: 1 })) as { data: string }).data).toBe(Buffer.from("R").toString("base64"));
  });

  test("the engine's error mapping from a holder's typed failure", () => {
    expect(mountErrnoOf("not_found")).toBe("ENOENT");
    expect(mountErrnoOf("fenced")).toBe("EACCES");
    expect(mountErrnoOf("timeout")).toBe("ETIMEDOUT");
    expect(mountErrnoOf("computer_offline")).toBe("EIO");
    expect(mountErrnoOf("invalid", { errno: "ENOTEMPTY" })).toBe("ENOTEMPTY");
    expect(mountErrnoOf("invalid", { errno: "nonsense" })).toBe("EINVAL");
  });
});

describe("the mount link 1.1 (speed): a subtree's metadata, an open with its first bytes, many requests at once", () => {
  test("mount.tree pages a subtree depth first; mount.open brings the first bytes inline", async () => {
    const { root, h } = await ready();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(root, "r", "a"), { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(join(root, "r", "a", `f${i}`), `x${i}`);
    writeFileSync(join(root, "r", "b"), "b");
    const all: string[] = [];
    let cookie: string | undefined;
    do {
      const page = await h.handle("mount.tree", { path: "r", limit: 3, ...(cookie === undefined ? {} : { cookie }) }) as { entries: { path: string }[]; cookie?: string; watched: boolean };
      expect(MOUNT_METHODS["mount.tree"].result.safeParse(page).success).toBe(true);
      all.push(...page.entries.map((e) => e.path));
      cookie = page.cookie;
    } while (cookie !== undefined);
    expect(all).toEqual(["r/a", "r/a/f0", "r/a/f1", "r/a/f2", "r/a/f3", "r/a/f4", "r/b"]);
    const o = await h.handle("mount.open", { path: "r/a/f3" }) as { attr: { size: number }; data: string; eof: boolean };
    expect([o.attr.size, Buffer.from(o.data, "base64").toString(), o.eof]).toEqual([2, "x3", true]);
    const shallow = await h.handle("mount.tree", { path: "r", depth: 1 }) as { entries: { path: string }[] };
    expect(shallow.entries.map((e) => e.path)).toEqual(["r/a", "r/b"]);
    // Small files' data in the listing; a bigger one without it; read answers with the attributes.
    writeFileSync(join(root, "r", "a", "big"), "y".repeat(100));
    const d = await h.handle("mount.readdir", { path: "r/a", inlineMax: 10 }) as { entries: { name: string; data?: string }[] };
    expect(MOUNT_METHODS["mount.readdir"].result.safeParse(d).success).toBe(true);
    expect(d.entries.map((e) => [e.name, e.data === undefined ? null : Buffer.from(e.data, "base64").toString()])).toEqual([["big", null], ["f0", "x0"], ["f1", "x1"], ["f2", "x2"], ["f3", "x3"], ["f4", "x4"]]);
    const r = await h.handle("mount.read", { path: "r/b", offset: 0, length: 10 }) as { attr: { size: number } };
    expect(r.attr.size).toBe(1);
  });

  test("requests are answered concurrently, in any order, matched by id: 16 at 100 ms each take about 100 ms, not 1.6 s", async () => {
    const { serveFakeHolder } = await import("../../src/mount/fake-holder");
    const { encodeLine, LineDecoder } = await import("@waifucave/moss-protocol");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fake-holder-")));
    temps.push(root);
    const socket = join(root, "s.sock");
    const server = serveFakeHolder({ socket, root, token, delayMs: 100 });
    try {
      const pending = new Map<number, (v: unknown) => void>();
      const order: number[] = [];
      const decoder = new LineDecoder();
      const conn = await Bun.connect({ unix: socket, socket: { data(_s, chunk) { for (const line of decoder.push(chunk)) { const m = JSON.parse(line); order.push(m.id); pending.get(m.id)?.(m); } } } });
      let next = 1;
      const call = (method: string, params: unknown) => new Promise((res) => { const id = next++; pending.set(id, res); conn.write(encodeLine({ jsonrpc: "2.0", id, method, params })); });
      await call("mount.hello", { protocol: MOUNT_PROTOCOL, token, os: "linux", mechanism: "fuse" });
      const t0 = performance.now();
      await Promise.all(Array.from({ length: 16 }, () => call("mount.getattr", { path: "" })));
      const took = performance.now() - t0;
      expect(took).toBeLessThan(800);
      expect(order.length).toBe(17);
      conn.end();
    } finally {
      server.stop();
    }
  });

  test("throughput over the socket: a 100 MB write and read in 1 MiB requests, 8 in flight (base64 in NDJSON)", async () => {
    const { serveFakeHolder } = await import("../../src/mount/fake-holder");
    const { encodeLine, LineDecoder } = await import("@waifucave/moss-protocol");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fake-holder-")));
    temps.push(root);
    const socket = join(root, "s.sock");
    const files = join(root, "files");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(files);
    const server = serveFakeHolder({ socket, root: files, token });
    try {
      const pending = new Map<number, (v: { result?: unknown; error?: unknown }) => void>();
      const decoder = new LineDecoder();
      const { SocketOut } = await import("../../src/mount/fake-holder");
      let out: InstanceType<typeof SocketOut> | undefined;
      const conn = await Bun.connect({ unix: socket, socket: { drain() { out?.drain(); }, data(_s, chunk) { for (const line of decoder.push(chunk)) { const m = JSON.parse(line); pending.get(m.id)?.(m); pending.delete(m.id); } } } });
      out = new SocketOut(conn);
      let next = 1;
      const call = (method: string, params: unknown) => new Promise<{ result?: unknown; error?: unknown }>((res) => { const id = next++; pending.set(id, res); out!.write(encodeLine({ jsonrpc: "2.0", id, method, params })); });
      await call("mount.hello", { protocol: MOUNT_PROTOCOL, token, os: "linux", mechanism: "fuse" });
      await call("mount.create", { path: "big", exclusive: true });
      const MiB = 1024 * 1024, total = 100;
      const chunk = Buffer.alloc(MiB, 7).toString("base64");
      const inFlight = async (n: number, fn: (i: number) => Promise<unknown>) => { let i = 0; await Promise.all(Array.from({ length: 8 }, async () => { while (i < n) await fn(i++); })); };
      let t0 = performance.now();
      await inFlight(total, async (i) => { const r = await call("mount.write", { path: "big", offset: i * MiB, data: chunk }); if (r.error) throw new Error(JSON.stringify(r.error)); });
      const writeMBs = total / ((performance.now() - t0) / 1000);
      t0 = performance.now();
      let bytes = 0;
      await inFlight(total, async (i) => { const r = await call("mount.read", { path: "big", offset: i * MiB, length: MiB }); bytes += Buffer.from((r.result as { data: string }).data, "base64").length; });
      const readMBs = total / ((performance.now() - t0) / 1000);
      console.log(`[throughput] base64 NDJSON over a Unix socket, 1 MiB requests, 8 in flight: write ${writeMBs.toFixed(0)} MB/s, read ${readMBs.toFixed(0)} MB/s`);
      expect(bytes).toBe(total * MiB);
      conn.end();
    } finally {
      server.stop();
    }
  }, 120_000);
});
