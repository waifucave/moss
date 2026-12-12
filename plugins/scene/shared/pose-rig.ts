// The solver's skeleton read from three.js objects, and poses written back to them and to the scene document. A model's bones may
// be a SkinnedMesh's Bones or plain nodes (a VRM made of parts); they are found by their humanoid roles. No renderer.
import type { Object3D } from "three";
import type { DocPose } from "./doc";
import type { IkSkeleton, Pose } from "./ik";

export interface PoseRig {
  sk: IkSkeleton;
  /** The objects of `sk.bones`, in its order. */
  objects: Object3D[];
  /** The space the solver works in: the root bone's parent. */
  space: Object3D;
}

const notYet = (what: string): never => { throw new Error(`${what} is not built yet`); };

/** The humanoid skeleton under `root` (its rest pose kept on the objects the first time), or why there is none. */
export function poseRigOf(_root: Object3D): PoseRig | { error: string } { return notYet("poseRigOf"); }
/** The pose the objects hold now. */
export function readPose(_rig: PoseRig): Pose { return notYet("readPose"); }
/** Puts a pose on the objects. */
export function writePose(_rig: PoseRig, _pose: Pose): void { notYet("writePose"); }
/** The pose as the document keeps it: only the bones it moved from rest, rounded. */
export function docPoseOf(_rig: PoseRig, _pose: Pose): DocPose { return notYet("docPoseOf"); }
/** The document's pose on the objects under `root` (undefined: the rest pose). Returns how many bones it set. */
export function applyDocPose(_root: Object3D, _pose: DocPose | undefined): number { return notYet("applyDocPose"); }
