// Every string the Pose bar shows, in the window's language (locales/).
import { t } from "../strings";
import type { Effector } from "../../shared/ik";

/** A handle's name in what a pose says to the bot, whatever the window's language. */
export const SAID: Record<Effector, string> = { leftHand: "left hand", rightHand: "right hand", leftFoot: "left foot", rightFoot: "right foot", head: "head", hips: "hips" };

export const P = {
  get pose() { return t("scene.pose.pose"); },
  get poseTitle() { return t("scene.pose.poseTitle"); },
  get bar() { return t("scene.pose.bar"); },
  effectors: {
    get leftHand() { return t("scene.pose.effectors.leftHand"); },
    get rightHand() { return t("scene.pose.effectors.rightHand"); },
    get leftFoot() { return t("scene.pose.effectors.leftFoot"); },
    get rightFoot() { return t("scene.pose.effectors.rightFoot"); },
    get head() { return t("scene.pose.effectors.head"); },
    get hips() { return t("scene.pose.effectors.hips"); },
  } satisfies Record<Effector, string>,
  get pins() { return t("scene.pose.pins"); },
  pin: (name: string) => t("scene.pose.pin", { name: name.toLowerCase() }),
  get balance() { return t("scene.pose.balance"); },
  get balanceTitle() { return t("scene.pose.balanceTitle"); },
  get settle() { return t("scene.pose.settle"); },
  get settleTitle() { return t("scene.pose.settleTitle"); },
  get reset() { return t("scene.pose.reset"); },
  get resetTitle() { return t("scene.pose.resetTitle"); },
  get rig() { return t("scene.pose.rig"); },
  get rigTitle() { return t("scene.pose.rigTitle"); },
  get rigging() { return t("scene.pose.rigging"); },
  get canRig() { return t("scene.pose.canRig"); },
  get pick() { return t("scene.pose.pick"); },
  get loading() { return t("scene.pose.loading"); },
  nothing: (why: string) => t("scene.pose.nothing", { why }),
  get hint() { return t("scene.pose.hint"); },
  get noView() { return t("scene.pose.noView"); },
  rigged: (file: string) => `Rigged and saved as ${file}.`,
  // What a pose or a rig says (to the person in the panel, and to the bot through its tools).
  atTarget: (what: string) => `the ${what} is at its target`,
  short: (what: string, m: string) => `the ${what} stopped ${m} m short of its target (out of reach)`,
  settled: "it settled onto its feet",
  weightOver: "its weight is over its feet",
  weightNotOver: "its weight is not over its feet",
  posed: "posed",
  noMesh: "there is no single unrigged mesh here to rig",
  riggedWith: (n: number) => `Rigged with ${n} bones; it can be posed now.`,
  noEffector: (what: string) => `this skeleton has no ${what}`,
  atRest: "Back in its rest pose.",
};
