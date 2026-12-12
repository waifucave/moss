// The Pose bar of the 3D panel: pins for the hands, feet, head and hips, Balance, Settle, Reset, and Rig for an unrigged mesh.
import type { Object3D } from "three";
import type { ApplyResult } from "../../shared/contract";
import type { SceneNode } from "../../shared/doc";
import type { Op } from "../../shared/ops";

export interface PoseCtx {
  node: SceneNode | undefined;
  object: Object3D | undefined;
  send(op: Op): Promise<ApplyResult | undefined>;
  say(message: string | null): void;
  /** Rigs the node's mesh and saves it as a new file (the panel's: the files plugin writes it). */
  rig(): Promise<void>;
}

export function PoseBar(_props: { ctx: PoseCtx }): never {
  throw new Error("the Pose bar is not built yet");
}
