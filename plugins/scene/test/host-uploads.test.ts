// A big export arrives in pieces (`exportData`) and is written on the last; the path and order are checked, the size is
// capped, one file at a time per scope, and a half-sent file is dropped.
import { describe, expect, test } from "bun:test";
import { Scenes } from "../host/scenes";
import { SceneStore } from "../host/store";
import { IDLE_MS, MAX_EXPORT_BYTES, Uploads } from "../host/uploads";
import { fakeApi } from "./host-fakes";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const piece = (id: string, seq: number, last: boolean, text: string, path = "home/Mac/a.glb") => ({ id, path, seq, last, data: b64(text) });

function setup(o: { max?: number; idleMs?: number } = {}) {
  const written: { path: string; text: string }[] = [];
  const f = fakeApi();
  (f.api as unknown as { files: unknown }).files = { write: async (path: string, data: Uint8Array) => { written.push({ path, text: Buffer.from(data).toString() }); } };
  const scenes = new Scenes(f.api, new SceneStore(f.api), o);
  return { scenes, written, f };
}

describe("a file in pieces", () => {
  test("the limits: 256 MB, 30 s", () => {
    expect(MAX_EXPORT_BYTES).toBe(256 * 1024 * 1024);
    expect(IDLE_MS).toBe(30_000);
  });

  test("through an export request: pieces, the last writes the file, the export's wait is kept alive", async () => {
    const { scenes, written, f } = setup();
    const done = scenes.export({ session: "s1" }, "glb", "home/Mac/a.glb", 80);
    await Bun.sleep(0);
    const id = f.sent.at(-1)!.data.id as string;
    expect(await scenes.exportData(piece(id, 0, false, "hel"))).toEqual({ ok: true });
    await Bun.sleep(50);
    expect(await scenes.exportData(piece(id, 1, false, "lo "))).toEqual({ ok: true });
    await Bun.sleep(50);
    expect(await scenes.exportData(piece(id, 2, true, "world"))).toEqual({ ok: true, bytes: 11 });
    expect(written).toEqual([{ path: "home/Mac/a.glb", text: "hello world" }]);
    scenes.requests.deliver({ id, ok: true, bytes: 11 });
    expect(await done).toEqual({ ok: true, bytes: 11 });
    expect(scenes.uploads.has(id)).toBe(false);
  });

  test("refused and dropped: unknown export, another path, a piece out of order, a bad piece", async () => {
    const u = new Uploads(() => async () => {});
    expect(await u.piece(piece("nope", 0, true, "x"))).toMatchObject({ ok: false });
    u.expect("e1", { session: "s1" }, "home/Mac/a.glb");
    expect(await u.piece(piece("e1", 0, false, "x", "home/Mac/other.glb"))).toMatchObject({ ok: false, error: expect.stringContaining("path") });
    expect(u.has("e1")).toBe(false);
    u.expect("e2", { session: "s1" }, "home/Mac/a.glb");
    expect(await u.piece(piece("e2", 0, false, "x"))).toEqual({ ok: true });
    expect(await u.piece(piece("e2", 2, false, "x"))).toMatchObject({ ok: false, error: expect.stringContaining("order") });
    expect(u.has("e2")).toBe(false);
    u.expect("e3", { session: "s1" }, "home/Mac/a.glb");
    expect(await u.piece({ id: "e3", path: "home/Mac/a.glb", seq: 0, last: "yes", data: "AAAA" })).toMatchObject({ ok: false });
    expect(await u.piece(null)).toMatchObject({ ok: false });
  });

  test("a file past the cap is dropped; a write that fails says so", async () => {
    const small = new Uploads(() => async () => {}, { max: 10 });
    small.expect("e1", { session: "s1" }, "p.glb");
    expect(await small.piece({ id: "e1", path: "p.glb", seq: 0, last: false, data: b64("0123456")})).toEqual({ ok: true });
    expect(await small.piece({ id: "e1", path: "p.glb", seq: 1, last: true, data: b64("789abc") })).toEqual({ ok: false, error: "the file is bigger than 10 bytes" });
    expect(small.has("e1")).toBe(false);
    const bad = new Uploads(() => async () => { throw new Error("read-only folder"); });
    bad.expect("e2", { session: "s1" }, "p.glb");
    expect(await bad.piece({ id: "e2", path: "p.glb", seq: 0, last: true, data: b64("x") })).toEqual({ ok: false, error: "the file could not be written: read-only folder" });
    const none = new Uploads(() => undefined);
    none.expect("e3", { session: "s1" }, "p.glb");
    expect(await none.piece({ id: "e3", path: "p.glb", seq: 0, last: true, data: b64("x") })).toMatchObject({ ok: false });
  });

  test("one file at a time per scope; another scope is independent; a half-sent file is dropped after the idle time", async () => {
    const u = new Uploads(() => async () => {}, { idleMs: 30 });
    u.expect("a1", { session: "s1" }, "p.glb");
    u.expect("a2", { session: "s1" }, "p.glb");
    u.expect("b1", { bot: "s1" }, "p.glb");
    expect([u.has("a1"), u.has("a2"), u.has("b1")]).toEqual([false, true, true]);
    await u.piece({ id: "a2", path: "p.glb", seq: 0, last: false, data: b64("x") });
    await Bun.sleep(80);
    expect([u.has("a2"), u.has("b1")]).toEqual([false, false]);
  });
});

