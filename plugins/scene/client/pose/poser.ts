// The panel's posing: one node at a time, its humanoid skeleton read (shared/pose-rig.ts), target handles for the hands, feet, head
// and hips, the solver run on every move of a handle (shared/ik.ts) and the pose written to the scene only when the handle is let go.
// Rigging an unrigged mesh (shared/rig.ts) lives here too, so the person's Rig button and the bot's scene_rig run the same steps.
import { Vector3, type Mesh, type Object3D } from "three";
import type { DocPose } from "../../shared/doc";
import { EFFECTORS, restPose, settle, solve, type Effector, type SolveInput, type SolveResult, type V3 } from "../../shared/ik";
import { docPoseOf, poseRigOf, readPose, writePose, type PoseRig } from "../../shared/pose-rig";
import { rigMesh } from "../../shared/rig";
import { P } from "./strings";

export type PoseResult = { ok: true; note: string; pose?: DocPose } | { ok: false; error: string };
export interface PoseRequest { targets?: Partial<Record<Effector, V3>>; pins?: Partial<Record<Effector, boolean>>; balance?: boolean; settle?: boolean }

/** The one unrigged mesh under (or at) `object`, when there is exactly one and nothing is skinned. */
function loneMesh(object: Object3D): Mesh | undefined {
  const meshes: Mesh[] = [];
  let skinned = false;
  object.traverse((o) => {
    const f = o as { isMesh?: boolean; isSkinnedMesh?: boolean; isBone?: boolean };
    if (f.isSkinnedMesh === true || f.isBone === true) skinned = true;
    else if (f.isMesh === true) meshes.push(o as Mesh);
  });
  return !skinned && meshes.length === 1 ? meshes[0] : undefined;
}

/** A world point in the solver's space. */
function toSpace(rig: PoseRig, p: V3): V3 {
  rig.space.updateWorldMatrix(true, false);
  const v = rig.space.worldToLocal(new Vector3(p[0], p[1], p[2]));
  return [v.x, v.y, v.z];
}

/** The world's ground (y = 0) as a height in the solver's space, when that space is upright; else 0. */
function groundIn(rig: PoseRig): number {
  rig.space.updateWorldMatrix(true, false);
  return rig.space.worldToLocal(new Vector3(0, 0, 0)).y;
}

const effectorName = (e: Effector): string => P.effectors[e].toLowerCase();

function noteOf(r: SolveResult, req: PoseRequest): string {
  const parts: string[] = [];
  for (const e of EFFECTORS) {
    const d = r.residual[e];
    if (d === undefined || req.targets?.[e] === undefined) continue;
    parts.push(d < 0.01 ? `the ${effectorName(e)} is at its target` : `the ${effectorName(e)} stopped ${d.toFixed(2)} m short of its target (out of reach)`);
  }
  if (req.settle === true) parts.push("it settled onto its feet");
  if (req.balance === true || req.settle === true) parts.push(r.inside ? "its weight is over its feet" : "its weight is not over its feet");
  const s = parts.length > 0 ? parts.join("; ") : "posed";
  return `${s[0]!.toUpperCase()}${s.slice(1)}.`;
}

export class Poser {
  /** Whether the node's object can be posed (a humanoid skeleton), or why not. */
  static why(object: Object3D): string | undefined {
    const rig = poseRigOf(object);
    return "error" in rig ? rig.error : undefined;
  }

  /** Whether the node holds one unrigged mesh the Rig button can rig. */
  static canRig(object: Object3D): boolean {
    return loneMesh(object) !== undefined && "error" in poseRigOf(object);
  }

  /** Rigs the node's one unrigged mesh: the rigged object to put in its place (a SkinnedMesh with its bones), or why not. */
  static rig(object: Object3D): { ok: true; object: Object3D; note: string } | { ok: false; error: string } {
    const mesh = loneMesh(object);
    if (mesh === undefined) return { ok: false, error: "there is no single unrigged mesh here to rig" };
    const r = rigMesh(mesh);
    if (!r.ok) return { ok: false, error: r.error };
    const note = `Rigged with ${r.fit.order.length} bones; it can be posed now.`;
    if (mesh === object) return { ok: true, object: r.mesh, note };
    // The mesh sits inside the node's object: a copy of the object with the rigged mesh in the mesh's place.
    const path: number[] = [];
    for (let o: Object3D = mesh; o !== object; o = o.parent!) path.unshift(o.parent!.children.indexOf(o));
    const copy = object.clone();
    let at: Object3D = copy;
    for (const i of path) at = at.children[i]!;
    const parent = at.parent!;
    parent.children[parent.children.indexOf(at)] = r.mesh;
    r.mesh.parent = parent;
    return { ok: true, object: copy, note };
  }

  /** Solves for `req` on the node's object and returns the pose for the document. Targets are world points. */
  static pose(object: Object3D, req: PoseRequest): PoseResult {
    const rig = poseRigOf(object);
    if ("error" in rig) return { ok: false, error: rig.error };
    const targets: SolveInput["targets"] = {};
    for (const e of EFFECTORS) {
      const t = req.targets?.[e];
      if (t === undefined) continue;
      if (rig.sk.roles[e] === undefined) return { ok: false, error: `this skeleton has no ${effectorName(e)}` };
      targets[e] = toSpace(rig, t);
    }
    const input: SolveInput = { targets, pins: req.pins, balance: req.balance === true, ground: groundIn(rig) };
    const start = readPose(rig);
    const r = req.settle === true ? settle(rig.sk, start, input) : solve(rig.sk, start, input);
    writePose(rig, r.pose);
    return { ok: true, note: noteOf(r, req), pose: docPoseOf(rig, r.pose) };
  }

  /** The node back to its rest pose. */
  static reset(object: Object3D): PoseResult {
    const rig = poseRigOf(object);
    if ("error" in rig) return { ok: false, error: rig.error };
    writePose(rig, restPose(rig.sk));
    return { ok: true, note: "Back in its rest pose." };
  }
}
