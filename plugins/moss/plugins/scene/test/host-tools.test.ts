// The `scene` tools, run on a real Scenes over a fake store: each tool's happy path and its refusals.
import { describe, expect, test } from "bun:test";
import { IMAGE_MAX_CHARS, NO_PANEL_EXPORT, NO_PANEL_LOOK, runSceneTool, SCENE_TOOLS, type ToolDeps } from "../host/tools";
import type { Scope } from "../shared/contract";
import { fakeScenes, pngBase64 } from "./host-fakes";

function setup(over: Partial<ToolDeps> = {}, files: Record<string, string> = { "home/Mac/chair.glb": "file", "home/Mac/dir.glb": "dir" }) {
  const f = fakeScenes({ files });
  const scope: Scope = { session: "s1" };
  const deps: ToolDeps = {
    scopeOfCall: async () => scope,
    read: (s) => f.scenes.read(s),
    apply: (s, op) => f.scenes.apply(s, op),
    modelInfo: (s, p) => f.scenes.modelInfo(s, p),
    stat: async (p) => (files[p] === undefined ? null : { type: files[p]! }),
    snapshot: async () => ({ png: pngBase64(40) }),
    export: async () => ({ ok: true, bytes: 10 }),
    ...over,
  };
  const run = async (name: string, args: unknown = {}) => {
    const r = await runSceneTool(name, args, deps);
    return { text: r.content.map((c) => (c.type === "text" ? c.text : `<${c.type}>`)).join("\n"), error: r.isError === true, content: r.content };
  };
  return { ...f, scope, run };
}

describe("the tool list", () => {
  test("snake_case names, only the reads marked read-only, every schema closed", () => {
    expect(SCENE_TOOLS.map((t) => t.name)).toEqual(["scene_read", "scene_add", "scene_transform", "scene_rename", "scene_reparent", "scene_set_visible", "scene_set_material", "scene_remove", "scene_clear", "scene_look", "scene_export"]);
    expect(SCENE_TOOLS.filter((t) => t.annotations.readOnlyHint).map((t) => t.name)).toEqual(["scene_read", "scene_look"]);
    for (const t of SCENE_TOOLS) expect(t.inputSchema.additionalProperties).toBe(false);
  });
});

