// The humanoid solver: a full-body pose from a few targets (hands, feet, head, hips), each pinnable, with joint limits, then a
// balance pass that keeps the centre of mass over the feet, and an optional settle under gravity. Pure TypeScript over plain
// arrays (no renderer, no three.js), deterministic, so the same input gives the same pose and the rows run under bun.
import type { Role, RoleMap } from "./humanoid";

export type V3 = [number, number, number];
export type Q = [number, number, number, number];

export interface IkBone {
  name: string;
  /** The parent's index, or -1. A parent always comes before its children. */
  parent: number;
  /** Rest translation and rotation, in the parent's space. */
  pos: V3;
  rot: Q;
}
export interface IkSkeleton {
  bones: IkBone[];
  roles: RoleMap;
}
/** A pose: every bone's rotation in its parent's space, and the hips bone's translation in its parent's space. */
export interface Pose {
  rot: Q[];
  hips: V3;
}
export const EFFECTORS = ["leftHand", "rightHand", "leftFoot", "rightFoot", "head", "hips"] as const;
export type Effector = (typeof EFFECTORS)[number];

export interface SolveInput {
  /** Where effectors go, in the skeleton's space (the root bone's parent's). */
  targets?: Partial<Record<Effector, V3>>;
  /** Effectors held where they are (or at their target). */
  pins?: Partial<Record<Effector, boolean>>;
  /** Keep the centre of mass over the support of the pinned or grounded feet, by moving the hips. */
  balance?: boolean;
  /** The ground's height. Default 0. */
  ground?: number;
}
export interface SolveResult {
  pose: Pose;
  /** How far each targeted or pinned effector ended from where it was asked to be, in metres. */
  residual: Partial<Record<Effector, number>>;
  /** The centre of mass, and the support polygon (x, z) it was balanced over (empty with no foot down). */
  com: V3;
  support: [number, number][];
  /** Whether the centre of mass is over the support polygon. */
  inside: boolean;
}

export interface JointLimit {
  bone: number;
  role: Role;
  kind: "hinge" | "cone";
  /** Hinge: the bend allowed, degrees. Cone: the swing allowed, degrees, and the twist range. */
  min?: number;
  max?: number;
  cone?: number;
  twist?: [number, number];
}

const notYet = (what: string): never => { throw new Error(`${what} is not built yet`); };

export function restPose(_sk: IkSkeleton): Pose { return notYet("restPose"); }
/** World (skeleton space) positions and rotations of every bone. */
export function fk(_sk: IkSkeleton, _pose: Pose): { pos: V3[]; rot: Q[] } { return notYet("fk"); }
export function effectorPos(_sk: IkSkeleton, _pose: Pose, _e: Effector): V3 { return notYet("effectorPos"); }
export function limitsOf(_sk: IkSkeleton): JointLimit[] { return notYet("limitsOf"); }
/** The most any joint is past its limit, in degrees (0 when every joint is within). */
export function limitExcess(_sk: IkSkeleton, _pose: Pose): number { return notYet("limitExcess"); }
export function centerOfMass(_sk: IkSkeleton, _pose: Pose): V3 { return notYet("centerOfMass"); }
export function solve(_sk: IkSkeleton, _pose: Pose, _input: SolveInput): SolveResult { return notYet("solve"); }
/** A small position-based relax under gravity with ground contact: free limbs hang, the body comes down onto its feet. */
export function settle(_sk: IkSkeleton, _pose: Pose, _input: SolveInput): SolveResult { return notYet("settle"); }
