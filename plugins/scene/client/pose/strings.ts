// Every string the Pose bar shows.
import type { Effector } from "../../shared/ik";

export const P = {
  pose: "Pose",
  poseTitle: "Pose a figure: drag the round handles on its hands, feet, head and hips",
  bar: "Pose",
  effectors: { leftHand: "Left hand", rightHand: "Right hand", leftFoot: "Left foot", rightFoot: "Right foot", head: "Head", hips: "Hips" } satisfies Record<Effector, string>,
  pins: "Hold in place",
  pin: (name: string) => `Pin ${name.toLowerCase()}`,
  balance: "Balance",
  balanceTitle: "Keep its weight over its feet by moving the hips",
  settle: "Settle",
  settleTitle: "Let the free arms and legs hang and stand it on the ground",
  reset: "Reset",
  resetTitle: "Back to the pose its file has",
  rig: "Rig",
  rigTitle: "Give this mesh a skeleton and skin weights, saved as a new file beside it",
  rigging: "Rigging…",
  canRig: "This mesh has no skeleton yet. Rig gives it one (it should stand facing front, arms out or down).",
  pick: "Pick a model in the list to pose it.",
  loading: "The model is still loading.",
  nothing: (why: string) => `Nothing to pose here: ${why}.`,
  hint: "Drag a handle; let go to keep the pose.",
  noView: "Posing a figure needs the 3D view, which needs graphics acceleration.",
  rigged: (file: string) => `Rigged and saved as ${file}.`,
} as const;
