// The bot's mesh tools: they resolve the node, ask the open panel and report its answer; no panel is said plainly.
import { describe, expect, test } from "bun:test";
import { EVENT_MESH_OP, type Scope } from "../shared/contract";
import { MESH_TOOLS, NO_PANEL_EDIT, askMeshOp, runMeshTool, type MeshDeps } from "../host/mesh-tools";
import { Requests } from "../host/requests";
import { runSceneTool, SCENE_TOOLS, type ToolDeps } from "../host/tools";
import { fakeScenes } from "./host-fakes";

const scope: Scope = { session: "s1" };

function setup(given: Awaited<ReturnType<MeshDeps["meshOp"]>> | null = { ok: true, note: "Simplified 1 part from 800 to 400 triangles." }) {
  const answer = given ?? undefined;
  const f = fakeScenes();
  const asked: unknown[] = [];
  const deps: ToolDeps = {
    scopeOfCall: async () => scope,
    read: (s) => f.scenes.read(s),
    apply: (s, op) => f.scenes.apply(s, op),
    modelInfo: () => undefined,
    snapshot: async () => undefined,
    meshOp: async (_s, op) => { asked.push(op); return answer; },
  };
  const run = async (name: string, args: unknown) => {
    const r = await runSceneTool(name, args, deps);
    return { text: r.content.map((c) => (c.type === "text" ? c.text : `<${c.type}>`)).join("\n"), error: r.isError === true };
  };
  return { ...f, run, asked, deps };
}

describe("the tools", () => {
  test("two tools, closed schemas, not read-only, served with the scene server's", () => {
    expect(MESH_TOOLS.map((t) => t.name)).toEqual(["scene_decimate", "scene_paint"]);
    for (const t of MESH_TOOLS) {
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.annotations.readOnlyHint).toBe(false);
      expect(SCENE_TOOLS).toContain(t);
    }
  });

  test("decimate resolves the node by name and asks the panel with its id", async () => {
    const t = setup();
    await t.run("scene_add", { kind: "sphere", name: "Ball" });
    const r = await t.run("scene_decimate", { node: "Ball", ratio: 0.5 });
    expect(r).toEqual({ error: false, text: 'n1 "Ball": Simplified 1 part from 800 to 400 triangles.' });
    expect(t.asked).toEqual([{ op: "decimate", node: "n1", ratio: 0.5 }]);
  });

  test("paint asks the panel with the colour", async () => {
    const t = setup({ ok: true, note: "Painted 1 part #ff0000." });
    await t.run("scene_add", { kind: "box" });
    expect((await t.run("scene_paint", { node: "n1", color: "#ff0000" })).text).toContain("Painted 1 part #ff0000.");
    expect(t.asked).toEqual([{ op: "paint", node: "n1", color: "#ff0000" }]);
  });

  test("no panel open: the honest sentence, and nothing was changed", async () => {
    const t = setup(null);
    await t.run("scene_add", { kind: "box" });
    expect(await t.run("scene_decimate", { node: "n1", ratio: 0.5 })).toEqual({ error: true, text: NO_PANEL_EDIT });
    expect(NO_PANEL_EDIT).toContain("Open the 3D panel to let me edit a mesh");
  });

  test("the panel's own refusal reaches the bot", async () => {
    const t = setup({ ok: false, error: "nothing was simplified: Hair (skinned (rigged))" });
    await t.run("scene_add", { kind: "box" });
    const r = await t.run("scene_decimate", { node: "n1", ratio: 0.5 });
    expect(r.error).toBe(true);
    expect(r.text).toBe("The panel couldn't do it: nothing was simplified: Hair (skinned (rigged)).");
  });

  test("refusals that say what to change: no node, two nodes, a group, a bad ratio, a bad colour, an extra argument", async () => {
    const t = setup();
    await t.run("scene_add", { kind: "group", name: "G" });
    await t.run("scene_add", { kind: "box", name: "B" });
    await t.run("scene_add", { kind: "box", name: "B" });
    expect((await t.run("scene_decimate", { node: "zzz", ratio: 0.5 })).text).toBe('no node "zzz" in the scene.');
    expect((await t.run("scene_decimate", { node: "B", ratio: 0.5 })).text).toMatch(/2 nodes are named "B" \(n2, n3\): use an id/);
    expect((await t.run("scene_decimate", { node: "G", ratio: 0.5 })).text).toMatch(/n1 is a group/);
    expect((await t.run("scene_decimate", { node: "n2", ratio: 1.5 })).text).toMatch(/share of triangles to keep, from 0.02 to 0.98/);
    expect((await t.run("scene_paint", { node: "n2", color: "red" })).text).toMatch(/a colour is #rrggbb/);
    expect((await t.run("scene_paint", { node: "n2", color: "#ff0000", extra: 1 })).text).toMatch(/it has no extra argument/);
    expect(t.asked).toEqual([]);
  });

  test("a build without the panel seam refuses plainly", async () => {
    const t = setup();
    const { meshOp: _drop, ...bare } = t.deps;
    const r = await runSceneTool("scene_paint", { node: "n1", color: "#ff0000" }, bare as ToolDeps);
    expect(r.isError).toBe(true);
  });
});

describe("asking the panel", () => {
  test("the request goes out with an id and its answer settles it", async () => {
    const requests = new Requests();
    const sent: { event: string; data: any }[] = [];
    const api = { ui: { send: (event: string, data?: unknown) => { sent.push({ event, data }); } } };
    const p = askMeshOp(requests, api, scope, { op: "paint", node: "n1", color: "#00ff00" }, 2_000);
    expect(sent[0]!.event).toBe(EVENT_MESH_OP);
    expect(sent[0]!.data).toMatchObject({ scope, op: "paint", node: "n1", color: "#00ff00" });
    expect(requests.deliver({ id: sent[0]!.data.id, ok: true, note: "Painted." })).toBe(true);
    expect(await p).toEqual({ ok: true, note: "Painted." });
  });

  test("a failure answer and no answer", async () => {
    const requests = new Requests();
    const sent: { data: any }[] = [];
    const api = { ui: { send: (_e: string, data?: unknown) => { sent.push({ data }); } } };
    const p = askMeshOp(requests, api, scope, { op: "decimate", node: "n1", ratio: 0.5 }, 2_000);
    requests.deliver({ id: sent[0]!.data.id, ok: false, error: "no mesh" });
    expect(await p).toEqual({ ok: false, error: "no mesh" });
    expect(await askMeshOp(requests, api, scope, { op: "decimate", node: "n1", ratio: 0.5 }, 20)).toBeUndefined();
  });
});

describe("runMeshTool is not tied to the scene server", () => {
  test("it reads the scene through its own seam", async () => {
    const f = fakeScenes();
    await f.scenes.apply(scope, { op: "add", kind: { type: "primitive", shape: "box" } });
    const r = await runMeshTool("scene_paint", { node: "n1", color: "#112233" }, scope, { read: (s) => f.scenes.read(s), meshOp: async () => ({ ok: true, note: "ok" }) });
    expect(r.isError).toBeUndefined();
  });
});
