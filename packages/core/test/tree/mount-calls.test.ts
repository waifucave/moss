// Tree protocol 1.2, the holder's calls a mount needs (protocol `mount.ts`): a write at an offset, create-exclusive,
// setattr, an exact mkdir, move's POSIX replace, and a stable file id in FileStat. Each one is fenced and judged as
// `tree.write` is: a peer's call into a fenced place is refused before the disk is touched; a file with other names is
// refused to anyone the fence judges.
import { afterEach, describe, expect, test } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";

const USER = { as: { kind: "user", client: "app" } } as const;
const PEER = { as: { kind: "peer", device: "dev_a" }, level: "automatic" } as const;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const code = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => `${(e as { code?: string }).code}:${(e as { detail?: { errno?: string } }).detail?.errno ?? ""}`);

function setup(syncFile?: (file: import("node:fs/promises").FileHandle) => Promise<void>) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-mount-calls-")));
  roots.push(base);
  const home = join(base, "me");
  const mossHome = join(home, ".moss");
  mkdirSync(join(home, "work"), { recursive: true });
  mkdirSync(mossHome, { recursive: true });
  writeFileSync(join(mossHome, "secrets.enc"), "secret");
  const fence = new MossFence({ os: hostOs(), home, mossHome, temp: join(base, "tmp"), canonical: (p) => { try { return realpathSync.native(p); } catch { return p; } } });
  const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, botsRoot: join(mossHome, "bots"), fence, fileIdKey: new Uint8Array(32).fill(7), ...(syncFile && { syncFile }) });
  const t = (...parts: string[]) => ["home/Studio", ...parts].join("/");
  return { h, home, mossHome, t };
}

