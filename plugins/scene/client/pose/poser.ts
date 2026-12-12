// The panel's posing: one node at a time, its humanoid skeleton read (shared/pose-rig.ts), target handles for the hands, feet, head
// and hips, the solver run on every move of a handle (shared/ik.ts) and the pose written to the scene only when the handle is let go.
// Rigging an unrigged mesh (shared/rig.ts) lives here too, so the person's Rig button and the bot's scene_rig run the same steps.
import type { Object3D } from "three";
import type { Effector, V3 } from "../../shared/ik";
import type { DocPose } from "../../shared/doc";

export type PoseResult = { ok: true; note: string; pose?: DocPose } | { ok: false; error: string };
export interface PoseRequest { targets?: Partial<Record<Effector, V3>>; pins?: Partial<Record<Effector, boolean>>; balance?: boolean; settle?: boolean }

const notYet = (what: string): never => { throw new Error(`${what} is not built yet`); };

export class Poser {
  /** Whether the node's object can be posed (a humanoid skeleton), or why not. */
  static why(_object: Object3D): string | undefined { return notYet("Poser.why"); }
  /** Whether the node holds one unrigged mesh the Rig button can rig. */
  static canRig(_object: Object3D): boolean { return notYet("Poser.canRig"); }
  /** Rigs the node's one unrigged mesh: the rigged object to put in its place (a SkinnedMesh with its bones), or why not. */
  static rig(_object: Object3D): { ok: true; object: Object3D; note: string } | { ok: false; error: string } { return notYet("Poser.rig"); }
  /** Solves for `req` on the node's object and returns the pose for the document. */
  static pose(_object: Object3D, _req: PoseRequest): PoseResult { return notYet("Poser.pose"); }
  /** The node back to its rest pose. */
  static reset(_object: Object3D): PoseResult { return notYet("Poser.reset"); }
}
