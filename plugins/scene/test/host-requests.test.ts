// The requests only an open panel can answer: a snapshot comes back in pieces and is put together; no answer is said
// plainly; an export; the panel's report of a loaded model.
import { describe, expect, test } from "bun:test";
import { EVENT_EXPORT, EVENT_SNAPSHOT } from "../shared/contract";
import { PICTURE_MAX_BYTES, EXPORT_MS, SNAPSHOT_MS, Requests, takeSnapshot } from "../host/requests";
import { fakeApi, fakeScenes, pieces, pngBase64 } from "./host-fakes";

const scope = { session: "s1" };

/** A panel that answers every snapshot request with `answer(id)`'s messages, one after another. */
function panel(f: ReturnType<typeof fakeScenes>, answer: (id: string) => Record<string, unknown>[]) {
  const orig = f.api.ui.send;
  f.api.ui.send = (event: string, data?: unknown) => {
    orig(event, data);
    const id = (data as { id: string }).id;
    setTimeout(() => { for (const m of answer(id)) f.scenes.requests.deliver(m); }, 0);
  };
}

describe("the limits", () => {
  test("a snapshot takes at most 10 s and 2 MB; an export 30 s", () => {
    expect(SNAPSHOT_MS).toBe(10_000);
    expect(PICTURE_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(EXPORT_MS).toBe(30_000);
  });
});

describe("a snapshot", () => {
  test("the pieces are put back together, in the request the panel was sent", async () => {
    const f = fakeScenes();
    const png = pngBase64(200);
    panel(f, (id) => pieces(id, png, 12));
    const got = await f.scenes.snapshot(scope, { width: 320, height: 200, focus: "n2" });
    expect(got).toEqual({ png });
    expect(f.sent.at(-1)).toMatchObject({ event: EVENT_SNAPSHOT, data: { scope, width: 320, height: 200, focus: "n2" } });
  });

  test("the whole picture in one answer (no seq) works; a piece heard twice is ignored", async () => {
    const f = fakeScenes();
    const png = pngBase64(60);
    panel(f, (id) => [{ id, png }]);
    expect(await f.scenes.snapshot(scope, { width: 64, height: 64 })).toEqual({ png });
    const g = fakeScenes();
    const png2 = pngBase64(90);
    panel(g, (id) => { const p = pieces(id, png2, 16); return [p[0]!, p[0]!, ...p.slice(1)]; });
    expect(await g.scenes.snapshot(scope, { width: 64, height: 64 })).toEqual({ png: png2 });
  });

  test("a lost piece, a picture past the cap, bytes that aren't a PNG and the panel's own error are each one sentence", async () => {
    const lost = fakeScenes();
    panel(lost, (id) => { const p = pieces(id, pngBase64(100), 16); return [p[0]!, p[2]!]; });
    expect(await lost.scenes.snapshot(scope, { width: 64, height: 64 })).toEqual({ error: "a piece of the picture was lost on the way" });

    const f = fakeApi();
    const r = new Requests();
    const answer = (id: string, ms = 1000) => { setTimeout(() => { for (const m of pieces(id, pngBase64(300), 16)) r.deliver(m); }, 0); return ms; };
    const orig = f.api.ui.send;
    f.api.ui.send = (e, d) => { orig(e, d); answer((d as { id: string }).id); };
    expect(await takeSnapshot(r, f.api, {}, 1000, 100)).toEqual({ error: "the picture is bigger than 100 bytes" });
    expect(await takeSnapshot(r, f.api, {}, 1000, PICTURE_MAX_BYTES)).toMatchObject({ png: expect.any(String) });

    const notPng = fakeScenes();
    panel(notPng, (id) => [{ id, png: Buffer.alloc(40, 1).toString("base64") }]);
    expect(await notPng.scenes.snapshot(scope, { width: 64, height: 64 })).toEqual({ error: "the panel's picture was not a PNG" });

    const bad = fakeScenes();
    panel(bad, (id) => [{ id, error: "the GPU is busy" }]);
    expect(await bad.scenes.snapshot(scope, { width: 64, height: 64 })).toEqual({ error: "the GPU is busy" });
  });

  test("a picture arriving in pieces keeps its time alive: pieces 40 ms apart finish past a 60 ms wait", async () => {
    const f = fakeScenes();
    const png = pngBase64(120);
    const orig = f.api.ui.send;
    f.api.ui.send = (e: string, d?: unknown) => {
      orig(e, d);
      pieces((d as { id: string }).id, png, 16).forEach((m, i) => setTimeout(() => f.scenes.requests.deliver(m), 40 * (i + 1)));
    };
    expect(await f.scenes.snapshot(scope, { width: 64, height: 64 }, 60)).toEqual({ png });
  });

  test("a send that throws ends the request at once and leaves nothing waiting", async () => {
    const f = fakeScenes();
    f.api.ui.send = () => { throw new Error("rate limit"); };
    await expect(f.scenes.snapshot(scope, { width: 64, height: 64 }, 5000)).rejects.toThrow("rate limit");
  });

  test("no panel answering within the time is undefined, not a hang; nothing waits afterwards", async () => {
    const f = fakeScenes();
    const t0 = Date.now();
    expect(await f.scenes.snapshot(scope, { width: 64, height: 64 }, 30)).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(f.scenes.requests.deliver({ id: (f.sent[0]!.data as { id: string }).id, png: "AAAA" })).toBe(false);
  });

  test("stopping ends a waiting request with no answer", async () => {
    const f = fakeScenes();
    const asked = f.scenes.snapshot(scope, { width: 64, height: 64 }, 5000);
    await Bun.sleep(0);
    f.scenes.stop();
    expect(await asked).toBeUndefined();
  });
});

describe("an export", () => {
  test("the panel's answer: written (with its size), refused with its words, or nobody answers", async () => {
    const f = fakeScenes();
    const orig = f.api.ui.send;
    let reply: Record<string, unknown> | undefined;
    f.api.ui.send = (e, d) => { orig(e, d); const id = (d as { id: string }).id; if (reply !== undefined) setTimeout(() => f.scenes.requests.deliver({ id, ...reply }), 0); };
    reply = { ok: true, bytes: 1234 };
    expect(await f.scenes.export(scope, "glb", "home/Mac/a.glb")).toEqual({ ok: true, bytes: 1234 });
    expect(f.sent.at(-1)).toMatchObject({ event: EVENT_EXPORT, data: { scope, format: "glb", path: "home/Mac/a.glb" } });
    reply = { ok: false, error: "no room on the disk" };
    expect(await f.scenes.export(scope, "glb", "home/Mac/a.glb")).toEqual({ ok: false, error: "no room on the disk" });
    reply = undefined;
    expect(await f.scenes.export(scope, "glb", "home/Mac/a.glb", 30)).toBeUndefined();
  });
});

describe("a model the panel loaded", () => {
  const info = (over: Record<string, unknown> = {}) => ({ scope: { session: "s1" }, path: "home/Mac/a.glb", bounds: { min: [0, 0, 0], max: [1, 2, 3] }, nodeNames: ["Body", "Head"], boneNames: ["hips"], triangles: 1200, ...over });

  test("the latest report per scope and path is kept, a scope never sees another's", () => {
    const { scenes } = fakeScenes();
    expect(scenes.noteModel(info())).toBe(true);
    expect(scenes.modelInfo({ session: "s1" }, "home/Mac/a.glb")).toMatchObject({ triangles: 1200, nodeNames: ["Body", "Head"], boneNames: ["hips"] });
    expect(scenes.noteModel(info({ triangles: 5 }))).toBe(true);
    expect(scenes.modelInfo({ session: "s1" }, "home/Mac/a.glb")!.triangles).toBe(5);
    expect(scenes.modelInfo({ session: "s2" }, "home/Mac/a.glb")).toBeUndefined();
    expect(scenes.modelInfo({ bot: "s1" }, "home/Mac/a.glb")).toBeUndefined();
    expect(scenes.modelInfo({ session: "s1" }, "home/Mac/b.glb")).toBeUndefined();
  });

  test("a report that names no scope or path is refused; lists and numbers are cleaned", () => {
    const { scenes } = fakeScenes();
    expect(scenes.noteModel(null)).toBe(false);
    expect(scenes.noteModel(info({ scope: {} }))).toBe(false);
    expect(scenes.noteModel(info({ path: "" }))).toBe(false);
    expect(scenes.noteModel(info({ nodeNames: ["a", 3, "b".repeat(500)], bounds: { min: [0, "x", 0], max: [1, 1, 1] }, triangles: -4, error: "bad file" }))).toBe(true);
    const got = scenes.modelInfo({ session: "s1" }, "home/Mac/a.glb")!;
    expect(got.nodeNames.map((n) => n.length)).toEqual([1, 160]);
    expect(got.bounds).toBeUndefined();
    expect(got.triangles).toBe(0);
    expect(got.error).toBe("bad file");
  });
});
