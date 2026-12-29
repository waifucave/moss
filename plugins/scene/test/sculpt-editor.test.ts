// The mesh editor on real three.js objects with no renderer: sculpt strokes, undo and redo across sculpt, simplify and paint,
// the refusals, the node-level steps the bot's tools share, and the saved file.
import { describe, expect, test } from "bun:test";
import { BoxGeometry, Float32BufferAttribute, Group, IcosahedronGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, SkinnedMesh, Vector3 } from "three";
import { MeshEditor, TOOLS, type EditorHooks } from "../client/sculpt/editor";
import { Editors } from "../client/sculpt/editors";
import { partsOf } from "../client/sculpt/parts";
import { exportNodeAlone } from "../client/sculpt/save";
import { SceneGraph, applyMaterial } from "../client/graph";
import { DOC_VERSION } from "../shared/doc";
import { applyOp } from "../shared/ops";

const hooks = (): EditorHooks & { changes: number; states: number } => {
  const h = { changes: 0, states: 0, changed() { h.changes++; }, state() { h.states++; } };
  return h;
};
const ball = (detail = 12) => {
  const g = new IcosahedronGeometry(1, detail);
  g.deleteAttribute("uv"); // a mesh with texture coordinates is told they are dropped: that has its own row
  return new Mesh(g, new MeshStandardMaterial({ color: 0x336699 }));
};
const camera = () => new PerspectiveCamera();
const front = new Vector3(0, 0, 4), forward = new Vector3(0, 0, -1);
const zOfFront = (m: Mesh): number => {
  const p = m.geometry.getAttribute("position");
  let top = -Infinity;
  for (let i = 0; i < p.count; i++) top = Math.max(top, p.getZ(i));
  return top;
};
const paintFillForTest = (g: IcosahedronGeometry) => { const n = g.getAttribute("position").count; g.setAttribute("color", new Float32BufferAttribute(new Float32Array(n * 3).fill(0.5), 3)); };
const el = () => document.createElement("canvas");

