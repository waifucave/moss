// Figures built by code for the solver's and the rig's rows: a humanoid skeleton in T-pose (facing +Z, +Y up, 1.72 m), the same with
// fingers and a few extra bones (about 60), and an unrigged mannequin mesh to rig, of any triangle count.
import { BoxGeometry, CapsuleGeometry, type BufferGeometry, Mesh, MeshStandardMaterial, SphereGeometry } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { HUMANOID_ROLES, type RoleMap } from "../shared/humanoid";
import type { IkBone, IkSkeleton, V3 } from "../shared/ik";

/** The core joints in world space (rest, every rotation identity), parents first. */
export const JOINTS: readonly [string, string | null, V3][] = [
  ["hips", null, [0, 0.95, 0]],
  ["spine", "hips", [0, 1.05, 0]],
  ["chest", "spine", [0, 1.2, 0]],
  ["neck", "chest", [0, 1.45, 0]],
  ["head", "neck", [0, 1.55, 0]],
  ["leftShoulder", "chest", [0.03, 1.4, 0]],
  ["leftUpperArm", "leftShoulder", [0.17, 1.4, 0]],
  ["leftLowerArm", "leftUpperArm", [0.45, 1.4, 0]],
  ["leftHand", "leftLowerArm", [0.7, 1.4, 0]],
  ["rightShoulder", "chest", [-0.03, 1.4, 0]],
  ["rightUpperArm", "rightShoulder", [-0.17, 1.4, 0]],
  ["rightLowerArm", "rightUpperArm", [-0.45, 1.4, 0]],
  ["rightHand", "rightLowerArm", [-0.7, 1.4, 0]],
  ["leftUpperLeg", "hips", [0.09, 0.92, 0]],
  ["leftLowerLeg", "leftUpperLeg", [0.09, 0.5, 0]],
  ["leftFoot", "leftLowerLeg", [0.09, 0.08, 0]],
  ["leftToes", "leftFoot", [0.09, 0.02, 0.13]],
  ["rightUpperLeg", "hips", [-0.09, 0.92, 0]],
  ["rightLowerLeg", "rightUpperLeg", [-0.09, 0.5, 0]],
  ["rightFoot", "rightLowerLeg", [-0.09, 0.08, 0]],
  ["rightToes", "rightFoot", [-0.09, 0.02, 0.13]],
];

function build(joints: readonly [string, string | null, V3][]): IkSkeleton {
  const index = new Map<string, number>();
  const bones: IkBone[] = joints.map(([name, parent, at], i) => {
    index.set(name, i);
    const p = parent === null ? -1 : index.get(parent)!;
    const base = p < 0 ? [0, 0, 0] : joints[p]![2];
    return { name, parent: p, pos: [at[0] - base[0]!, at[1] - base[1]!, at[2] - base[2]!] as V3, rot: [0, 0, 0, 1] };
  });
  // The bones are named by role (as the rig names them), so the roles are read straight off the names.
  const roles: RoleMap = {};
  bones.forEach((b, i) => { if ((HUMANOID_ROLES as readonly string[]).includes(b.name)) roles[b.name as keyof RoleMap] = i; });
  return { bones, roles };
}

/** The 21-bone humanoid (the 19 core bones and the toes). */
export function humanoid(): IkSkeleton {
  return build(JOINTS);
}

/** The humanoid with three bones in each finger and thumb, an upper chest, eyes, a jaw and the head's tip: about 60 bones. */
export function humanoid60(): IkSkeleton {
  const out: [string, string | null, V3][] = [];
  for (const j of JOINTS) {
    if (j[0] === "neck") out.push(["upperChest", "chest", [0, 1.33, 0]], ["neck", "upperChest", j[2]]);
    else out.push([...j]);
  }
  out.push(["headTop", "head", [0, 1.72, 0]], ["jaw", "head", [0, 1.53, 0.05]], ["leftEye", "head", [0.03, 1.62, 0.08]], ["rightEye", "head", [-0.03, 1.62, 0.08]]);
  for (const side of ["left", "right"] as const) {
    const s = side === "left" ? 1 : -1;
    ["Thumb", "Index", "Middle", "Ring", "Little"].forEach((finger, f) => {
      let parent = `${side}Hand`;
      for (let k = 1; k <= 3; k++) {
        const name = `${side}${finger}${k}`;
        out.push([name, parent, [s * (0.75 + k * 0.025), 1.4 - (finger === "Thumb" ? 0.02 : 0), 0.04 - f * 0.02]]);
        parent = name;
      }
    });
  }
  return build(out);
}

/** A standing mannequin in T-pose, one unrigged mesh (+Y up, facing +Z, 1.72 m), of about `tris` triangles. */
export function mannequin(tris = 4000): Mesh {
  const k = Math.max(1, Math.sqrt(tris / 1700));
  const seg = (n: number) => Math.max(4, Math.round(n * k));
  const parts: BufferGeometry[] = [];
  const add = (g: BufferGeometry, at: V3, rz = 0) => {
    const x = g.toNonIndexed();
    if (rz !== 0) x.rotateZ(rz);
    x.translate(...at);
    x.deleteAttribute("uv");
    parts.push(x);
  };
  add(new CapsuleGeometry(0.16, 0.3, seg(6), seg(16)).scale(1, 1, 0.7), [0, 1.17, 0]);
  add(new CapsuleGeometry(0.05, 0.08, seg(3), seg(10)), [0, 1.48, 0]);
  add(new SphereGeometry(0.11, seg(16), seg(12)), [0, 1.61, 0]);
  for (const s of [1, -1]) {
    add(new CapsuleGeometry(0.045, 0.5, seg(4), seg(12)), [s * 0.43, 1.4, 0], Math.PI / 2);
    add(new BoxGeometry(0.12, 0.03, 0.08, seg(2), 1, seg(2)), [s * 0.76, 1.4, 0]);
    add(new CapsuleGeometry(0.065, 0.76, seg(4), seg(12)), [s * 0.09, 0.5, 0]);
    add(new BoxGeometry(0.09, 0.06, 0.24, 1, 1, seg(2)), [s * 0.09, 0.03, 0.06]);
  }
  const g = mergeGeometries(parts)!;
  g.computeVertexNormals();
  g.computeBoundingBox();
  return new Mesh(g, new MeshStandardMaterial());
}

/** A deterministic sequence of numbers in [0, 1). */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
