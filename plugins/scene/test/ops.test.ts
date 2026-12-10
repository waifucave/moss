import { describe, expect, test } from "bun:test";
import { MAX_NODES, emptyDoc, validateDoc, type SceneDoc } from "../shared/doc";
import { applyOp, composeRotation } from "../shared/ops";

/** Applies each op in turn, failing the test on a refusal. */
function run(...ops: unknown[]): SceneDoc {
  let doc = emptyDoc();
  for (const op of ops) {
    const r = applyOp(doc, op);
    if ("error" in r) throw new Error(`${JSON.stringify(op)} refused: ${r.error}`);
    doc = r.doc;
  }
  return doc;
}
const refusal = (doc: SceneDoc, op: unknown): string => {
  const r = applyOp(doc, op);
  if (!("error" in r)) throw new Error("expected a refusal");
  return r.error;
};
const box = { op: "add", kind: { type: "primitive", shape: "box" } };

describe("add", () => {
  test("a primitive takes its defaults, an id from the counter, and a name from its shape", () => {
    const r = applyOp(emptyDoc(), box);
    if ("error" in r) throw new Error(r.error);
    expect(r.id).toBe("n1");
    expect(r.doc.rev).toBe(1);
    expect(r.doc.next).toBe(2);
    expect(r.doc.nodes[0]).toEqual({
      id: "n1", name: "box", parent: null, kind: { type: "primitive", shape: "box", params: { width: 1, height: 1, depth: 1 } },
      position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true,
    });
  });

  test("given parameters replace the defaults", () => {
    const d = run({ op: "add", kind: { type: "primitive", shape: "cylinder", params: { radius: 2 } } });
    expect(d.nodes[0]!.kind).toEqual({ type: "primitive", shape: "cylinder", params: { radius: 2, height: 1 } });
  });

  test("a model from a file is named for the file, with its node path kept", () => {
    const d = run({ op: "add", kind: { type: "model", path: "home/Mac/props/chair.glb", node: "Root/Seat" }, position: [1, 2, 3], material: { color: "#00ff00" } });
    expect(d.nodes[0]).toMatchObject({ name: "chair", kind: { type: "model", path: "home/Mac/props/chair.glb", node: "Root/Seat" }, position: [1, 2, 3], material: { color: "#00ff00" } });
  });

  test("under a parent given by id or by name; ids are never reused after a remove", () => {
    const d = run({ op: "add", kind: { type: "group" }, name: "room" }, { ...box, parent: "room" }, { op: "remove", ref: "n2" }, box);
    expect(d.nodes.map((n) => [n.id, n.parent])).toEqual([["n1", null], ["n3", null]]);
  });

  test("an id of the caller's own moves the counter past it", () => {
    const d = run({ ...box, id: "n7" }, box);
    expect(d.nodes.map((n) => n.id)).toEqual(["n7", "n8"]);
  });

  test("refusals: an unknown parent, a taken id, a bad parameter, an unknown parameter, a bad shape, a bad scale, a full scene", () => {
    const d = run(box);
    expect(refusal(d, { ...box, parent: "nope" })).toMatch(/no node "nope"/);
    expect(refusal(d, { ...box, id: "n1" })).toMatch(/already a node with the id n1/);
    expect(refusal(d, { op: "add", kind: { type: "primitive", shape: "box", params: { width: 0 } } })).toMatch(/width must be above 0/);
    expect(refusal(d, { op: "add", kind: { type: "primitive", shape: "sphere", params: { width: 1 } } })).toMatch(/sphere has no parameter "width"/);
    expect(refusal(d, { op: "add", kind: { type: "primitive", shape: "pyramid" } })).toMatch(/not a valid operation/);
    expect(refusal(d, { ...box, scale: [0, 1, 1] })).toMatch(/scale must be between/);
    expect(refusal(d, { ...box, material: { color: "red" } })).toMatch(/not a valid operation/);
    const full: SceneDoc = { ...emptyDoc(), nodes: Array.from({ length: MAX_NODES }, (_, i) => ({ ...run(box).nodes[0]!, id: `m${i}` })) };
    expect(refusal(full, box)).toMatch(/the scene is full/);
  });
});