describe("sculpting", () => {
  test("a stamp moves the surface; undo puts it back and redo does it again", () => {
    const mesh = ball(), h = hooks();
    const e = new MeshEditor(mesh, camera(), h);
    expect(e.sculpt(el())).toBeUndefined();
    expect(e.sculpting).toBe(true);
    const before = zOfFront(mesh);
    e.set("detail", 0);
    expect(e.stamp(front, forward, 0.4)).toBe(true);
    e.endStamps();
    const after = zOfFront(mesh);
    expect(after).not.toBeCloseTo(before, 3);
    expect(e.dirty).toBe(true);
    expect(e.canUndo).toBe(true);
    expect(h.changes).toBeGreaterThan(0);
    expect(e.undo()).toBe(true);
    expect(zOfFront(mesh)).toBeCloseTo(before, 4);
    expect(e.canRedo).toBe(true);
    expect(e.redo()).toBe(true);
    expect(zOfFront(mesh)).toBeCloseTo(after, 4);
    e.dispose();
  });

  test("each stroke is one undo step, and a stroke that missed the mesh is none", () => {
    const mesh = ball(), e = new MeshEditor(mesh, camera(), hooks());
    e.sculpt(el());
    e.set("detail", 0);
    for (let i = 0; i < 3; i++) { e.stamp(front, forward, 0.3); e.endStamps(); }
    expect(e.stamp(new Vector3(50, 50, 4), forward, 0.3)).toBe(false);
    let undone = 0;
    while (e.undo()) undone++;
    expect(undone).toBe(3);
    e.dispose();
  });

  test("the brush picker has the nine tools of the sculptor, and a tool's own size and strength come with it", () => {
    expect(TOOLS).toHaveLength(9);
    const e = new MeshEditor(ball(4), camera(), hooks());
    e.sculpt(el());
    e.set("tool", "drag");
    expect(e.settings.tool).toBe("drag");
    expect(e.settings.size).toBe(150); // the drag brush's own default
    e.set("size", 80);
    e.set("tool", "clay");
    e.set("tool", "drag");
    expect(e.settings.size).toBe(80); // remembered per tool
    e.dispose();
  });

  test("a mesh with colours or texture coordinates is told they are dropped; one undo of the first stroke gets them back", () => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1, 8, 8, 8), new MeshStandardMaterial());
    const e = new MeshEditor(mesh, camera(), hooks());
    expect(e.sculpt(el())).toMatch(/colours and texture coordinates are dropped/);
    expect(mesh.geometry.getAttribute("uv")).toBeUndefined();
    e.set("detail", 0);
    expect(e.stamp(front, forward, 0.3)).toBe(true);
    e.endStamps();
    e.stopSculpt();
    expect(e.undo()).toBe(true); // one undo, not two
    expect(mesh.geometry.getAttribute("uv")).toBeDefined();
    expect(e.undo()).toBe(false);
    e.dispose();
  });

  test("sculpting and stopping with no stroke leaves the mesh as it was, uv included, and nothing to undo", () => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1, 4, 4, 4), new MeshStandardMaterial());
    const source = mesh.geometry;
    const e = new MeshEditor(mesh, camera(), hooks());
    e.sculpt(el());
    e.stopSculpt();
    expect(mesh.geometry).toBe(source);
    expect(mesh.geometry.getAttribute("uv")).toBeDefined();
    expect(e.canUndo).toBe(false);
    e.dispose();
  });

  test("the material draws vertex colours exactly when the mesh has a colour attribute: sculpted, stopped, undone, redone", () => {
    const shared = new MeshStandardMaterial();
    const mesh = new Mesh(new IcosahedronGeometry(1, 12), shared);
    mesh.geometry.deleteAttribute("uv");
    const e = new MeshEditor(mesh, camera(), hooks());
    const agrees = () => (mesh.material as MeshStandardMaterial).vertexColors === (mesh.geometry.getAttribute("color") !== undefined);
    e.fill("#ff0000");
    expect(mesh.geometry.getAttribute("color")).toBeDefined();
    expect((mesh.material as MeshStandardMaterial).vertexColors).toBe(true);
    expect(e.sculpt(el())).toMatch(/dropped/);
    expect(mesh.geometry.getAttribute("color")).toBeUndefined();
    expect(agrees()).toBe(true);
    expect((mesh.material as MeshStandardMaterial).vertexColors).toBe(false); // not black
    e.set("detail", 0);
    e.stamp(front, forward, 0.3);
    e.endStamps();
    e.stopSculpt();
    expect(agrees()).toBe(true);
    expect(e.undo()).toBe(true); // the sculpt step: the painted geometry is back
    expect(mesh.geometry.getAttribute("color")).toBeDefined();
    expect(agrees()).toBe(true);
    expect((mesh.material as MeshStandardMaterial).vertexColors).toBe(true);
    expect(e.redo()).toBe(true);
    expect(agrees()).toBe(true);
    expect(shared.vertexColors).toBe(false); // the shared material was never touched
    e.dispose();
  });

  test("a glb's COLOR_0 material: sculpt, then a colour override and its reset, keep the flag in step with the attribute", () => {
    for (const overrideFirst of [false, true]) {
      const glbMaterial = new MeshStandardMaterial({ vertexColors: true });
      const g = new IcosahedronGeometry(1, 8);
      g.deleteAttribute("uv");
      paintFillForTest(g);
      const mesh = new Mesh(g, glbMaterial);
      const flag = () => (mesh.material as MeshStandardMaterial).vertexColors;
      const agrees = () => flag() === (mesh.geometry.getAttribute("color") !== undefined);
      if (overrideFirst) applyMaterial(mesh, { color: "#ff0000" });
      const e = new MeshEditor(mesh, camera(), hooks());
      e.sculpt(el());
      expect(mesh.geometry.getAttribute("color")).toBeUndefined();
      expect(agrees()).toBe(true);
      applyMaterial(mesh, { color: "#00ff00" }); // an override made now starts from the original
      expect(agrees()).toBe(true);
      applyMaterial(mesh, undefined); // and its reset puts the original back
      expect(agrees()).toBe(true);
      expect((mesh.userData.originalMaterial as MeshStandardMaterial | undefined)?.vertexColors ?? false).toBe(false);
      expect(glbMaterial.vertexColors).toBe(true); // the glb's own material, shared with its other clones, is untouched
      e.dispose();
    }
  });

  test("a paint-all while sculpting stops the sculptor, keeps the colours and tells the panel to move to Paint", () => {
    const h = hooks() as ReturnType<typeof hooks> & { left: number; leftSculpt(): void };
    h.left = 0;
    h.leftSculpt = () => { h.left++; };
    const mesh = new Mesh(new IcosahedronGeometry(1, 8), new MeshStandardMaterial());
    mesh.geometry.deleteAttribute("uv");
    const e = new MeshEditor(mesh, camera(), h);
    e.sculpt(el());
    expect(e.sculpting).toBe(true);
    e.fill("#00ff00");
    expect(e.sculpting).toBe(false);
    expect(h.left).toBe(1);
    expect(mesh.geometry.getAttribute("color")).toBeDefined();
    expect((mesh.material as MeshStandardMaterial).vertexColors).toBe(true);
    e.fill("#0000ff"); // not sculpting now: no second notice
    expect(h.left).toBe(1);
    e.dispose();
  });

  test("a rigged, a multi-material and an unevenly scaled mesh are refused in a sentence", () => {
    const rigged = new MeshEditor(new SkinnedMesh(new BoxGeometry(), new MeshStandardMaterial()), camera(), hooks(), undefined, "Hair");
    expect(() => rigged.sculpt(el())).toThrow(/Hair is skinned/);
    const multi = new MeshEditor(new Mesh(new BoxGeometry(), [new MeshStandardMaterial(), new MeshStandardMaterial()]), camera(), hooks());
    expect(() => multi.sculpt(el())).toThrow(/more than one material/);
    const uneven = ball(2);
    uneven.scale.set(1, 3, 1);
    expect(() => new MeshEditor(uneven, camera(), hooks()).sculpt(el())).toThrow(/scaled unevenly/);
  });

  test("stopping hands the mesh a compact geometry of just its surface", () => {
    const mesh = ball(), e = new MeshEditor(mesh, camera(), hooks());
    e.sculpt(el());
    e.set("detail", 0);
    e.stamp(front, forward, 0.3);
    e.stopSculpt();
    expect(e.sculpting).toBe(false);
    const g = mesh.geometry;
    expect(g.index!.count / 3).toBe(e.triangles);
    expect(g.getAttribute("normal")).toBeDefined();
    e.dispose();
  });
});

