// The server end to end through the module's exports: the in-process transport, the caller's scope from the core's record
// of the call (a session's call and a bot's call), the panel's own edits seen by the bot's read.
import { afterEach, describe, expect, test } from "bun:test";
import * as host from "../host/index";
import { fakeApi, STORE_KEY } from "./host-fakes";

afterEach(async () => { await host.stop(); });

function transport() {
  const out: Record<string, any>[] = [];
  const waiting = new Map<number, (m: Record<string, any>) => void>();
  const t: any = {
    start: async () => {},
    close: async () => {},
    send: async (m: Record<string, any>) => { out.push(m); waiting.get(m.id)?.(m); },
  };
  let n = 0;
  const rpc = (method: string, params: unknown = {}) => new Promise<Record<string, any>>((resolve) => { const id = ++n; waiting.set(id, resolve); t.onmessage({ jsonrpc: "2.0", id, method, params }); });
  const call = async (name: string, args: unknown = {}) => {
    const r = (await rpc("tools/call", { name, arguments: args })).result;
    return { text: r.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n") as string, error: r.isError === true, content: r.content as any[] };
  };
  return { t, rpc, call };
}

async function up(caller: Parameters<typeof fakeApi>[0] = { caller: { sessionId: "sess:1/x", sessionKind: "coding" } }) {
  const f = fakeApi(caller);
  await host.start(f.api as never);
  const tr = transport();
  await host.mcp.scene(tr.t, f.api as never);
  return { ...f, ...tr };
}

describe("the server", () => {
  test("it answers initialize, ping and tools/list, and refuses an unknown tool or method", async () => {
    const s = await up();
    expect((await s.rpc("initialize", { protocolVersion: "2025-06-18" })).result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "scene" } });
    expect((await s.rpc("ping")).result).toEqual({});
    expect((await s.rpc("tools/list")).result.tools).toHaveLength(12);
    expect((await s.rpc("tools/call", { name: "nope" })).error.code).toBe(-32602);
    expect((await s.rpc("nope")).error.code).toBe(-32601);
  });

  test("a coding session's call keys the scene by its session; the store key is one the store accepts", async () => {
    const s = await up();
    expect((await s.call("scene_add", { kind: "box", name: "Table" })).text).toContain("n1");
    expect([...s.store.keys()].filter((k) => k !== "scene-touched")).toHaveLength(1);
    for (const k of s.store.keys()) expect(k).toMatch(STORE_KEY);
    expect((await host.ui.get({ session: "sess:1/x" })).doc.nodes).toHaveLength(1);
    expect((await host.ui.get({ bot: "sess:1/x" })).doc.nodes).toHaveLength(0);
    expect(host.scopeOfCaller({ sessionId: "s", sessionKind: "coding" })).toEqual({ session: "s" });
  });

  test("a bot's call keys the scene by its bot, whatever session it is in", async () => {
    const s = await up({ caller: { sessionId: "sess-9", sessionKind: "bot", bot: "bots/mia" } });
    await s.call("scene_add", { kind: "sphere" });
    expect((await host.ui.get({ bot: "bots/mia" })).doc.nodes).toHaveLength(1);
    expect((await host.ui.get({ session: "sess-9" })).doc.nodes).toHaveLength(0);
    expect(s.sent.at(-1)!.data.scope).toEqual({ bot: "bots/mia" });
  });

  test("the person's edit from the panel is seen by the bot's next read, and the bot's edit is announced to the panel", async () => {
    const s = await up();
    const r = await host.ui.apply({ session: "sess:1/x", op: { op: "add", name: "FromPanel", kind: { type: "group" } } });
    expect(r).toMatchObject({ ok: true });
    expect((await s.call("scene_read")).text).toContain('"FromPanel" group');
    s.sent.length = 0;
    await s.call("scene_rename", { ref: "FromPanel", name: "Renamed" });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ event: "scene-changed", data: { scope: { session: "sess:1/x" }, doc: { nodes: [{ name: "Renamed" }] } } });
  });

  test("a call whose caller can't be read says so and changes nothing", async () => {
    const s = await up({ caller: undefined });
    const r = await s.call("scene_add", { kind: "box" });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/can't tell which session/);
    expect([...s.store.keys()]).toEqual([]);
  });

  test("look goes to the open panel through the ui table", async () => {
    const s = await up();
    const orig = s.api.ui.send;
    s.api.ui.send = (e: string, d?: unknown) => { orig(e, d); if (e === "scene-snapshot") setTimeout(() => { const id = (d as { id: string }).id; host.ui.snapshotDone({ id, seq: 0, last: false, png: "iVBORw0K" }); host.ui.snapshotDone({ id, seq: 1, last: true, png: "GgoAAAAA" }); }, 0); };
    const look = await s.call("scene_look", { width: 64, height: 64 });
    expect(look.error).toBe(false);
    expect(look.content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAAA" });
  });

  test("a model the panel reports through the ui table shows in the read", async () => {
    const s = await up({ caller: { sessionId: "s1", sessionKind: "coding" } });
    expect(await host.addModel({ scope: { session: "s1" }, path: "home/Mac/m.glb" })).toMatchObject({ ok: true });
    host.ui.modelInfo({ scope: { session: "s1" }, path: "home/Mac/m.glb", bounds: { min: [0, 0, 0], max: [1, 1, 1] }, nodeNames: ["Root"], boneNames: ["hips"], triangles: 12 });
    expect((await s.call("scene_read")).text).toContain("nodes: Root; bones: hips");
  });
});

describe("the handlers the files plugin calls", () => {
  test("addModel puts a model node in the named scene, with the optional fields; a path that isn't a model, or a bad field, is refused", async () => {
    const f = fakeApi();
    await host.start(f.api as never);
    const r = await host.addModel({ scope: { bot: "bots/mia" }, path: "home/Mac/chair.glb", name: "Chair", position: [1, 0, 0], node: "Seat" });
    expect(r).toMatchObject({ ok: true, text: expect.stringContaining('"Chair" model "home/Mac/chair.glb" node "Seat"') });
    expect((await host.ui.get({ bot: "bots/mia" })).doc.nodes).toHaveLength(1);
    expect(await host.addModel({ scope: { bot: "bots/mia" }, path: "home/Mac/notes.txt" })).toMatchObject({ ok: false, error: expect.stringMatching(/takes glb, gltf, vrm/) });
    expect(await host.addModel({ scope: { bot: "bots/mia" }, path: "a.glb", position: [1] })).toMatchObject({ ok: false });
    await expect(host.addModel({ path: "a.glb" })).rejects.toThrow(/session or a bot/);
  });

  test("exportScene answers with the bytes the open panel sent, for the scene it names", async () => {
    const f = fakeApi();
    await host.start(f.api as never);
    await expect(host.exportScene({ scope: { session: "s1" }, format: "../x" })).rejects.toThrow(/name a format/);
    const orig = f.api.ui.send;
    f.api.ui.send = (e: string, d?: unknown) => {
      orig(e, d);
      if (e !== "scene-export") return;
      const id = (d as { id: string }).id;
      setTimeout(async () => {
        await host.ui.exportData({ id, path: "scene.glb", seq: 0, last: true, data: Buffer.from("glb!").toString("base64") });
        host.ui.exportDone({ id, ok: true, bytes: 4 });
      }, 0);
    };
    expect(Buffer.from(await host.exportScene({ scope: { session: "s1" }, format: "glb" })).toString()).toBe("glb!");
  });
});
