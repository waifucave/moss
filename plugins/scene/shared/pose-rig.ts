// The solver's skeleton read from three.js objects, and poses written back to them and to the scene document. A model's bones may
// be a SkinnedMesh's Bones or plain nodes (a VRM made of parts); they are found by their humanoid roles (a VRM's own list, kept on
// the loaded object by client/model-load.ts, else the bones' names). No renderer.
import type { Object3D } from "three";
import { MAX_BONE_NAME, MAX_POSE_BONES, type DocPose } from "./doc";
import { CORE_ROLES, mapHumanoid } from "./humanoid";
import { restPose, type IkSkeleton, type Pose, type Q, type V3 } from "./ik";

export interface PoseRig {
  sk: IkSkeleton;
  /** The objects of `sk.bones`, in its order. */
  objects: Object3D[];
  /** The space the solver works in: the root bone's parent. */
  space: Object3D;
}

const REST_KEY = "mossRest";
type Rest = [number, number, number, number, number, number, number];

const isPart = (o: Object3D): boolean => {
  const f = o as { isMesh?: boolean; isLight?: boolean; isCamera?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean };
  return f.isMesh === true || f.isLight === true || f.isCamera === true || f.isLine === true || f.isPoints === true || f.isSprite === true;
};

/** The rest pose an object was found in (kept the first time it is read), as its local position and rotation. */
function restOf(o: Object3D): Rest {
  const have = o.userData[REST_KEY] as unknown;
  if (Array.isArray(have) && have.length === 7 && have.every((x) => typeof x === "number" && Number.isFinite(x))) return have as Rest;
  const r: Rest = [o.position.x, o.position.y, o.position.z, o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w];
  o.userData[REST_KEY] = r;
  return r;
}

/** The humanoid skeleton under `root` (its rest pose kept on the objects the first time), or why there is none. */
export function poseRigOf(root: Object3D): PoseRig | { error: string } {
  // The bones: a skinned mesh's, or (a model made of parts) the plain nodes that hold the parts.
  const skinBones = new Set<Object3D>();
  let humanoidList: Partial<Record<string, string>> | undefined;
  root.traverse((o) => {
    const sm = o as { isSkinnedMesh?: boolean; skeleton?: { bones: Object3D[] } };
    if (sm.isSkinnedMesh === true && sm.skeleton !== undefined) for (const b of sm.skeleton.bones) skinBones.add(b);
    if (humanoidList === undefined && o.userData.mossHumanoid !== undefined && typeof o.userData.mossHumanoid === "object") humanoidList = o.userData.mossHumanoid as Partial<Record<string, string>>;
  });
  const candidates: Object3D[] = [];
  root.traverse((o) => {
    if (o === root) return;
    if ((o as { isBone?: boolean }).isBone === true || skinBones.has(o) || (skinBones.size === 0 && !isPart(o))) candidates.push(o);
  });
  const found = mapHumanoid(candidates.map((o) => o.name), humanoidList);
  if (found.missing.length > 0) {
    return { error: found.missing.length === CORE_ROLES.length ? "this has no humanoid skeleton to pose (no bones named for a person's body)" : `this skeleton isn't a whole humanoid: no bone for ${found.missing.join(", ")}` };
  }
  const hips = candidates[found.roles.hips!]!;
  // The skeleton: the hips and every candidate under it, parents first (traverse order).
  const inSet = new Set(candidates);
  const objects: Object3D[] = [];
  hips.traverse((o) => { if (o === hips || inSet.has(o)) objects.push(o); });
  if (objects.length > MAX_POSE_BONES) return { error: `this skeleton has ${objects.length} bones, more than the ${MAX_POSE_BONES} a pose can hold` };
  const index = new Map(objects.map((o, i) => [o, i] as const));
  const roles = mapHumanoid(objects.map((o) => o.name), humanoidList).roles;
  const bones = objects.map((o) => {
    let p = o.parent;
    while (p !== null && !index.has(p) && p !== hips.parent) p = p.parent;
    const r = restOf(o);
    return { name: o.name, parent: p !== null && index.has(p) ? index.get(p)! : -1, pos: [r[0], r[1], r[2]] as V3, rot: [r[3], r[4], r[5], r[6]] as Q };
  });
  // A bone under a plain node between it and its bone parent would be off by that node's transform: such skeletons are refused.
  for (let i = 1; i < objects.length; i++) {
    if (objects[i]!.parent !== objects[bones[i]!.parent]) return { error: `the bone ${objects[i]!.name} sits under something that isn't a bone, which posing doesn't follow` };
  }
  return { sk: { bones, roles }, objects, space: hips.parent ?? hips };
}

/** The pose the objects hold now. */
export function readPose(rig: PoseRig): Pose {
  const hips = rig.sk.roles.hips ?? 0;
  const h = rig.objects[hips]!.position;
  return { rot: rig.objects.map((o) => [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w] as Q), hips: [h.x, h.y, h.z] };
}

/** Puts a pose on the objects. */
export function writePose(rig: PoseRig, pose: Pose): void {
  const hips = rig.sk.roles.hips ?? 0;
  rig.objects.forEach((o, i) => { const q = pose.rot[i]; if (q !== undefined) o.quaternion.set(q[0], q[1], q[2], q[3]).normalize(); });
  rig.objects[hips]!.position.set(pose.hips[0], pose.hips[1], pose.hips[2]);
  rig.space.updateMatrixWorld(true);
}

const round = (x: number, d = 5): number => { const s = 10 ** d; const r = Math.round(x * s) / s; return Object.is(r, -0) ? 0 : r; };

/** The pose as the document keeps it: only the bones it moved from rest, rounded. */
export function docPoseOf(rig: PoseRig, pose: Pose): DocPose {
  const rest = restPose(rig.sk);
  const bones: DocPose["bones"] = {};
  pose.rot.forEach((q, i) => {
    const r = rest.rot[i]!;
    const d = Math.abs(q[0] * r[0] + q[1] * r[1] + q[2] * r[2] + q[3] * r[3]);
    if (d > 1 - 1e-10) return;
    const name = rig.sk.bones[i]!.name;
    if (name === "" || name.length > MAX_BONE_NAME || bones[name] !== undefined) return;
    bones[name] = [round(q[0]), round(q[1]), round(q[2]), round(q[3])];
  });
  const moved = pose.hips.some((x, k) => Math.abs(x - rest.hips[k]!) > 1e-6);
  return moved ? { bones, hips: [round(pose.hips[0]), round(pose.hips[1]), round(pose.hips[2])] } : { bones };
}

/** The document's pose on the objects under `root` (undefined: the rest pose). Returns how many bones it set. */
export function applyDocPose(root: Object3D, pose: DocPose | undefined): number {
  const rig = poseRigOf(root);
  if ("error" in rig) return 0;
  const p = restPose(rig.sk);
  let n = 0;
  if (pose !== undefined) {
    const byName = new Map(rig.sk.bones.map((b, i) => [b.name, i] as const));
    for (const [name, q] of Object.entries(pose.bones)) {
      const i = byName.get(name);
      if (i === undefined || !q.every(Number.isFinite)) continue;
      const l = Math.hypot(q[0], q[1], q[2], q[3]);
      if (l < 1e-9) continue;
      p.rot[i] = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
      n++;
    }
    if (pose.hips !== undefined && pose.hips.every(Number.isFinite)) { p.hips = [...pose.hips]; n++; }
  }
  writePose(rig, p);
  return n;
}