describe("the holder's calls for a mount (tree 1.2)", () => {
  test("a flush waits for the checked file's full sync and returns its disk error without writing data", async () => {
    let syncs = 0;
    const { h, home, t } = setup(async file => {
      expect((await file.stat()).size).toBe(5);
      if (++syncs === 2) throw Object.assign(new Error("full"), { code: "ENOSPC" });
      await file.sync();
    });
    const path = join(home, "work", "f");
    writeFileSync(path, "hello");
    const before = statSync(path);
    const flush = () => h.writeAt(t("work", "f"), 0, { encoding: "base64", data: "" }, USER);
    expect((await flush()).size).toBe(5);
    expect(syncs).toBe(1);
    expect(await code(flush())).toBe("failed:ENOSPC");
    expect(syncs).toBe(2);
    expect(statSync(path).mtimeMs).toBe(before.mtimeMs);
    expect(readFileSync(path, "utf8")).toBe("hello");
  });

  test("create exclusive, then a write at an offset (zeros in the gap), read back; non-exclusive keeps an existing file", async () => {
    const { h, home, t } = setup();
    const made = await h.create(t("work", "a.bin"), { ...USER, exclusive: true });
    expect([made.type, made.size, typeof made.id]).toEqual(["file", 0, "string"]);
    expect(await code(h.create(t("work", "a.bin"), { ...USER, exclusive: true }))).toBe("conflict:EEXIST");
    const after = await h.writeAt(t("work", "a.bin"), 3, { encoding: "utf8", text: "xy" }, USER);
    expect(after.size).toBe(5);
    expect([...readFileSync(join(home, "work", "a.bin"))]).toEqual([0, 0, 0, 120, 121]);
    await h.writeAt(t("work", "a.bin"), 0, { encoding: "utf8", text: "Z" }, USER);
    expect(readFileSync(join(home, "work", "a.bin"), "utf8")).toBe("Z\0\0xy");
    await h.create(t("work", "a.bin"), { ...USER, exclusive: false });
    expect(readFileSync(join(home, "work", "a.bin"), "utf8")).toBe("Z\0\0xy");
    // No folder is made on the way (open(2) with O_CREAT), and a write at an offset never creates.
    expect(await code(h.create(t("work", "nope", "b"), { ...USER, exclusive: true }))).toBe("not_found:");
    expect(await code(h.writeAt(t("work", "missing"), 0, { encoding: "utf8", text: "x" }, USER))).toBe("not_found:");
  });

  test("setattr: truncate, extend, times, the executable bit; a folder's times only", async () => {
    const { h, home, t } = setup();
    writeFileSync(join(home, "work", "f"), "hello");
    expect((await h.setattr(t("work", "f"), { ...USER, size: 2 })).size).toBe(2);
    expect((await h.setattr(t("work", "f"), { ...USER, size: 4 })).size).toBe(4);
    expect(readFileSync(join(home, "work", "f"), "utf8")).toBe("he\0\0");
    const st = await h.setattr(t("work", "f"), { ...USER, mtime: 1_700_000_000_000 });
    expect(st.modifiedAt).toBe(1_700_000_000_000);
    if (hostOs() !== "windows") {
      expect((await h.setattr(t("work", "f"), { ...USER, executable: true })).executable).toBe(true);
      expect(statSync(join(home, "work", "f")).mode & 0o111).not.toBe(0);
    }
    expect((await h.setattr(t("work"), { ...USER, mtime: 1_600_000_000_000 })).modifiedAt).toBe(1_600_000_000_000);
    expect(await code(h.setattr(t("work"), { ...USER, size: 0 }))).toBe("invalid:EISDIR");
    // The execute bit on a folder (a mount's mkdir chmods every new folder) is taken and changes nothing.
    expect((await h.setattr(t("work"), { ...USER, executable: true })).type).toBe("dir");
    expect((await h.setattr(t("work"), { ...USER, executable: false })).type).toBe("dir");
  });

  test("an exact mkdir needs its parent and refuses a taken name; the old mkdir still makes parents and accepts a folder", async () => {
    const { h, t } = setup();
    expect(await code(h.mkdir(t("work", "x", "y"), { ...USER, exact: true }))).toBe("not_found:");
    await h.mkdir(t("work", "x"), { ...USER, exact: true });
    expect(await code(h.mkdir(t("work", "x"), { ...USER, exact: true }))).toBe("conflict:EEXIST");
    await h.mkdir(t("work", "x"), USER);
    await h.mkdir(t("work", "p", "q"), USER);
  });

  test("move: conflict without replace; replace swaps a file over a file and keeps the moved file's id; kinds must match", async () => {
    const { h, home, t } = setup();
    writeFileSync(join(home, "work", "a"), "A");
    writeFileSync(join(home, "work", "b"), "B");
    mkdirSync(join(home, "work", "d"));
    const idA = (await h.stat(t("work", "a"), USER))!.id;
    expect(await code(h.move(t("work", "a"), t("work", "b"), USER))).toBe("conflict:EEXIST");
    await h.move(t("work", "a"), t("work", "b"), { ...USER, replace: true });
    expect(readFileSync(join(home, "work", "b"), "utf8")).toBe("A");
    expect((await h.stat(t("work", "b"), USER))!.id).toBe(idA);
    expect(await code(h.move(t("work", "b"), t("work", "d"), { ...USER, replace: true }))).toBe("invalid:EISDIR");
    expect(await code(h.move(t("work", "d"), t("work", "b"), { ...USER, replace: true }))).toBe("invalid:ENOTDIR");
    mkdirSync(join(home, "work", "e"));
    writeFileSync(join(home, "work", "d", "inside"), "");
    expect(await code(h.move(t("work", "e"), t("work", "d"), { ...USER, replace: true }))).toBe("invalid:ENOTEMPTY");
  });

  test("remove by kind (a mount's unlink and rmdir): the other kind is refused untouched; a folder not empty says so", async () => {
    const { h, home, t } = setup();
    writeFileSync(join(home, "work", "f"), "");
    mkdirSync(join(home, "work", "d"));
    writeFileSync(join(home, "work", "d", "x"), "");
    expect(await code(h.remove(t("work", "f"), { ...USER, kind: "dir" }))).toBe("invalid:ENOTDIR");
    expect(await code(h.remove(t("work", "d"), { ...USER, kind: "file" }))).toBe("invalid:EISDIR");
    expect(await code(h.remove(t("work", "d"), { ...USER, kind: "dir" }))).toBe("invalid:ENOTEMPTY");
    await h.remove(t("work", "f"), { ...USER, kind: "file" });
    await h.remove(t("work", "d", "x"), { ...USER, kind: "file" });
    await h.remove(t("work", "d"), { ...USER, kind: "dir" });
    expect(await h.stat(t("work", "d"), USER)).toBeNull();
  });

  test("ids: stable across calls and for one key, different per file, never the raw inode", async () => {
    const { h, home, t } = setup();
    writeFileSync(join(home, "work", "a"), "");
    writeFileSync(join(home, "work", "b"), "");
    const [a1, a2, b] = [await h.stat(t("work", "a"), USER), await h.stat(t("work", "a"), USER), await h.stat(t("work", "b"), USER)];
    expect(a1!.id).toBe(a2!.id);
    expect(a1!.id).not.toBe(b!.id);
    expect(a1!.id).not.toBe(String(statSync(join(home, "work", "a")).ino));
    const listed = await h.list(t("work"), USER);
    expect(listed.find((s) => s.path.endsWith("/a"))!.id).toBe(a1!.id);
  });

  test("a peer's calls into the MOSS home are fenced; a file with other names is refused to a peer", async () => {
    const { h, home, t } = setup();
    expect(await code(h.writeAt(t(".moss", "secrets.enc"), 0, { encoding: "utf8", text: "x" }, PEER))).toMatch(/^fenced:/);
    expect(await code(h.setattr(t(".moss", "secrets.enc"), { ...PEER, size: 0 }))).toMatch(/^fenced:/);
    expect(await code(h.create(t(".moss", "new"), { ...PEER, exclusive: true }))).toMatch(/^fenced:/);
    expect(readFileSync(join(home, ".moss", "secrets.enc"), "utf8")).toBe("secret");
    writeFileSync(join(home, "work", "orig"), "o");
    linkSync(join(home, "work", "orig"), join(home, "work", "alias"));
    expect(await code(h.writeAt(t("work", "alias"), 0, { encoding: "utf8", text: "x" }, PEER))).toBe("refused:");
    expect(await code(h.setattr(t("work", "alias"), { ...PEER, size: 0 }))).toBe("refused:");
    expect(readFileSync(join(home, "work", "orig"), "utf8")).toBe("o");
  });
});