describe("a bot's export", () => {
  test("the pieces are only buffered; the tool call writes the file itself, with the bytes, once the panel is done", async () => {
    const { scenes, written, f } = setup();
    const toolWrites: { path: string; text: string }[] = [];
    const done = scenes.export({ session: "s1" }, "glb", "home/Mac/a.glb", 500, { write: async (path, data) => { toolWrites.push({ path, text: Buffer.from(data).toString() }); } });
    await Bun.sleep(0);
    const id = f.sent.at(-1)!.data.id as string;
    expect(await scenes.exportData(piece(id, 0, false, "he"))).toEqual({ ok: true });
    expect(await scenes.exportData(piece(id, 1, true, "llo"))).toEqual({ ok: true, bytes: 5 });
    expect(written).toEqual([]);
    expect(toolWrites).toEqual([]);
    scenes.requests.deliver({ id, ok: true, bytes: 5 });
    expect(await done).toEqual({ ok: true, bytes: 5 });
    expect(toolWrites).toEqual([{ path: "home/Mac/a.glb", text: "hello" }]);
    expect(written).toEqual([]);
    expect(scenes.uploads.take(id)).toBeUndefined();
  });

  test("a write that fails is the export's error; a panel that says done without sending the file is refused; a panel's refusal stays one", async () => {
    const { scenes, f } = setup();
    const go = async (reply: (id: string) => Promise<void>, write: () => Promise<void>) => {
      const done = scenes.export({ session: "s1" }, "glb", "home/Mac/a.glb", 500, { write });
      await Bun.sleep(0);
      const id = f.sent.at(-1)!.data.id as string;
      await reply(id);
      return done;
    };
    expect(await go(async (id) => { await scenes.exportData(piece(id, 0, true, "x")); scenes.requests.deliver({ id, ok: true }); }, async () => { throw new Error("read-only folder"); }))
      .toEqual({ ok: false, error: "the file could not be written: read-only folder" });
    expect(await go(async (id) => { scenes.requests.deliver({ id, ok: true, bytes: 9 }); }, async () => { throw new Error("never"); }))
      .toEqual({ ok: false, error: "the panel must send the file in pieces, and it did not, so nothing was written" });
    expect(await go(async (id) => { scenes.requests.deliver({ id, ok: false, error: "no room" }); }, async () => {})).toEqual({ ok: false, error: "no room" });
  });
});