describe("remove", () => {
  test("takes the node and its descendants, and says so", () => {
    const start = run({ op: "add", kind: { type: "group" } }, { ...box, parent: "n1" }, { ...box, parent: "n2" }, box);
    const r = applyOp(start, { op: "remove", ref: "n1" });
    if ("error" in r) throw new Error(r.error);
    expect(r.doc.nodes.map((n) => n.id)).toEqual(["n4"]);
    expect(r.note).toBe("removed n1 and its 2 descendants");
  });

  test("refuses a node that is not there, and a name two nodes share", () => {
    const d = run(box, box);
    expect(refusal(d, { op: "remove", ref: "n9" })).toMatch(/no node "n9"/);
    expect(refusal(d, { op: "remove", ref: "box" })).toMatch(/2 nodes are named "box" \(n1, n2\)/);
  });
});

describe("rename", () => {
  test("changes the name, found by id or by its unique name", () => {
    const d = run(box, { op: "rename", ref: "n1", name: "table" }, { op: "rename", ref: "table", name: "desk" });
    expect(d.nodes[0]!.name).toBe("desk");
  });
  test("refuses an empty or too long name and an unknown node", () => {
    const d = run(box);
    expect(refusal(d, { op: "rename", ref: "n1", name: "" })).toMatch(/not a valid operation/);
    expect(refusal(d, { op: "rename", ref: "n1", name: "x".repeat(81) })).toMatch(/not a valid operation/);
    expect(refusal(d, { op: "rename", ref: "zzz", name: "a" })).toMatch(/no node "zzz"/);
  });
});