describe("simplify and paint share the history", () => {
  test("simplify, undo, redo", async () => {
    const mesh = ball(), e = new MeshEditor(mesh, camera(), hooks());
    const start = e.triangles;
    const r = await e.decimate(0.3);
    expect(r.before).toBe(start);
    expect(r.after).toBeLessThan(start * 0.5);
    expect(e.triangles).toBe(r.after);
    e.undo();
    expect(e.triangles).toBe(start);
    e.redo();
    expect(e.triangles).toBe(r.after);
    e.dispose();
  });

  test("a fill and a stroke of paint undo one by one; the material draws vertex colours and the shared one is untouched", () => {
    const shared = new MeshStandardMaterial();
    const mesh = new Mesh(new IcosahedronGeometry(1, 6), shared);
    const source = mesh.geometry;
    const e = new MeshEditor(mesh, camera(), hooks());
    e.fill("#00ff00");
    expect(mesh.geometry).not.toBe(source); // its own geometry: the source's other clones are not painted
    expect(source.getAttribute("color")).toBeUndefined();
    expect((mesh.material as MeshStandardMaterial).vertexColors).toBe(true);
    expect(shared.vertexColors).toBe(false);
    const c = () => { const a = mesh.geometry.getAttribute("color")!; return [a.getX(0), a.getY(0), a.getZ(0)]; };
    expect(c()).toEqual([0, 1, 0]);
    e.paint.color = "#ff0000";
    e.paint.radius = 0.5;
    expect(e.dab({ origin: front, direction: forward }, true)).toBe(true);
    e.undo();
    expect(e.canUndo).toBe(true);
    e.undo();
    expect(c()).toEqual([1, 1, 1]); // back to unpainted: white, which draws the material's own colour
    e.dispose();
  });

  test("a dab that misses the mesh paints nothing and starts no step", () => {
    const e = new MeshEditor(ball(4), camera(), hooks());
    expect(e.dab({ origin: new Vector3(9, 9, 4), direction: forward }, true)).toBe(false);
    expect(e.canUndo).toBe(false);
    e.dispose();
  });

  test("the history is bounded in steps", async () => {
    const e = new MeshEditor(ball(3), camera(), hooks());
    for (let i = 0; i < 60; i++) e.fill(i % 2 === 0 ? "#ff0000" : "#0000ff");
    let n = 0;
    while (e.undo()) n++;
    expect(n).toBe(40);
    e.dispose();
  });
});

