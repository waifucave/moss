import { describe, expect, test } from "bun:test";
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PointLight, type Object3D } from "three";
import { DOC_VERSION, type SceneDoc, type SceneNode } from "../shared/doc";
import { SceneGraph, applyMaterial, findNodePath, transformOf } from "../client/graph";

const node = (id: string, over: Partial<SceneNode> = {}): SceneNode => ({
  id, name: id, parent: null, kind: { type: "group" }, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, ...over,
});
const box = (id: string, over: Partial<SceneNode> = {}) => node(id, { kind: { type: "primitive", shape: "box", params: { width: 1, height: 1, depth: 1 } }, ...over });
const doc = (nodes: SceneNode[], rev = 1): SceneDoc => ({ v: DOC_VERSION, rev, next: nodes.length + 1, nodes });

/** A loaded model: a group named for the file, holding a mesh and a named sub-group. */
function fakeModel(): Group {
  const g = new Group();
  g.name = "Root";
  const body = new Mesh(new BoxGeometry(1, 2, 1), new MeshStandardMaterial({ color: 0x336699 }));
  body.name = "Body";
  const arm = new Group();
  arm.name = "Arm";
  arm.position.set(5, 5, 5);
  arm.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
  g.add(body, arm);
  return g;
}

function make() {
  const loads: string[] = [];
  const loaded: { path: string; error?: string }[] = [];
  let changes = 0;
  const graph = new SceneGraph({
    loadModel: async (path) => {
      loads.push(path);
      if (path.includes("bad")) throw new Error("not a model");
      return fakeModel();
    },
    modelLoaded: (path, _source, error) => void loaded.push({ path, ...(error !== undefined ? { error } : {}) }),
    changed: () => void changes++,
  });
  return { graph, loads, loaded, changes: () => changes };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const meshOf = (o: Object3D) => o as Mesh;

describe("SceneGraph", () => {
  test("builds an object for each node, with its transform (rotation in degrees, XYZ), name and visibility", () => {
    const { graph } = make();
    graph.apply(doc([box("a", { name: "crate", position: [1, 2, 3], rotation: [0, 90, 0], scale: [2, 2, 2], visible: false })]));
    const o = graph.objectOf("a")!;
    expect(o.name).toBe("crate");
    expect(o.position.toArray()).toEqual([1, 2, 3]);
    expect(o.rotation.y).toBeCloseTo(Math.PI / 2);
    expect(o.scale.toArray()).toEqual([2, 2, 2]);
    expect(o.visible).toBe(false);
    expect(graph.root.children).toContain(o);
    expect(graph.nodeIdOf(o)).toBe("a");
    expect(transformOf(o)).toEqual({ position: [1, 2, 3], rotation: [0, 90, 0], scale: [2, 2, 2] });
  });

  test("each primitive shape has a mesh", () => {
    const { graph } = make();
    const shapes = ["box", "sphere", "cylinder", "cone", "torus", "plane", "capsule"] as const;
    graph.apply(doc(shapes.map((shape) => node(shape, { kind: { type: "primitive", shape, params: {} } }))));
    for (const s of shapes) expect(meshOf(graph.objectOf(s)!).isMesh).toBe(true);
  });

  test("a child goes under its parent, even when the child is listed first, and moves with a reparent", () => {
    const { graph } = make();
    graph.apply(doc([box("c", { parent: "p" }), node("p")]));
    expect(graph.objectOf("c")!.parent).toBe(graph.objectOf("p")!);
    graph.apply(doc([box("c"), node("p")], 2));
    expect(graph.objectOf("c")!.parent).toBe(graph.root);
  });

  test("a node that stays keeps its object; a changed kind builds it again; a removed node leaves, its children stay", () => {
    const { graph } = make();
    graph.apply(doc([node("g"), box("a", { parent: "g" })]));
    const before = graph.objectOf("a")!;
    graph.apply(doc([node("g"), box("a", { parent: "g", position: [4, 0, 0], name: "moved" })], 2));
    expect(graph.objectOf("a")).toBe(before);
    expect(before.position.x).toBe(4);
    graph.apply(doc([node("g"), node("a", { parent: "g" })], 3));
    expect(graph.objectOf("a")).not.toBe(before);
    const kid = graph.objectOf("a")!;
    graph.apply(doc([node("a")], 4));
    expect(graph.objectOf("g")).toBeUndefined();
    expect(graph.objectOf("a")).toBe(kid);
    expect(kid.parent).toBe(graph.root);
  });

  test("a model loads once per path however many nodes use it, and a move or a colour never loads it again", async () => {
    const { graph, loads, loaded } = make();
    const model = (id: string, over: Partial<SceneNode> = {}) => node(id, { kind: { type: "model", path: "home/Mac/robot.glb" }, ...over });
    graph.apply(doc([model("m1"), model("m2")]));
    expect(graph.loading).toBe(2);
    await settle();
    expect(loads).toEqual(["home/Mac/robot.glb"]);
    expect(loaded).toEqual([{ path: "home/Mac/robot.glb" }]);
    expect(graph.loading).toBe(0);
    const holder = graph.objectOf("m1")!;
    expect(holder.children).toHaveLength(1);
    graph.apply(doc([model("m1", { position: [1, 1, 1], material: { color: "#ff0000" } }), model("m2")], 2));
    await settle();
    expect(graph.objectOf("m1")).toBe(holder);
    expect(loads).toHaveLength(1);
    expect(holder.children).toHaveLength(1);
  });

  test("a model's node path picks a part of the file, and a path that isn't there is reported", async () => {
    const { graph, loaded } = make();
    graph.apply(doc([node("a", { kind: { type: "model", path: "home/Mac/robot.glb", node: "Arm" } })]));
    await settle();
    const holder = graph.objectOf("a")!;
    expect(holder.children[0]!.name).toBe("Arm");
    expect(holder.children[0]!.position.toArray()).toEqual([0, 0, 0]);
    graph.apply(doc([node("b", { kind: { type: "model", path: "home/Mac/other.glb", node: "Tail" } })], 2));
    await settle();
    expect(loaded.at(-1)!.error).toMatch(/no node "Tail"/);
  });

  test("a model that fails to load is reported with why and leaves an empty node", async () => {
    const { graph, loaded } = make();
    graph.apply(doc([node("a", { kind: { type: "model", path: "home/Mac/bad.glb" } })]));
    await settle();
    expect(loaded).toEqual([{ path: "home/Mac/bad.glb", error: "not a model" }]);
    expect(graph.loading).toBe(0);
    expect(graph.objectOf("a")!.children).toHaveLength(0);
  });

  test("a node being dragged keeps the place the hand put it", () => {
    const { graph } = make();
    graph.apply(doc([box("a")]));
    graph.objectOf("a")!.position.set(9, 9, 9);
    graph.apply(doc([box("a", { position: [1, 0, 0] })], 2), { keepTransform: "a" });
    expect(graph.objectOf("a")!.position.toArray()).toEqual([9, 9, 9]);
    graph.apply(doc([box("a", { position: [1, 0, 0] })], 3));
    expect(graph.objectOf("a")!.position.toArray()).toEqual([1, 0, 0]);
  });

  test("a colour changes the node's own meshes only, on copies, and resetting puts the first material back", () => {
    const { graph } = make();
    graph.apply(doc([box("a"), box("child", { parent: "a" })]));
    const mesh = meshOf(graph.objectOf("a")!);
    const first = mesh.material;
    graph.apply(doc([box("a", { material: { color: "#ff0000", metalness: 1, roughness: 0.1, opacity: 0.5 } }), box("child", { parent: "a" })], 2));
    const m = mesh.material as MeshStandardMaterial;
    expect(m).not.toBe(first);
    expect(m.color.getHexString()).toBe("ff0000");
    expect([m.metalness, m.roughness, m.opacity, m.transparent]).toEqual([1, 0.1, 0.5, true]);
    expect(meshOf(graph.objectOf("child")!).material).not.toBe(m);
    expect((meshOf(graph.objectOf("child")!).material as MeshStandardMaterial).color.getHexString()).not.toBe("ff0000");
    graph.apply(doc([box("a"), box("child", { parent: "a" })], 3));
    expect(mesh.material).toBe(first);
  });

  test("changes are announced, and a disposed graph ignores later documents", () => {
    const { graph, changes } = make();
    graph.apply(doc([box("a")]));
    expect(changes()).toBeGreaterThan(0);
    graph.dispose();
    graph.apply(doc([box("b")], 2));
    expect(graph.objectOf("b")).toBeUndefined();
    expect(graph.objectOf("a")).toBeUndefined();
  });
});

describe("models' lifetime", () => {
  test("a model is reported once per path when its load ends, even when the node that asked first was removed meanwhile", async () => {
    const { graph, loads, loaded } = make();
    const model = (id: string) => node(id, { kind: { type: "model", path: "home/Mac/robot.glb" } });
    graph.apply(doc([model("m1"), model("m2")]));
    graph.apply(doc([model("m2")], 2));
    await settle();
    expect(loads).toEqual(["home/Mac/robot.glb"]);
    expect(loaded).toEqual([{ path: "home/Mac/robot.glb" }]);
    expect(graph.objectOf("m2")!.children).toHaveLength(1);
  });

  test("a model is freed when its last node goes, and not while another node still shows it", async () => {
    const made: Group[] = [];
    const graph = new SceneGraph({ loadModel: async () => { const g = fakeModel(); made.push(g); return g; }, changed: () => {} });
    let freed = 0;
    const model = (id: string) => node(id, { kind: { type: "model", path: "home/Mac/robot.glb" } });
    graph.apply(doc([model("m1"), model("m2")]));
    await settle();
    const geometry = (made[0]!.children[0] as Mesh).geometry;
    const dispose = geometry.dispose.bind(geometry);
    geometry.dispose = () => { freed++; dispose(); };
    graph.apply(doc([model("m2")], 2));
    expect(freed).toBe(0);
    graph.apply(doc([], 3));
    expect(freed).toBe(1);
    graph.apply(doc([model("m3")], 4));
    await settle();
    expect(made).toHaveLength(2);
  });

  test("a model whose path is a prefix of another's is freed on its own", async () => {
    const made: Record<string, Group> = {};
    const graph = new SceneGraph({ loadModel: async (p) => (made[p] = fakeModel()), changed: () => {} });
    const m = (id: string, path: string) => node(id, { kind: { type: "model", path } });
    graph.apply(doc([m("a", "a"), m("b", "a:b")]));
    await settle();
    let freed = 0;
    const g = (made["a"]!.children[0] as Mesh).geometry;
    const d = g.dispose.bind(g);
    g.dispose = () => { freed++; d(); };
    graph.apply(doc([m("b", "a:b")], 2));
    expect(freed).toBe(1);
  });

  test("a node rebuilt on the same model does not free it in between", async () => {
    const made: Group[] = [];
    const graph = new SceneGraph({ loadModel: async () => { const g = fakeModel(); made.push(g); return g; }, changed: () => {} });
    graph.apply(doc([node("a", { kind: { type: "model", path: "p.glb" } })]));
    await settle();
    graph.apply(doc([node("a", { kind: { type: "model", path: "p.glb", node: "Arm" } })], 2));
    await settle();
    expect(made).toHaveLength(1);
    expect(graph.objectOf("a")!.children[0]!.name).toBe("Arm");
  });
});

describe("helpers", () => {
  test("findNodePath follows names, and applyMaterial(undefined) is harmless on a plain group", () => {
    const m = fakeModel();
    expect(findNodePath(m, "Arm")!.name).toBe("Arm");
    expect(findNodePath(m, "Root/Arm")!.name).toBe("Arm");
    expect(findNodePath(m, "Nope")).toBeUndefined();
    applyMaterial(m, undefined);
    expect(m.children).toHaveLength(2);
  });
});

describe("a VRM model's spring-bone colliders", () => {
  test("each node's copy keeps its colliders' shapes, so measuring it (the selection outline, Fit to view) doesn't throw", async () => {
    const { VRMSpringBoneCollider, VRMSpringBoneColliderShapeSphere } = await import("@pixiv/three-vrm");
    const { Box3, Vector3 } = await import("three");
    const source = fakeModel();
    const shape = new VRMSpringBoneColliderShapeSphere({ offset: new Vector3(0, 0.1, 0), radius: 0.05 });
    const collider = new VRMSpringBoneCollider(shape);
    collider.name = "Collider";
    source.getObjectByName("Arm")!.add(collider);
    const graph = new SceneGraph({ loadModel: async () => source, changed: () => {} });
    graph.apply(doc([node("m1", { kind: { type: "model", path: "home/Mac/figure.vrm" } })]));
    await settle();
    const model = graph.modelOf("m1")!;
    const copied = model.getObjectByName("Collider") as InstanceType<typeof VRMSpringBoneCollider>;
    expect(copied).toBeDefined();
    expect(copied).not.toBe(collider);
    expect(copied.shape).toBe(shape);
    expect(() => new Box3().setFromObject(graph.objectOf("m1")!)).not.toThrow();
    expect(() => new Box3().setFromObject(graph.objectOf("m1")!, true)).not.toThrow();
    graph.dispose();
  });
});

test("a scene with only a light has something for glTF and nothing for a format of shapes; hidden, nothing", () => {
  const graph = new SceneGraph({ loadModel: async () => new Group(), changed: () => {} });
  graph.apply(doc([node("n1")]));
  expect(graph.drawn("glb")).toBe(false);
  graph.objectOf("n1")!.add(new PointLight());
  expect(["glb", "gltf", "stl", "obj"].map((f) => graph.drawn(f))).toEqual([true, true, false, false]);
  graph.apply(doc([node("n1", { visible: false })], 2));
  expect(graph.drawn("glb")).toBe(false);
  graph.dispose();
});
