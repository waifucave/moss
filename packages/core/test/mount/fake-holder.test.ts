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