describe("a node's meshes", () => {
  function sceneWith() {
    const graph = new SceneGraph({ loadModel: async () => new Group(), changed: () => {} });
    const doc = { v: DOC_VERSION, rev: 1, next: 3, nodes: [
      { id: "n1", name: "Ball", parent: null, kind: { type: "primitive" as const, shape: "sphere" as const, params: { radius: 0.5 } }, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number], visible: true },
      { id: "n2", name: "Group", parent: null, kind: { type: "group" as const }, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number], visible: true },
    ] };
    graph.apply(doc);
    return graph;
  }

  test("partsOf reads one node's own meshes, biggest first, and not another node's", () => {
    const graph = sceneWith();
    expect(partsOf(graph.objectOf("n1")!, "n1")).toHaveLength(1);
    expect(partsOf(graph.objectOf("n2")!, "n2")).toHaveLength(0);
    const parent = new Group();
    parent.userData.nodeId = "p";
    const own = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    const other = new Group();
    other.userData.nodeId = "q";
    other.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    parent.add(own, other);
    expect(partsOf(parent, "p")).toHaveLength(1);
  });

  test("decimateNode and paintNode do what the buttons do, and say what they left alone", async () => {
    const graph = sceneWith();
    const editors = new Editors({ changed: () => {} }, () => camera());
    const object = graph.objectOf("n1")! as Mesh;
    const before = partsOf(object, "n1")[0]!.triangles;
    const d = await editors.decimateNode(object, "n1", 0.5);
    expect(d).toMatchObject({ ok: true });
    expect((d as { note: string }).note).toMatch(/Simplified 1 part from \d+ to \d+ triangles/);
    expect(partsOf(object, "n1")[0]!.triangles).toBeLessThan(before);
    expect(editors.dirty(object, "n1")).toBe(true);
    expect(await editors.decimateNode(object, "n1", 1.5)).toMatchObject({ ok: false });
    expect(editors.paintNode(object, "n1", "#ff8800")).toMatchObject({ ok: true });
    expect(editors.paintNode(object, "n1", "orange")).toEqual({ ok: false, error: "a colour is #rrggbb" });
    expect(await editors.decimateNode(graph.objectOf("n2")!, "n2", 0.5)).toMatchObject({ ok: false, error: expect.stringMatching(/no mesh/) });
    // a rigged part is named and left alone
    const group = new Group();
    group.userData.nodeId = "r";
    group.add(new SkinnedMesh(new BoxGeometry(), new MeshStandardMaterial()));
    expect(await editors.decimateNode(group, "r", 0.5)).toMatchObject({ ok: false, error: expect.stringMatching(/nothing was simplified/) });
    editors.markSaved(object, "n1");
    expect(editors.dirty(object, "n1")).toBe(false);
    editors.dispose();
  });
});

