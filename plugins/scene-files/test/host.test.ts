import { describe, expect, test } from "bun:test";
import * as host from "../host/index";
import { exportBytes, FILE_TOOLS, NO_SCENE_PLUGIN, runFileTool, type Deps, type Entry } from "../host/tools";

const ENTRY: Entry = { pluginId: "scene", entryId: "scene" };
const streamOf = (...parts: string[]) => new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });

function setup(over: Partial<Deps> = {}, files: Record<string, string> = { "home/Mac/chair.glb": "file", "home/Mac/dir.glb": "dir" }) {
  const written: { path: string; text: string }[] = [];
  const added: Record<string, unknown>[] = [];
  const asked: unknown[] = [];
  const deps: Deps = {
    scopeOfCall: async () => ({ bot: "bots/mia" }),
    entry: async () => ENTRY,
    stat: async (p) => { if (p === "home/Mac/boom.glb") throw new Error("computer offline"); return files[p] === undefined ? null : { type: files[p]! }; },
    write: async (path, data) => void written.push({ path, text: Buffer.from(data).toString() }),
    addModel: async (_e, args) => { added.push(args); return { ok: true, text: "Added n1." }; },
    exportScene: async (_e, a) => { asked.push(a); return streamOf("glb", "!"); },
    ...over,
  };
  const run = async (name: string, args: unknown = {}) => {
    const r = await runFileTool(name, args, deps);
    return { text: r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"), error: r.isError === true };
  };
  return { run, written, added, asked };
}

describe("the tools", () => {
  test("the list: the two tools, closed schemas, none marked read-only", () => {
    expect(FILE_TOOLS.map((t) => t.name)).toEqual(["scene_add_model", "scene_export"]);
    for (const t of FILE_TOOLS) { expect(t.inputSchema.additionalProperties).toBe(false); expect(t.annotations.readOnlyHint).toBe(false); }
  });

  test("scene_add_model checks the file, then hands the scene plugin the path with the caller's scope", async () => {
    const t = setup();
    expect(await t.run("scene_add_model", { path: "home/Mac/chair.glb", name: "Chair", position: [0, 1, 0] })).toEqual({ text: "Added n1.", error: false });
    expect(t.added).toEqual([{ path: "home/Mac/chair.glb", name: "Chair", position: [0, 1, 0], scope: { bot: "bots/mia" } }]);
  });

  test("scene_add_model refusals: no path, a non-model, a missing file, a folder, an unreachable file, a stray argument, no scene plugin", async () => {
    const t = setup();
    expect((await t.run("scene_add_model", {})).text).toMatch(/needs a path/);
    expect((await t.run("scene_add_model", { path: "home/Mac/notes.txt" })).text).toMatch(/takes glb, gltf, vrm/);
    expect((await t.run("scene_add_model", { path: "home/Mac/none.glb" })).text).toMatch(/There is no file there/);
    expect((await t.run("scene_add_model", { path: "home/Mac/dir.glb" })).text).toMatch(/is a dir, not a file/);
    expect((await t.run("scene_add_model", { path: "home/Mac/boom.glb" })).text).toMatch(/computer offline/);
    expect((await t.run("scene_add_model", { path: "home/Mac/chair.glb", bogus: 1 })).text).toMatch(/no bogus argument/);
    expect(t.added).toEqual([]);
    const none = setup({ entry: async () => undefined });
    expect(await none.run("scene_add_model", { path: "home/Mac/chair.glb" })).toEqual({ text: NO_SCENE_PLUGIN, error: true });
    const refused = setup({ addModel: async () => ({ ok: false, error: "the scene is full" }) });
    expect(await refused.run("scene_add_model", { path: "home/Mac/chair.glb" })).toEqual({ text: "the scene is full", error: true });
  });

  test("scene_export takes the format from the extension, asks for the caller's scene and writes it as the call", async () => {
    const t = setup();
    expect((await t.run("scene_export", { path: "home/Mac/out/scene.GLB" })).text).toBe("Wrote the scene to home/Mac/out/scene.GLB as glb (4 bytes).");
    expect(t.asked).toEqual([{ scope: { bot: "bots/mia" }, format: "glb" }]);
    expect(t.written).toEqual([{ path: "home/Mac/out/scene.GLB", text: "glb!" }]);
    expect((await t.run("scene_export", { path: "home/Mac/out.vrm" })).text).toMatch(/not vrm/);
    expect((await t.run("scene_export", { path: "home/Mac/out" })).text).toMatch(/name the file like scene.glb/);
  });

  test("scene_export: the panel's refusal, a write that fails and no scene plugin are sentences, and nothing is written", async () => {
    const closed = setup({ exportScene: async () => { throw new Error("Open the 3D panel to let me export: nothing answered, so no file was written."); } });
    expect(await closed.run("scene_export", { path: "home/Mac/a.obj" })).toMatchObject({ error: true, text: expect.stringMatching(/^Open the 3D panel/) });
    expect(closed.written).toEqual([]);
    const full = setup({ write: async () => { throw new Error("disk full"); } });
    expect((await full.run("scene_export", { path: "home/Mac/a.stl" })).text).toMatch(/could not be written: disk full/);
    expect((await setup({ entry: async () => undefined }).run("scene_export", { path: "home/Mac/a.stl" })).text).toBe(NO_SCENE_PLUGIN);
  });

  test("a call whose caller can't be told changes nothing", async () => {
    const t = setup({ scopeOfCall: async () => { throw new Error("can't tell whose call this is"); } });
    expect(await t.run("scene_export", { path: "home/Mac/a.glb" })).toMatchObject({ error: true, text: expect.stringContaining("can't tell") });
    expect(t.written).toEqual([]);
    expect((await t.run("nope")).text).toMatch(/unknown tool/);
  });

  test("a scene past the size limit is cut off", async () => {
    const big = { entry: async () => ENTRY, exportScene: async () => new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(64 * 1024 * 1024)); } }) };
    await expect(exportBytes(big, { session: "s" }, "glb")).rejects.toThrow(/more than 256 MB/);
  });
});

