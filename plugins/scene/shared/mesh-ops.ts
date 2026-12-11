// Operations on one mesh's geometry, with no renderer and no document: decimate, the boolean stub, and vertex-colour
// painting. Pure functions over three.js objects, so a test (and the bot's tools, through the open panel) drive the same
// code the person's buttons do.
//
// Decimate is three's own `SimplifyModifier`, which in the pinned three (0.186.1) IS meshoptimizer's simplifier
// (`examples/jsm/libs/meshopt_simplifier.module.js`, MIT, wasm inside the file): no new dependency. Booleans need a
// solid-geometry library (Manifold) that is not in the tree: `MeshOps.boolean` says so, plainly, until the controller adds it.
import { BufferAttribute, Color, Float32BufferAttribute, Vector3, type BufferGeometry, type Material, type Mesh } from "three";
import { SimplifyModifier } from "three/examples/jsm/modifiers/SimplifyModifier.js";

export const BOOLEAN_UNAVAILABLE = "Mesh booleans (union, subtract, intersect) are not available yet.";
export type BooleanKind = "union" | "subtract" | "intersect";

/** The seam for the heavy steps: today decimate runs three's simplifier and booleans refuse; a Manifold-backed one fills the same shape. */
export interface MeshOps {
  /** A new geometry with about `ratio` (0 to 1, exclusive) of `geometry`'s triangles. */
  decimate(geometry: BufferGeometry, ratio: number): Promise<BufferGeometry>;
  boolean(kind: BooleanKind, a: BufferGeometry, b: BufferGeometry): Promise<{ ok: true; geometry: BufferGeometry } | { ok: false; error: string }>;
}

export const RATIO_MIN = 0.02;
export const RATIO_MAX = 0.98;

export const triangleCount = (g: BufferGeometry): number => (g.index !== null ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;

export const meshOps: MeshOps = {
  async decimate(geometry, ratio) {
    if (!(ratio >= RATIO_MIN && ratio <= RATIO_MAX)) throw new Error(`the share of triangles to keep must be between ${RATIO_MIN} and ${RATIO_MAX}, not ${ratio}`);
    const position = geometry.getAttribute("position");
    if (position === undefined || position.count < 4) throw new Error("this part has too few points to simplify");
    // `modify` takes how many VERTICES to take away; it works out the share of triangles to keep from it.
    const out = await new SimplifyModifier().modify(geometry, Math.floor(position.count * (1 - ratio)));
    if (out.getAttribute("normal") === undefined) out.computeVertexNormals();
    out.computeBoundingSphere();
    out.computeBoundingBox();
    return out;
  },
  async boolean() {
    return { ok: false, error: BOOLEAN_UNAVAILABLE };
  },
};

/** Why a mesh can't be sculpted or simplified, as the clause of a sentence ("is skinned (rigged)"), or undefined when it can. */
export function whyNotEditable(mesh: Mesh, forSculpt = true): string | undefined {
  const m = mesh as Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean };
  if (m.isSkinnedMesh === true) return "skinned (rigged), and a rig's weights would not follow the new shape";
  if (m.isInstancedMesh === true) return "instanced";
  if (m.isBatchedMesh === true) return "batched";
  if (Array.isArray(mesh.material)) return "made of more than one material";
  if (forSculpt && !uniformWorldScale(mesh)) return "scaled unevenly (set the same scale on X, Y and Z in Properties first)";
  return undefined;
}

/** Whether `mesh`'s world scale is the same on all axes (Sculptor needs it). Reads the world matrix as it is now. */
export function uniformWorldScale(mesh: Mesh): boolean {
  mesh.updateWorldMatrix(true, false);
  const e = mesh.matrixWorld.elements;
  const sx = Math.hypot(e[0]!, e[1]!, e[2]!), sy = Math.hypot(e[4]!, e[5]!, e[6]!), sz = Math.hypot(e[8]!, e[9]!, e[10]!);
  const top = Math.max(sx, sy, sz);
  return top > 0 && Math.min(sx, sy, sz) / top > 1 - 1e-6;
}

// ---- vertex-colour painting ---------------------------------------------------------------------------------------

/** `#rrggbb` as the linear colour three keeps in a vertex-colour attribute (the same one the material colour uses). */
export function linearOf(hex: string): [number, number, number] {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
}

/** The geometry's `color` attribute (three floats a vertex, white where nothing was painted), made when it has none. */
export function colorAttribute(geometry: BufferGeometry): BufferAttribute {
  const have = geometry.getAttribute("color");
  if (have !== undefined && (have as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute !== true && have.array instanceof Float32Array) return have as BufferAttribute;
  const count = geometry.getAttribute("position").count;
  const fresh = new Float32Array(count * 3).fill(1);
  if (have !== undefined) for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) fresh[i * 3 + k] = have.getComponent(i, k);
  const made = new Float32BufferAttribute(fresh, 3);
  geometry.setAttribute("color", made);
  return made;
}

/** Paints every vertex `rgb` (linear). Returns how many vertices changed colour. */
export function paintFill(geometry: BufferGeometry, rgb: readonly [number, number, number]): number {
  const a = colorAttribute(geometry);
  for (let i = 0; i < a.count; i++) a.setXYZ(i, rgb[0], rgb[1], rgb[2]);
  a.needsUpdate = true;
  return a.count;
}

/** Paints the vertices within `radius` of `center` (the geometry's own space): `strength` (0 to 1) of the way from what
 *  is there to `rgb`, more in the middle of the dab than at its edge. Returns how many vertices it touched. */
export function paintDab(geometry: BufferGeometry, center: Vector3, radius: number, rgb: readonly [number, number, number], strength = 1): number {
  const position = geometry.getAttribute("position");
  const a = colorAttribute(geometry);
  const r2 = radius * radius;
  let touched = 0;
  for (let i = 0; i < position.count; i++) {
    const dx = position.getX(i) - center.x, dy = position.getY(i) - center.y, dz = position.getZ(i) - center.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) continue;
    const w = Math.min(1, Math.max(0, strength)) * (1 - d2 / r2);
    a.setXYZ(i, a.getX(i) + (rgb[0] - a.getX(i)) * w, a.getY(i) + (rgb[1] - a.getY(i)) * w, a.getZ(i) + (rgb[2] - a.getZ(i)) * w);
    touched++;
  }
  if (touched > 0) a.needsUpdate = true;
  return touched;
}

/** Makes the mesh's material draw vertex colours: its own copy of the material (a model's materials are shared with its
 *  other clones) with `vertexColors` on. Keeps the graph's "original material" record (graph.ts) pointing at the copy, so a
 *  later colour override is made from it. Returns the copy it made, for the caller to dispose, or undefined when none was needed. */
export function enableVertexColors(mesh: Mesh, originalKey: string): Material | undefined {
  if (Array.isArray(mesh.material)) return undefined;
  const current = mesh.material as Material & { vertexColors?: boolean };
  const original = (mesh.userData[originalKey] ?? current) as Material & { vertexColors?: boolean };
  if (original.vertexColors === true && current.vertexColors === true) return undefined;
  let made: Material | undefined;
  if (original.vertexColors !== true) {
    const copy = original.clone() as Material & { vertexColors?: boolean };
    copy.vertexColors = true;
    mesh.userData[originalKey] = copy;
    made = copy;
    if (current === original) mesh.material = copy;
  }
  // A colour override in force is its own copy of the old original: it draws vertex colours too.
  const now = mesh.material as Material & { vertexColors?: boolean };
  if (now.vertexColors !== true) {
    now.vertexColors = true;
    now.needsUpdate = true;
  }
  return made;
}