describe("saving", () => {
  test("a node's edited mesh is written alone, as a glb, with the transform and children left out", async () => {
    const graph = new SceneGraph({ loadModel: async () => new Group(), changed: () => {} });
    const node = (id: string, parent: string | null, position: [number, number, number]) => ({ id, name: id, parent, kind: { type: "primitive" as const, shape: "box" as const, params: { width: 1, height: 1, depth: 1 } }, position, rotation: [0, 0, 0] as [number, number, number], scale: [2, 2, 2] as [number, number, number], visible: true });
    graph.apply({ v: DOC_VERSION, rev: 1, next: 3, nodes: [node("n1", null, [5, 0, 0]), node("n2", "n1", [0, 1, 0])] });
    const object = graph.objectOf("n1")!;
    const bytes = await exportNodeAlone(object, "n1");
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("glTF");
    const json = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true))));
    expect(json.meshes).toHaveLength(1); // the child node's box is not in it
    expect(json.nodes.some((n: { translation?: number[] }) => n.translation !== undefined && n.translation[0] === 5)).toBe(false); // the document keeps the place
    // everything is back as it was
    expect(object.position.x).toBe(5);
    expect(object.children.some((c) => c.userData.nodeId === "n2")).toBe(true);
  });

  test("painted colours are in the file", async () => {
    const graph = new SceneGraph({ loadModel: async () => new Group(), changed: () => {} });
    graph.apply({ v: DOC_VERSION, rev: 1, next: 2, nodes: [{ id: "n1", name: "n1", parent: null, kind: { type: "primitive", shape: "box", params: { width: 1, height: 1, depth: 1 } }, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true }] });
    const editors = new Editors({ changed: () => {} }, () => camera());
    const object = graph.objectOf("n1")!;
    editors.paintNode(object, "n1", "#ff0000");
    const bytes = await exportNodeAlone(object, "n1");
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    const json = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + dv.getUint32(12, true))));
    expect(json.meshes[0].primitives[0].attributes.COLOR_0).toBeDefined();
    editors.dispose();
  });

  test("setModel points the node at the new file and keeps its place, children and material", () => {
    const doc = applyOp({ v: DOC_VERSION, rev: 0, next: 1, nodes: [] }, { op: "add", name: "Ball", kind: { type: "primitive", shape: "sphere" }, position: [1, 2, 3], material: { color: "#ff0000" } });
    if ("error" in doc) throw new Error(doc.error);
    const next = applyOp(doc.doc, { op: "setModel", ref: "Ball", path: "home/Mac/ball-sculpt.glb" });
    if ("error" in next) throw new Error(next.error);
    expect(next.doc.nodes[0]).toMatchObject({ kind: { type: "model", path: "home/Mac/ball-sculpt.glb" }, position: [1, 2, 3], material: { color: "#ff0000" } });
    const group = applyOp(doc.doc, { op: "add", kind: { type: "group" } });
    if ("error" in group) throw new Error(group.error);
    expect(applyOp(group.doc, { op: "setModel", ref: "n2", path: "x.glb" })).toEqual({ error: "n2 is a group: only a shape or a model can show a file" });
    expect(applyOp(doc.doc, { op: "setModel", ref: "nope", path: "x.glb" })).toMatchObject({ error: expect.stringContaining("no node") });
  });
});

describe("edits that aren't saved", () => {
  test("a stroke counts until it is saved or let go, and a mesh that left the scene counts no more", () => {
    const root = new Group(), a = ball(4), b = ball(4), h = hooks();
    a.userData.nodeId = "n1";
    b.userData.nodeId = "n2";
    root.add(a, b);
    const editors = new Editors(h, camera);
    expect(editors.unsaved).toBe(false);
    expect(editors.paintNode(a, "n1", "#ff0000").ok).toBe(true);
    expect(editors.unsaved).toBe(true);
    editors.markSaved(a, "n1");
    expect(editors.unsaved).toBe(false);
    editors.paintNode(a, "n1", "#00ff00");
    editors.release(a, "n1");
    expect(editors.unsaved).toBe(false);
    editors.paintNode(b, "n2", "#0000ff");
    editors.keepUnder(root);
    expect(editors.unsaved).toBe(true);
    b.removeFromParent();
    editors.keepUnder(root);
    expect(editors.unsaved).toBe(false);
  });
});