describe("the handlers", () => {
  const ctx = (readBytes: (p: string, o?: { offset?: number; length?: number }) => Promise<Uint8Array>) => ({ api: { files: { readBytes } } }) as never;
  const collect = async (g: AsyncIterable<Uint8Array>) => { const out: Uint8Array[] = []; for await (const p of g) out.push(p); return out; };

  test("read streams the file a piece at a time from the offset, and stops at a short piece or the length", async () => {
    const calls: unknown[] = [];
    const file = new Uint8Array(2_500_000).map((_, i) => i % 251);
    const read = async (_p: string, o?: { offset?: number; length?: number }) => { calls.push(o); return file.slice(o?.offset ?? 0, (o?.offset ?? 0) + (o?.length ?? 0)); };
    const all = await collect(host.read({ path: "home/Mac/a.glb", offset: 0, length: 3_000_000 }, ctx(read)));
    expect(all.reduce((n, p) => n + p.length, 0)).toBe(2_500_000);
    expect(calls).toEqual([{ offset: 0, length: 1048576 }, { offset: 1048576, length: 1048576 }, { offset: 2097152, length: 902848 }]);
    const part = await collect(host.read({ path: "grant:x", offset: 10, length: 5 }, ctx(read)));
    expect(part).toHaveLength(1);
    expect(part[0]!.length).toBe(5);
    await expect(collect(host.read({}, ctx(read)))).rejects.toThrow(/name a file/);
  });

  test("a failed read ends the stream with the reason", async () => {
    await expect(collect(host.read({ path: "home/Mac/none.glb" }, ctx(async () => { throw new Error("not found"); })))).rejects.toThrow(/not found/);
  });

  test("a scene of 20 MB is saved whole, in pieces the engine carries; one that fails half way leaves the old file", async () => {
    const files = new Map<string, Uint8Array>([["grant:old", new Uint8Array([1, 2, 3])]]), open = new Map<string, { path: string; parts: Uint8Array[] }>();
    let failAt = Infinity;
    const api = {
      files: {
        write: async (_p: string, d: Uint8Array) => { if (d.length > 16 * 1024 * 1024) throw new Error("files.write is past what the link carries"); },
        writeBegin: async (path: string) => { open.set("h", { path, parts: [] }); return { handle: "h" }; },
        writePiece: async (h: string, d: Uint8Array, offset: number) => { if (offset >= failAt) throw new Error("no space left on the disk"); open.get(h)!.parts.push(d.slice()); return { written: offset + d.length }; },
        writeEnd: async (h: string, o: { commit: boolean }) => { const w = open.get(h)!; open.delete(h); if (o.commit) files.set(w.path, new Uint8Array(Buffer.concat(w.parts))); },
      },
      points: {
        entries: async () => [ENTRY],
        stream: async () => new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new Uint8Array(1_000_000).fill(i)); c.close(); } }),
      },
    };
    await host.start(api as never);
    try {
      expect(await host.ui.save({ scope: { session: "s" }, token: "grant:new", format: "glb" })).toEqual({ ok: true, bytes: 20_000_000 });
      expect(files.get("grant:new")!.length).toBe(20_000_000);
      expect(files.get("grant:new")![19_999_999]).toBe(19);
      failAt = 5_000_000;
      expect(await host.ui.save({ scope: { session: "s" }, token: "grant:old", format: "glb" })).toEqual({ ok: false, error: "no space left on the disk" });
      expect([...files.get("grant:old")!]).toEqual([1, 2, 3]);
      expect(open.size).toBe(0);
    } finally {
      await host.stop();
    }
  });

  test("save refuses what isn't a scene, a saved-file token and an export format", async () => {
    expect(await host.ui.save({ scope: { session: "s" }, token: "grant:x", format: "glb" })).toEqual({ ok: false, error: "the 3D files plugin is not running" });
  });
});
