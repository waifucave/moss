// Every string the Pose bar shows.
import type { Effector } from "../../shared/ik";

export const P = {
  pose: "Pose",
  bar: "Pose",
  effectors: { leftHand: "Left hand", rightHand: "Right hand", leftFoot: "Left foot", rightFoot: "Right foot", head: "Head", hips: "Hips" } satisfies Record<Effector, string>,
  pin: (name: string) => `Pin ${name.toLowerCase()}`,
  balance: "Balance",
  settle: "Settle",
  reset: "Reset",
  rig: "Rig",
} as const;
