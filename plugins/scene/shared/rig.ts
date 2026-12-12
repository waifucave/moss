// Rigging an unrigged humanoid mesh: a template humanoid skeleton fitted to the mesh's shape (horizontal slices find the crotch,
// the armpits, the shoulders and the neck), automatic skin weights (at most four bones a vertex, summing to 1), and the result as
// a SkinnedMesh whose bones are named by role (shared/humanoid.ts), so the glTF the scene writes keeps its skin. No renderer.
import type { BufferGeometry, Mesh, SkinnedMesh } from "three";
import type { Role } from "./humanoid";
import type { V3 } from "./ik";

export interface Fit {
  /** Each core role's joint, in the mesh's own space, parents first. */
  joints: Partial<Record<Role, V3>>;
  /** The roles in parent order, and each one's parent role. */
  order: Role[];
  parent: Partial<Record<Role, Role | null>>;
}

const notYet = (what: string): never => { throw new Error(`${what} is not built yet`); };

/** The template skeleton fitted to a standing humanoid mesh (+Y up, facing +Z); `markers` move joints by hand. */
export function fitHumanoid(_geometry: BufferGeometry, _markers?: Partial<Record<Role, V3>>): Fit | { error: string } { return notYet("fitHumanoid"); }

/** Skin weights of `geometry` for the fitted skeleton: four bone indices (into `fit.order`) and four weights a vertex. */
export function skinWeights(_geometry: BufferGeometry, _fit: Fit): { index: Uint16Array; weight: Float32Array } { return notYet("skinWeights"); }

/** The mesh rigged: a SkinnedMesh over the same geometry (with skin attributes) bound to a new skeleton fitted to it. */
export function rigMesh(_mesh: Mesh, _markers?: Partial<Record<Role, V3>>): { ok: true; mesh: SkinnedMesh; fit: Fit } | { ok: false; error: string } { return notYet("rigMesh"); }