describe("editing", () => {
  test("add a shape, a group and a model; read shows the tree with the model's report once the panel gave it", async () => {
    const t = setup();
    expect(await t.run("scene_add", { kind: "box", name: "Table", params: { width: 2, height: 0.1, depth: 1 }, position: [0, 1, 0] })).toMatchObject({ error: false, text: expect.stringContaining('n1 "Table" box width=2 height=0.1 depth=1, at [0, 1, 0]') });
    expect((await t.run("scene_add", { kind: "group", name: "Room" })).text).toContain("n2");
    expect((await t.run("scene_add", { kind: "sphere", parent: "Room", scale: 2 })).text).toContain("scale [2, 2, 2]");
    expect((await t.run("scene_add", { kind: "model", path: "home/Mac/chair.glb", name: "Chair" })).error).toBe(false);
    let read = (await t.run("scene_read")).text;
    expect(read).toContain("Scene rev 4: 4 nodes");
    expect(read).toContain("  - n3 \"sphere\"");
    expect(read).toContain("not loaded in the panel yet");
    t.scenes.noteModel({ scope: t.scope, path: "home/Mac/chair.glb", bounds: { min: [0, 0, 0], max: [1, 2, 1] }, nodeNames: ["Seat", "Leg"], boneNames: [], triangles: 800 });
    read = (await t.run("scene_read")).text;
    expect(read).toContain("size [1, 2, 1] m), 800 triangles; nodes: Seat, Leg; bones: none");
    t.scenes.noteModel({ scope: t.scope, path: "home/Mac/chair.glb", nodeNames: ["Seat"], boneNames: [], triangles: 3 });
    expect((await t.run("scene_read")).text).toContain("loaded: size unknown, 3 triangles; nodes: Seat");
    t.scenes.noteModel({ scope: t.scope, path: "home/Mac/chair.glb", nodeNames: [], boneNames: [], triangles: 0, error: "bad glTF" });
    expect((await t.run("scene_read")).text).toContain("the panel could not load it: bad glTF");
  });

  test("add refusals: bad kind data, missing, wrong or non-file models, a parent that isn't there", async () => {
    const t = setup({ stat: async (p) => { if (p === "home/Mac/boom.glb") throw new Error("computer offline"); return t0(p); } });
    const t0 = (p: string) => (p === "home/Mac/chair.glb" ? { type: "file" } : p === "home/Mac/dir.glb" ? { type: "dir" } : null);
    expect((await t.run("scene_add", { kind: "cube" })).error).toBe(true);
    expect((await t.run("scene_add", { kind: "model" })).text).toMatch(/needs a path/);
    expect((await t.run("scene_add", { kind: "box", path: "a.glb" })).text).toMatch(/for kind "model" only/);
    expect((await t.run("scene_add", { kind: "group", params: { width: 1 } })).text).toMatch(/takes no params/);
    expect((await t.run("scene_add", { kind: "box", params: { radius: 1 } })).text).toMatch(/no parameter "radius"/);
    expect((await t.run("scene_add", { kind: "model", path: "home/Mac/notes.txt" })).text).toMatch(/takes glb, gltf, vrm/);
    expect((await t.run("scene_add", { kind: "model", path: "home/Mac/none.glb" })).text).toMatch(/There is no file there/);
    expect((await t.run("scene_add", { kind: "model", path: "home/Mac/dir.glb" })).text).toMatch(/is a dir, not a file/);
    expect((await t.run("scene_add", { kind: "model", path: "home/Mac/boom.glb" })).text).toMatch(/computer offline/);
    expect((await t.run("scene_add", { kind: "box", parent: "ghost" })).text).toMatch(/no node "ghost"/);
    expect((await t.run("scene_add", { kind: "box", bogus: 1 })).text).toMatch(/no bogus argument/);
    expect((await t.run("scene_add", { kind: "box", position: [1, 2] })).error).toBe(true);
    expect((await t.run("scene_read")).text).toContain("0 nodes");
  });

  test("transform absolute and relative, rename, reparent (and its cycle refusal), visibility, material, remove, clear", async () => {
    const t = setup();
    await t.run("scene_add", { kind: "box", name: "A" });
    await t.run("scene_add", { kind: "box", name: "B", parent: "A" });
    expect((await t.run("scene_transform", { ref: "A", position: [1, 0, 0], rotation: [0, 90, 0] })).text).toContain("at [1, 0, 0], rot [0, 90, 0]");
    expect((await t.run("scene_transform", { ref: "A", mode: "relative", position: [1, 0, 0], rotation: [0, 90, 0], scale: 2 })).text).toContain("at [2, 0, 0], rot [0, 180, 0], scale [2, 2, 2]");
    expect((await t.run("scene_transform", { ref: "A" })).text).toMatch(/needs a position/);
    expect((await t.run("scene_transform", { ref: "A", scale: 0 })).error).toBe(true);
    expect((await t.run("scene_rename", { ref: "A", name: "Base" })).text).toContain('Renamed n1 to "Base"');
    expect((await t.run("scene_reparent", { ref: "Base", parent: "B" })).text).toMatch(/can't go under/);
    expect((await t.run("scene_reparent", { ref: "B", parent: null })).text).toContain("to the top level");
    expect((await t.run("scene_set_visible", { ref: "B", visible: false })).text).toContain("n2 is hidden");
    expect((await t.run("scene_set_material", { ref: "B", color: "#ff0000", roughness: 0.4 })).text).toContain('"color":"#ff0000"');
    expect((await t.run("scene_set_material", { ref: "B", color: null })).text).toContain('"roughness":0.4');
    expect((await t.run("scene_set_material", { ref: "B", color: "red" })).error).toBe(true);
    expect((await t.run("scene_set_material", { ref: "B" })).text).toMatch(/Say what to change/);
    expect((await t.run("scene_set_material", { ref: "B", reset: true, color: "#000000" })).text).toMatch(/don't combine/);
    expect((await t.run("scene_set_material", { ref: "B", reset: true })).text).toContain('"default"');
    expect((await t.run("scene_remove", { ref: "Base" })).text).toContain("Removed n1");
    expect((await t.run("scene_remove", { ref: "Base" })).text).toMatch(/no node "Base"/);
    await t.run("scene_add", { kind: "box", name: "dup" });
    await t.run("scene_add", { kind: "box", name: "dup" });
    expect((await t.run("scene_remove", { ref: "dup" })).text).toMatch(/2 nodes are named "dup"/);
    expect((await t.run("scene_clear")).text).toMatch(/Cleared the scene \(removed 3 nodes\)/);
    expect((await t.run("scene_read")).text).toContain("(empty");
  });

  test("a scene at its own limit says so and what to do", async () => {
    const t = setup();
    let last = "";
    for (let i = 0; i < 205; i++) {
      const r = await t.run("scene_add", { kind: "box", name: "x".repeat(80) });
      if (r.error) { last = r.text; break; }
    }
    expect(last).toMatch(/the scene is (too big|full)/);
    expect(last).toMatch(/Remove nodes you no longer need/);
  });

  test("a call whose caller can't be told changes nothing and says why", async () => {
    const t = setup({ scopeOfCall: async () => { throw new Error("The 3D tools can't tell whose call this is"); } });
    expect(await t.run("scene_add", { kind: "box" })).toMatchObject({ error: true, text: expect.stringContaining("can't tell whose call") });
    expect(t.store.size).toBe(0);
    expect((await t.run("scene_nope")).text).toMatch(/unknown tool/);
  });

  test("edits are announced to the panel and the scene belongs to the call's scope", async () => {
    const t = setup();
    await t.run("scene_add", { kind: "box" });
    expect(t.sent.map((s) => s.event)).toEqual(["scene-changed"]);
    expect(t.sent[0]!.data.scope).toEqual({ session: "s1" });
  });
});

describe("look and export", () => {
  test("look gives a text and a PNG; the size and a framed node reach the panel", async () => {
    const seen: unknown[] = [];
    const t = setup({ snapshot: async (_s, o) => { seen.push(o); return { png: pngBase64(40) }; } });
    await t.run("scene_add", { kind: "box", name: "Table" });
    const r = await t.run("scene_look", { width: 320, height: 200, focus: "Table" });
    expect(r.content.map((c) => c.type)).toEqual(["text", "image"]);
    expect(r.content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: pngBase64(40) });
    expect(seen[0]).toEqual({ width: 320, height: 200, focus: "n1" });
    await t.run("scene_look");
    expect(seen[1]).toEqual({ width: 768, height: 512 });
  });

  test("look refusals: no panel (the sentence), a node that isn't there, a picture too big to show, the panel's error, a size out of range", async () => {
    let answer: Awaited<ReturnType<ToolDeps["snapshot"]>> = undefined;
    const t = setup({ snapshot: async () => answer });
    expect(await t.run("scene_look")).toMatchObject({ error: true, text: NO_PANEL_LOOK });
    expect(NO_PANEL_LOOK).toMatch(/^Open the 3D panel to let me look/);
    expect((await t.run("scene_look", { focus: "ghost" })).text).toMatch(/no node "ghost"/);
    answer = { png: "A".repeat(IMAGE_MAX_CHARS + 4) };
    expect((await t.run("scene_look")).text).toMatch(/too big to show.*smaller width and height/);
    answer = { error: "no GPU" };
    expect((await t.run("scene_look")).text).toBe("The panel couldn't draw the scene: no GPU.");
    expect((await t.run("scene_look", { width: 5000 })).error).toBe(true);
  });

  test("export takes the format from the file's extension; refusals and no panel", async () => {
    const calls: unknown[] = [];
    let answer: Awaited<ReturnType<ToolDeps["export"]>> = { ok: true, bytes: 42 };
    const t = setup({ export: async (_s, f, p) => { calls.push([f, p]); return answer; } });
    expect((await t.run("scene_export", { path: "home/Mac/out/scene.GLB" })).text).toBe("Wrote the scene to home/Mac/out/scene.GLB as glb (42 bytes).");
    expect(calls).toEqual([["glb", "home/Mac/out/scene.GLB"]]);
    expect((await t.run("scene_export", { path: "home/Mac/out.vrm" })).text).toMatch(/not vrm/);
    expect((await t.run("scene_export", { path: "home/Mac/out" })).text).toMatch(/name the file like scene.glb/);
    answer = { ok: false, error: "disk full" };
    expect((await t.run("scene_export", { path: "home/Mac/a.stl" })).text).toBe("The panel couldn't write it: disk full.");
    answer = undefined;
    expect(await t.run("scene_export", { path: "home/Mac/a.obj" })).toMatchObject({ error: true, text: NO_PANEL_EXPORT });
  });
});
