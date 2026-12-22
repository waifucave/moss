// The pure mesh operations: decimate, the boolean stub, painting, and what a mesh may be edited at all.
import { describe, expect, test } from "bun:test";
import { BoxGeometry, BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial, SkinnedMesh, SphereGeometry, Vector3 } from "three";
import {
  BOOLEAN_UNAVAILABLE, colorAttribute, enableVertexColors, linearOf, meshOps, paintDab, paintFill, triangleCount, uniformWorldScale, whyNotEditable,
} from "../shared/mesh-ops";

describe("decimate", () => {
  test("keeps about the asked share of the triangles and the shape", async () => {
    const g = new SphereGeometry(1, 64, 48);
    const before = triangleCount(g);
    const out = await meshOps.decimate(g, 0.25);
    const after = triangleCount(out);
    expect(after).toBeLessThan(before * 0.4);
    expect(after).toBeGreaterThan(before * 0.1);
    out.computeBoundingBox();
    expect(out.boundingBox!.max.x).toBeGreaterThan(0.9); // still a unit sphere
    expect(out.getAttribute("normal")).toBeDefined();
  });

  test("refuses a share outside the range, in a sentence", async () => {
    await expect(meshOps.decimate(new BoxGeometry(), 0)).rejects.toThrow(/between 0.02 and 0.98/);
    await expect(meshOps.decimate(new BoxGeometry(), 1.5)).rejects.toThrow(/between/);
  });

  test("vertex colours go through it", async () => {
    const g = new SphereGeometry(1, 32, 24);
    paintFill(g, [1, 0, 0]);
    const out = await meshOps.decimate(g, 0.5);
    const c = out.getAttribute("color")!;
    expect([c.getX(0), c.getY(0), c.getZ(0)]).toEqual([1, 0, 0]);
  });
});

describe("booleans", () => {
  test("say plainly they are not available yet", async () => {
    expect(await meshOps.boolean("union", new BoxGeometry(), new BoxGeometry())).toEqual({ ok: false, error: BOOLEAN_UNAVAILABLE });
    expect(BOOLEAN_UNAVAILABLE).toBe("Mesh booleans (union, subtract, intersect) are not available yet.");
  });
});

describe("painting", () => {
  test("a fill colours every vertex; the colour is linear", () => {
    const g = new BoxGeometry();
    const n = paintFill(g, linearOf("#ff0000"));
    const c = g.getAttribute("color")!;
    expect(n).toBe(c.count);
    expect([c.getX(5), c.getY(5), c.getZ(5)]).toEqual([1, 0, 0]);
    expect(linearOf("#808080")[0]).toBeLessThan(0.5); // sRGB 0.5 is darker in linear light
  });

  test("a dab colours the vertices in its radius, most at the middle, and no others", () => {
    const g = new SphereGeometry(1, 32, 24);
    const touched = paintDab(g, new Vector3(0, 1, 0), 0.3, [1, 0, 0], 1);
    const p = g.getAttribute("position"), c = g.getAttribute("color")!;
    expect(touched).toBeGreaterThan(0);
    let inside = 0;
    for (let i = 0; i < p.count; i++) {
      const near = new Vector3(p.getX(i), p.getY(i), p.getZ(i)).distanceTo(new Vector3(0, 1, 0)) <= 0.3;
      if (near) inside++;
      else expect([c.getX(i), c.getY(i), c.getZ(i)]).toEqual([1, 1, 1]);
    }
    expect(inside).toBe(touched);
  });

  test("white is the colour of what was not painted, so a mesh painted in one place looks as before elsewhere", () => {
    const g = new BoxGeometry();
    const a = colorAttribute(g);
    expect(Array.from(a.array.slice(0, 6))).toEqual([1, 1, 1, 1, 1, 1]);
    expect(colorAttribute(g)).toBe(a);
  });

  test("a mesh gets a material of its own that draws vertex colours, once, keeping an override's copy in step", () => {
    const shared = new MeshStandardMaterial();
    const mesh = new Mesh(new BoxGeometry(), shared);
    const made = enableVertexColors(mesh, "originalMaterial")!;
    expect(made).not.toBe(shared);
    expect((shared as { vertexColors: boolean }).vertexColors).toBe(false); // the shared one is not touched
    expect((mesh.material as MeshStandardMaterial).vertexColors).toBe(true);
    expect(mesh.userData.originalMaterial).toBe(made);
    expect(enableVertexColors(mesh, "originalMaterial")).toBeUndefined();
    // an override copy made from the old original, in force:
    const m2 = new Mesh(new BoxGeometry(), shared);
    m2.userData.originalMaterial = shared;
    m2.material = shared.clone();
    enableVertexColors(m2, "originalMaterial");
    expect((m2.material as MeshStandardMaterial).vertexColors).toBe(true);
  });
});

describe("what can be edited", () => {
  test("a plain mesh can; a rigged one, a multi-material one and an unevenly scaled one say why not", () => {
    expect(whyNotEditable(new Mesh(new BoxGeometry(), new MeshStandardMaterial()))).toBeUndefined();
    expect(whyNotEditable(new SkinnedMesh(new BoxGeometry(), new MeshStandardMaterial()))).toMatch(/skinned/);
    expect(whyNotEditable(new Mesh(new BoxGeometry(), [new MeshStandardMaterial(), new MeshStandardMaterial()]))).toMatch(/more than one material/);
    const uneven = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    uneven.scale.set(1, 2, 1);
    expect(uniformWorldScale(uneven)).toBe(false);
    expect(whyNotEditable(uneven)).toMatch(/scaled unevenly/);
    expect(whyNotEditable(uneven, false)).toBeUndefined(); // simplify and paint don't mind
  });

  test("a mesh with no vertices is not simplified", async () => {
    const empty = new BufferGeometry();
    empty.setAttribute("position", new BufferAttribute(new Float32Array(3), 3));
    await expect(meshOps.decimate(empty, 0.5)).rejects.toThrow(/too few points/);
  });
});