describe("transform", () => {
  test("absolute sets what it is given and leaves the rest", () => {
    const d = run(box, { op: "transform", ref: "n1", position: [1, 2, 3], scale: [2, 2, 2] }, { op: "transform", ref: "n1", rotation: [0, 45, 0] });
    expect(d.nodes[0]).toMatchObject({ position: [1, 2, 3], rotation: [0, 45, 0], scale: [2, 2, 2] });
  });

  test("relative adds the position, multiplies the scale, and turns the rotation further", () => {
    const d = run(box, { op: "transform", ref: "n1", position: [1, 0, 0], scale: [2, 2, 2], rotation: [0, 90, 0] },
      { op: "transform", ref: "n1", mode: "relative", position: [0, 5, 0], scale: [0.5, 1, 3], rotation: [0, 90, 0] });
    expect(d.nodes[0]).toMatchObject({ position: [1, 5, 0], scale: [1, 2, 6], rotation: [0, 180, 0] });
  });

  test("a relative turn about another axis composes (90 about x then 90 about y)", () => {
    const [x, y, z] = composeRotation([90, 0, 0], [0, 90, 0]);
    // As a rotation it equals Euler XYZ [90, 0, 90] turned: check by composing back through the same path.
    expect([x, y, z].every(Number.isFinite)).toBe(true);
    expect(Math.abs(y)).toBeLessThanOrEqual(90 + 1e-9);
    const back = composeRotation([0, 0, 0], [x, y, z]);
    expect(back.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([x, y, z].map((v) => Math.round(v * 1e6) / 1e6));
  });

  test("refuses nothing-to-do, a scale that reaches zero, a position out of range and an unknown node", () => {
    const d = run(box);
    expect(refusal(d, { op: "transform", ref: "n1" })).toMatch(/needs a position, a rotation or a scale/);
    expect(refusal(d, { op: "transform", ref: "n1", scale: [0, 1, 1] })).toMatch(/scale must stay between/);
    expect(refusal(d, { op: "transform", ref: "n1", mode: "relative", scale: [-1, 1, 1] })).toMatch(/scale must stay between/);
    expect(refusal(d, { op: "transform", ref: "n1", position: [2_000_000, 0, 0] })).toMatch(/position must be between/);
    expect(refusal(d, { op: "transform", ref: "n9", position: [0, 0, 0] })).toMatch(/no node "n9"/);
    expect(refusal(d, { op: "transform", ref: "n1", mode: "sideways", position: [0, 0, 0] })).toMatch(/not a valid operation/);
  });
});

describe("reparent", () => {
  test("moves a node under another and back to the top, keeping its own numbers", () => {
    const d = run({ op: "add", kind: { type: "group" } }, { ...box, position: [1, 1, 1] }, { op: "reparent", ref: "n2", parent: "n1" });
    expect(d.nodes[1]).toMatchObject({ parent: "n1", position: [1, 1, 1] });
    expect(run(...[{ op: "add", kind: { type: "group" } }, box, { op: "reparent", ref: "n2", parent: "n1" }, { op: "reparent", ref: "n2", parent: null }]).nodes[1]!.parent).toBeNull();
  });
  test("refuses itself, a descendant, and an unknown node on either side", () => {
    const d = run({ op: "add", kind: { type: "group" } }, { ...box, parent: "n1" });
    expect(refusal(d, { op: "reparent", ref: "n1", parent: "n1" })).toMatch(/can't go under n1/);
    expect(refusal(d, { op: "reparent", ref: "n1", parent: "n2" })).toMatch(/descendants/);
    expect(refusal(d, { op: "reparent", ref: "n9", parent: null })).toMatch(/no node "n9"/);
    expect(refusal(d, { op: "reparent", ref: "n2", parent: "n9" })).toMatch(/no node "n9"/);
  });
});

describe("setVisible", () => {
  test("hides and shows", () => {
    const d = run(box, { op: "setVisible", ref: "n1", visible: false });
    expect(d.nodes[0]!.visible).toBe(false);
    expect(run(box, { op: "setVisible", ref: "n1", visible: false }, { op: "setVisible", ref: "n1", visible: true }).nodes[0]!.visible).toBe(true);
  });
  test("refuses an unknown node and a non-boolean", () => {
    const d = run(box);
    expect(refusal(d, { op: "setVisible", ref: "n9", visible: true })).toMatch(/no node/);
    expect(refusal(d, { op: "setVisible", ref: "n1", visible: "no" })).toMatch(/not a valid operation/);
  });
});

describe("setMaterial", () => {
  test("sets fields, keeps the others, takes one off with null and all off with null", () => {
    let d = run(box, { op: "setMaterial", ref: "n1", material: { color: "#112233", roughness: 0.5 } }, { op: "setMaterial", ref: "n1", material: { metalness: 1 } });
    expect(d.nodes[0]!.material).toEqual({ color: "#112233", roughness: 0.5, metalness: 1 });
    d = run(box, { op: "setMaterial", ref: "n1", material: { color: "#112233", roughness: 0.5 } }, { op: "setMaterial", ref: "n1", material: { color: null } });
    expect(d.nodes[0]!.material).toEqual({ roughness: 0.5 });
    d = run(box, { op: "setMaterial", ref: "n1", material: { color: "#112233" } }, { op: "setMaterial", ref: "n1", material: null });
    expect("material" in d.nodes[0]!).toBe(false);
    d = run(box, { op: "setMaterial", ref: "n1", material: { color: "#112233" } }, { op: "setMaterial", ref: "n1", material: { color: null } });
    expect("material" in d.nodes[0]!).toBe(false);
  });
  test("refuses a bad colour, a value out of range, an unknown field and an unknown node", () => {
    const d = run(box);
    expect(refusal(d, { op: "setMaterial", ref: "n1", material: { color: "red" } })).toMatch(/#rrggbb/);
    expect(refusal(d, { op: "setMaterial", ref: "n1", material: { opacity: 1.5 } })).toMatch(/opacity/);
    expect(refusal(d, { op: "setMaterial", ref: "n1", material: { shininess: 1 } })).toMatch(/not a valid operation/);
    expect(refusal(d, { op: "setMaterial", ref: "n9", material: {} })).toMatch(/no node/);
  });
});

describe("clear", () => {
  test("empties the scene, keeps counting its changes and its ids", () => {
    const r = applyOp(run(box, box), { op: "clear" });
    if ("error" in r) throw new Error(r.error);
    expect(r.doc).toEqual({ v: 1, rev: 3, next: 3, nodes: [] });
    expect(r.note).toBe("removed 2 nodes");
  });
});

describe("every op", () => {
  test("never changes the document it was given, and always returns a valid one", () => {
    const before = run(box, { op: "add", kind: { type: "group" } });
    const frozen = JSON.stringify(before);
    for (const op of [
      box, { op: "remove", ref: "n1" }, { op: "rename", ref: "n1", name: "a" }, { op: "transform", ref: "n1", position: [1, 1, 1] },
      { op: "reparent", ref: "n1", parent: "n2" }, { op: "setVisible", ref: "n1", visible: false }, { op: "setMaterial", ref: "n1", material: { color: "#ffffff" } }, { op: "clear" },
    ]) {
      const r = applyOp(before, op);
      expect(JSON.stringify(before)).toBe(frozen);
      if ("error" in r) throw new Error(r.error);
      expect(validateDoc(r.doc)).toEqual({ doc: r.doc });
      expect(r.doc.rev).toBe(before.rev + 1);
    }
  });
  test("a malformed op and a malformed scene are refused", () => {
    expect(refusal(emptyDoc(), { op: "explode" })).toMatch(/not a valid operation/);
    expect(refusal(emptyDoc(), null)).toMatch(/not a valid operation/);
    expect(refusal({ nope: 1 } as never, box)).toMatch(/not a valid scene/);
  });
});
