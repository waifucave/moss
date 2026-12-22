import { describe, expect, test } from "bun:test";
import { DOC_VERSION, MAX_DOC_BYTES, MAX_NODES, docBytes, emptyDoc, validateDoc, type SceneDoc, type SceneNode } from "../shared/doc";

const node = (id: string, over: Partial<SceneNode> = {}): SceneNode => ({
  id, name: id, parent: null, kind: { type: "group" }, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, ...over,
});
const doc = (nodes: SceneNode[], over: Partial<SceneDoc> = {}): SceneDoc => ({ v: DOC_VERSION, rev: 0, next: nodes.length + 1, nodes, ...over });
const refused = (value: unknown): string => {
  const r = validateDoc(value);
  if (!("error" in r)) throw new Error("expected a refusal");
  return r.error;
};

describe("the scene document", () => {
  test("an empty scene is valid", () => {
    expect(validateDoc(emptyDoc())).toEqual({ doc: emptyDoc() });
  });

  test("a scene with a group, a primitive and a model is valid", () => {
    const d = doc([
      node("n1"),
      node("n2", { parent: "n1", kind: { type: "primitive", shape: "box", params: { width: 2, height: 1, depth: 1 } }, material: { color: "#ff8800", metalness: 0.5, roughness: 0.2, opacity: 1 } }),
      node("n3", { parent: "n1", kind: { type: "model", path: "home/Mac/chair.glb", node: "Scene/Seat" }, position: [1, 0, -2], rotation: [0, 90, 0], scale: [2, 2, 2] }),
    ]);
    expect(validateDoc(d)).toEqual({ doc: d });
  });

  test("a document that is not the shape is refused with where", () => {
    expect(refused(null)).toMatch(/not valid/);
    expect(refused({ ...emptyDoc(), v: 2 })).toMatch(/v:/);
    expect(refused({ ...emptyDoc(), extra: 1 })).toMatch(/not valid/);
    expect(refused(doc([node("n1", { position: [0, Number.NaN, 0] })]))).toMatch(/nodes\.0\.position/);
    expect(refused(doc([node("N 1")]))).toMatch(/id/);
    expect(refused(doc([node("n1", { scale: [0, 1, 1] })]))).toMatch(/scale/);
    expect(refused(doc([node("n1", { material: { color: "red" } })]))).toMatch(/#rrggbb/);
    expect(refused(doc([node("n1", { material: { opacity: 2 } })]))).toMatch(/material/);
    expect(refused(doc([node("n1", { name: "" })]))).toMatch(/name/);
  });

  test("duplicate ids, a missing parent and a cycle are refused", () => {
    expect(refused(doc([node("n1"), node("n1")]))).toMatch(/two nodes have the id n1/);
    expect(refused(doc([node("n1", { parent: "n9" })]))).toMatch(/parent n9 is not in the scene/);
    expect(refused(doc([node("n1", { parent: "n2" }), node("n2", { parent: "n1" })]))).toMatch(/its own ancestor/);
    expect(refused(doc([node("n1", { parent: "n1" })]))).toMatch(/its own ancestor/);
  });

  test("a primitive's parameters must be its shape's, and positive", () => {
    expect(refused(doc([node("n1", { kind: { type: "primitive", shape: "sphere", params: { width: 1 } } })]))).toMatch(/sphere has no parameter width/);
    expect(refused(doc([node("n1", { kind: { type: "primitive", shape: "sphere", params: { radius: -1 } } })]))).toMatch(/params/);
  });

  test("past the node limit or the size limit is refused", () => {
    const many = Array.from({ length: MAX_NODES + 1 }, (_, i) => node(`n${i + 1}`));
    expect(refused(doc(many))).toMatch(/nodes/);
    // Each name is at its limit, so the count stays under MAX_NODES while the bytes pass MAX_DOC_BYTES.
    const heavy = Array.from({ length: MAX_NODES }, (_, i) => node(`n${i + 1}`, { name: "x".repeat(80), kind: { type: "model", path: `home/Mac/${"a".repeat(400)}${i}.glb`, node: "b".repeat(400) } }));
    expect(docBytes(doc(heavy))).toBeGreaterThan(MAX_DOC_BYTES);
    expect(refused(doc(heavy))).toMatch(/too big/);
  });
});