describe("the file-id key from the store (tree 1.2)", () => {
  test("asked once for a listing's entries; a locked store gives no ids, never a process key", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-mount-key-")));
    roots.push(base);
    mkdirSync(join(base, "w"));
    for (const n of ["a", "b", "c"]) writeFileSync(join(base, "w", n), "");
    let asks = 0;
    const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home: base, os: hostOs(), fileIdKey: async () => (asks++, new Uint8Array(32).fill(1)) });
    const listed = await h.list("home/Studio/w", USER);
    expect([asks, listed.every((s) => typeof s.id === "string")]).toEqual([1, true]);
    const locked = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home: base, os: hostOs(), fileIdKey: async () => undefined });
    expect((await locked.stat("home/Studio/w/a", USER))!.id).toBeUndefined();
  });
});

describe("tree.walk, a mount's bulk read (tree 1.2)", () => {
  test("a subtree depth first, paged, to a depth; small files inline; a peer never gets a fenced entry's data", async () => {
    const { h, home, t } = setup();
    mkdirSync(join(home, "work", "r", "a"), { recursive: true });
    for (let i = 0; i < 4; i++) writeFileSync(join(home, "work", "r", "a", `f${i}`), `x${i}`);
    writeFileSync(join(home, "work", "r", "big"), "y".repeat(50));
    const all: string[] = [];
    let cookie: string | undefined;
    do {
      const page = await h.walk(t("work", "r"), { ...USER, limit: 2, ...(cookie === undefined ? {} : { cookie }) });
      all.push(...page.entries.map((e) => e.path.slice(t("work", "r").length + 1)));
      cookie = page.cookie;
    } while (cookie !== undefined);
    expect(all).toEqual(["a", "a/f0", "a/f1", "a/f2", "a/f3", "big"]);
    expect((await h.walk(t("work", "r"), { ...USER, depth: 1 })).entries.map((e) => e.path.split("/").pop())).toEqual(["a", "big"]);
    const inl = await h.walk(t("work", "r"), { ...USER, inlineMax: 10 });
    expect(inl.entries.map((e) => [e.path.split("/").pop(), e.data === undefined ? null : Buffer.from(e.data, "base64").toString()])).toEqual([["a", null], ["f0", "x0"], ["f1", "x1"], ["f2", "x2"], ["f3", "x3"], ["big", null]]);
    // A peer's walk of the home: the MOSS home's secrets never come with data (left out, or listed as refused).
    const peer = await h.walk(t(), { ...PEER, inlineMax: 1000 });
    const secret = peer.entries.find((e) => e.path.endsWith("secrets.enc"));
    expect(secret === undefined || (secret.data === undefined)).toBe(true);
    expect(peer.entries.every((e) => !e.path.includes("/.moss/") || e.data === undefined)).toBe(true);
    // A file with other names comes without data to a peer, as its read is refused.
    writeFileSync(join(home, "work", "orig"), "o");
    linkSync(join(home, "work", "orig"), join(home, "work", "alias"));
    const w = await h.walk(t("work"), { ...PEER, depth: 1, inlineMax: 10 });
    expect(w.entries.find((e) => e.path.endsWith("/alias"))?.data).toBeUndefined();
  });
});
