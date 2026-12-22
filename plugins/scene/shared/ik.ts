// The humanoid solver: a full-body pose from a few targets (hands, feet, head, hips), each pinnable, with joint limits, then a
// balance pass that keeps the centre of mass over the feet, and an optional settle under gravity. Pure TypeScript over plain
// arrays (no renderer, no three.js), deterministic (fixed iteration counts, no randomness), so the same input gives the same pose
// and the rows run under bun.
//
// How it solves, in the skeleton's space (the root bone's parent's; +Y up):
//  * a pose is local rotations only (and the hips bone's translation), so a bone never changes length, whatever is asked;
//  * each limb (upper arm, forearm, hand; thigh, shin, foot) is solved analytically: the elbow or knee is a hinge whose bend is found
//    in closed form for the distance to the target (clamped to the hinge's range, so an unreachable target straightens the limb toward
//    it), then the upper bone is turned to point at the target with the elbow or knee on its natural side (behind and below for an
//    elbow, in front for a knee), then held to its cone and twist limits;
//  * the pelvis and the spine (spine, chest, upper chest, neck) share a bend toward a head target, and leans toward a hand target the arm can't
//    reach, each bone taking its part of the turn and held to its own cone;
//  * the hips move only when a pinned foot is out of the legs' reach, or for balance; a pinned or targeted foot keeps its turn;
//  * all of it repeats a fixed number of times, then the balance pass moves the hips over the feet and solves again.
import { SEGMENT_MASS, type Role, type RoleMap } from "./humanoid";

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
  /** Hinge: the bend allowed from rest, degrees (positive bends the limb). Cone: the swing allowed, degrees, and the twist range. */
  min?: number;
  max?: number;
  cone?: number;
  twist?: [number, number];
}

// ---- vector and quaternion maths -------------------------------------------------------------------------------
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3, fallback: V3 = [0, 1, 0]): V3 => { const l = len(a); return l < 1e-12 ? fallback : [a[0] / l, a[1] / l, a[2] / l]; };
const dist = (a: V3, b: V3): number => len(sub(a, b));
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const DEG = Math.PI / 180;

const qmul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qconj = (q: Q): Q => [-q[0], -q[1], -q[2], q[3]];
const qnorm = (q: Q): Q => { const l = Math.hypot(q[0], q[1], q[2], q[3]); return l < 1e-12 ? [0, 0, 0, 1] : [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
function qrot(q: Q, v: V3): V3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
const qaxis = (axis: V3, angle: number): Q => { const s = Math.sin(angle / 2); return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)]; };
/** The shortest turn taking direction `a` to direction `b` (both unit). */
function qbetween(a: V3, b: V3): Q {
  const d = dot(a, b);
  if (d < -0.999999) {
    const axis = norm(cross([1, 0, 0], a), norm(cross([0, 1, 0], a)));
    return qaxis(axis, Math.PI);
  }
  const c = cross(a, b);
  return qnorm([c[0], c[1], c[2], 1 + d]);
}
/** `t` of the turn `q` (0: none, 1: all of it). */
function qpart(q: Q, t: number): Q {
  const w = clamp(q[3], -1, 1);
  const s = q[3] < 0 ? -1 : 1;
  const angle = 2 * Math.acos(Math.abs(w));
  const v: V3 = [q[0] * s, q[1] * s, q[2] * s];
  const l = len(v);
  if (l < 1e-12 || angle < 1e-12) return [0, 0, 0, 1];
  return qaxis(scale(v, 1 / l), angle * t);
}
const qangle = (q: Q): number => 2 * Math.acos(clamp(Math.abs(q[3]), 0, 1));
/** The rotation whose matrix has the columns `x`, `y`, `z` (orthonormal). */
function qbasis(x: V3, y: V3, z: V3): Q {
  const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22;
  if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); return qnorm([(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]); }
  if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); return qnorm([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]); }
  if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); return qnorm([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]); }
  const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
  return qnorm([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]);
}
/** A unit vector at right angles to `a`. */
const perpendicular = (a: V3): V3 => norm(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]));
/** `q` split into a twist about `axis` (unit) and the swing after it: q = swing * twist. Angles in radians, the twist signed. */
function swingTwist(q: Q, axis: V3): { swing: Q; twist: number } {
  const p = dot([q[0], q[1], q[2]], axis);
  let tw: Q = [axis[0] * p, axis[1] * p, axis[2] * p, q[3]];
  const l = Math.hypot(tw[0], tw[1], tw[2], tw[3]);
  tw = l < 1e-12 ? [0, 0, 0, 1] : [tw[0] / l, tw[1] / l, tw[2] / l, tw[3] / l];
  let twist = 2 * Math.atan2(dot([tw[0], tw[1], tw[2]], axis), tw[3]);
  if (twist > Math.PI) twist -= 2 * Math.PI;
  if (twist < -Math.PI) twist += 2 * Math.PI;
  return { swing: qmul(q, qconj(tw)), twist };
}

// ---- the skeleton's set-up: limbs, limits, masses -----------------------------------------------------------------
interface Limb { upper: number; lower: number; end: number; hinge: V3; min: number; max: number; leg: boolean; length: number }
interface Limit { bone: number; role: Role; kind: "hinge" | "cone"; axis: V3; min: number; max: number; cone: number }
interface Setup {
  hips: number;
  restPos: V3[];
  restRot: Q[];
  child: number[];
  limbs: Partial<Record<"leftArm" | "rightArm" | "leftLeg" | "rightLeg", Limb>>;
  limits: Limit[];
  limitOf: (Limit | undefined)[];
  spine: number[];
  neckChain: number[];
  /** Forward (the way the figure faces) and the arm's pole, in the hips' and the chest's own frames. */
  fwdHips: V3;
  armPole: V3;
  armPoleBone: number;
  /** Each foot's ankle height above the ground at rest, and the length of a foot. */
  ankle: Partial<Record<"leftFoot" | "rightFoot", number>>;
  footLen: number;
  height: number;
  mass: { bone: number; child: number; m: number }[];
}

const CONE: Partial<Record<Role, [number, number, number]>> = {
  spine: [30, -25, 25], chest: [30, -25, 25], upperChest: [30, -20, 20], neck: [45, -50, 50], head: [50, -60, 60],
  leftShoulder: [25, -15, 15], rightShoulder: [25, -15, 15],
  leftUpperArm: [135, -90, 90], rightUpperArm: [135, -90, 90], leftHand: [80, -40, 40], rightHand: [80, -40, 40],
  leftUpperLeg: [120, -50, 50], rightUpperLeg: [120, -50, 50], leftFoot: [50, -25, 25], rightFoot: [50, -25, 25],
  leftToes: [40, -10, 10], rightToes: [40, -10, 10],
};
const HINGE_MAX = 150 * DEG;
const ITERATIONS = 12;
const BALANCE_ROUNDS = 16;

const setups = new WeakMap<IkSkeleton, Setup>();

function fkRaw(sk: IkSkeleton, rot: readonly Q[], hips: V3, hipsIndex: number): { pos: V3[]; rot: Q[] } {
  const n = sk.bones.length;
  const wp: V3[] = new Array(n), wr: Q[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = sk.bones[i]!;
    const lp = i === hipsIndex ? hips : b.pos;
    if (b.parent < 0) { wr[i] = rot[i]!; wp[i] = lp; }
    else { const pr = wr[b.parent]!; wr[i] = qmul(pr, rot[i]!); wp[i] = add(wp[b.parent]!, qrot(pr, lp)); }
  }
  return { pos: wp, rot: wr };
}

function setupOf(sk: IkSkeleton): Setup {
  const have = setups.get(sk);
  if (have !== undefined) return have;
  const R = sk.roles;
  const hips = R.hips ?? 0;
  const restRot = sk.bones.map((b) => b.rot);
  const rest = fkRaw(sk, restRot, sk.bones[hips]?.pos ?? [0, 0, 0], hips);
  const n = sk.bones.length;
  // Each bone's main child: the one with a role, else the first.
  const child = new Array<number>(n).fill(-1);
  const roleOfBone = new Map<number, Role>();
  for (const [role, i] of Object.entries(R)) if (i !== undefined) roleOfBone.set(i, role as Role);
  for (let i = 0; i < n; i++) {
    const p = sk.bones[i]!.parent;
    if (p < 0) continue;
    if (child[p] === -1 || (roleOfBone.has(i) && !roleOfBone.has(child[p]!))) child[p] = i;
  }
  const up: V3 = [0, 1, 0];
  const lr = R.leftUpperLeg !== undefined && R.rightUpperLeg !== undefined ? sub(rest.pos[R.leftUpperLeg]!, rest.pos[R.rightUpperLeg]!)
    : R.leftUpperArm !== undefined && R.rightUpperArm !== undefined ? sub(rest.pos[R.leftUpperArm]!, rest.pos[R.rightUpperArm]!) : [1, 0, 0] as V3;
  const forward = norm(cross(norm([lr[0], 0, lr[2]], [1, 0, 0]), up), [0, 0, 1]);
  const limbs: Setup["limbs"] = {};
  const limits: Limit[] = [];
  const limitOf: (Limit | undefined)[] = new Array(n).fill(undefined);
  const makeLimb = (key: keyof Setup["limbs"], upper?: number, lower?: number, end?: number) => {
    if (upper === undefined || lower === undefined || end === undefined) return;
    const leg = key.endsWith("Leg");
    const a = rest.pos[upper]!, b = rest.pos[lower]!, c = rest.pos[end]!;
    const lowerDir = norm(sub(c, b));
    const flex = leg ? scale(forward, -1) : forward;
    let hingeW = cross(lowerDir, flex);
    if (len(hingeW) < 1e-6) hingeW = cross(lowerDir, leg ? lr : up);
    hingeW = norm(hingeW);
    const hinge = norm(qrot(qconj(rest.rot[lower]!), hingeW));
    // How bent the limb is at rest (positive about the hinge): the range runs from straight to HINGE_MAX bent.
    const upperDir = norm(sub(b, a));
    const restBend = Math.atan2(dot(cross(upperDir, lowerDir), hingeW), dot(upperDir, lowerDir));
    const limb: Limb = { upper, lower, end, hinge, min: -restBend, max: HINGE_MAX - restBend, leg, length: dist(a, b) + dist(b, c) };
    limbs[key] = limb;
    const lim: Limit = { bone: lower, role: roleOfBone.get(lower)!, kind: "hinge", axis: hinge, min: limb.min, max: limb.max, cone: 0 };
    limits.push(lim);
    limitOf[lower] = lim;
  };
  makeLimb("leftArm", R.leftUpperArm, R.leftLowerArm, R.leftHand);
  makeLimb("rightArm", R.rightUpperArm, R.rightLowerArm, R.rightHand);
  makeLimb("leftLeg", R.leftUpperLeg, R.leftLowerLeg, R.leftFoot);
  makeLimb("rightLeg", R.rightUpperLeg, R.rightLowerLeg, R.rightFoot);
  for (const [role, c] of Object.entries(CONE) as [Role, [number, number, number]][]) {
    const i = R[role];
    if (i === undefined) continue;
    const ch = child[i]!;
    // The twist axis: toward the bone's main child, or (a hand, a foot with no child) along the bone itself.
    const along = ch >= 0 ? sk.bones[ch]!.pos : qrot(qconj(sk.bones[i]!.rot), sk.bones[i]!.pos);
    const lim: Limit = { bone: i, role, kind: "cone", axis: norm(along, [0, 1, 0]), min: c[1] * DEG, max: c[2] * DEG, cone: c[0] * DEG };
    limits.push(lim);
    limitOf[i] = lim;
  }
  const spine = (["spine", "chest", "upperChest"] as const).map((r) => R[r]).filter((i): i is number => i !== undefined);
  const neckChain = [...spine, ...(R.neck !== undefined ? [R.neck] : [])];
  const fwdHips = norm(qrot(qconj(rest.rot[hips]!), forward));
  const armPoleBone = R.upperChest ?? R.chest ?? R.spine ?? hips;
  const armPole = norm(qrot(qconj(rest.rot[armPoleBone]!), norm(add(scale(forward, -1), scale(up, -0.6)))));
  const footY = (["leftFoot", "rightFoot"] as const).map((f) => (R[f] !== undefined ? rest.pos[R[f]!]![1] : Infinity));
  const lowest = Math.min(0, ...rest.pos.map((p) => p[1]));
  const ankle: Setup["ankle"] = {};
  if (R.leftFoot !== undefined) ankle.leftFoot = Math.max(0, footY[0]! - lowest);
  if (R.rightFoot !== undefined) ankle.rightFoot = Math.max(0, footY[1]! - lowest);
  const top = R.head !== undefined ? rest.pos[R.head]![1] : Math.max(...rest.pos.map((p) => p[1]));
  const height = Math.max(0.1, (top - lowest) * 1.1);
  const mass: Setup["mass"] = [];
  for (const [role, m] of Object.entries(SEGMENT_MASS) as [Role, number][]) {
    const i = R[role];
    if (i !== undefined) mass.push({ bone: i, child: child[i]!, m });
  }
  const s: Setup = { hips, restPos: rest.pos, restRot: rest.rot, child, limbs, limits, limitOf, spine, neckChain, fwdHips, armPole, armPoleBone, ankle, footLen: height * 0.15, height, mass };
  setups.set(sk, s);
  return s;
}

// ---- the pose ---------------------------------------------------------------------------------------------------
export function restPose(sk: IkSkeleton): Pose {
  const hips = sk.roles.hips ?? 0;
  return { rot: sk.bones.map((b) => [...b.rot] as Q), hips: [...(sk.bones[hips]?.pos ?? [0, 0, 0])] as V3 };
}
const clonePose = (p: Pose): Pose => ({ rot: p.rot.map((q) => [...q] as Q), hips: [...p.hips] as V3 });

/** World (skeleton space) positions and rotations of every bone. */
export function fk(sk: IkSkeleton, pose: Pose): { pos: V3[]; rot: Q[] } {
  return fkRaw(sk, pose.rot, pose.hips, setupOf(sk).hips);
}

function effectorBone(sk: IkSkeleton, e: Effector): number | undefined {
  return sk.roles[e];
}
export function effectorPos(sk: IkSkeleton, pose: Pose, e: Effector): V3 {
  const i = effectorBone(sk, e);
  if (i === undefined) throw new Error(`this skeleton has no ${e}`);
  return fk(sk, pose).pos[i]!;
}

export function limitsOf(sk: IkSkeleton): JointLimit[] {
  return setupOf(sk).limits.map((l) => (l.kind === "hinge"
    ? { bone: l.bone, role: l.role, kind: "hinge" as const, min: l.min / DEG, max: l.max / DEG }
    : { bone: l.bone, role: l.role, kind: "cone" as const, cone: l.cone / DEG, twist: [l.min / DEG, l.max / DEG] as [number, number] }));
}

/** How far a local rotation is past its limit, degrees. */
function excessOf(l: Limit, rel: Q): number {
  const { swing, twist } = swingTwist(rel, l.axis);
  const swingDeg = qangle(swing) / DEG;
  if (l.kind === "hinge") return Math.max(swingDeg, (twist - l.max) / DEG, (l.min - twist) / DEG, 0);
  return Math.max(swingDeg - l.cone / DEG, (twist - l.max) / DEG, (l.min - twist) / DEG, 0);
}
/** A local rotation brought inside its limit (relative to rest), as the local rotation. */
function clampLimit(l: Limit, rest: Q, local: Q): Q {
  const rel = qmul(qconj(rest), local);
  const { swing, twist } = swingTwist(rel, l.axis);
  const t = clamp(twist, l.min, l.max);
  let sw: Q = swing;
  if (l.kind === "hinge") sw = [0, 0, 0, 1];
  else {
    const a = qangle(swing);
    if (a > l.cone) sw = qpart(swing, l.cone / a);
  }
  return qnorm(qmul(rest, qmul(sw, qaxis(l.axis, t))));
}

/** The most any joint is past its limit, in degrees (0 when every joint is within). */
export function limitExcess(sk: IkSkeleton, pose: Pose): number {
  const s = setupOf(sk);
  let worst = 0;
  for (const l of s.limits) worst = Math.max(worst, excessOf(l, qmul(qconj(sk.bones[l.bone]!.rot), pose.rot[l.bone]!)));
  return worst;
}

export function centerOfMass(sk: IkSkeleton, pose: Pose): V3 {
  return comOf(setupOf(sk), fk(sk, pose).pos);
}
function comOf(s: Setup, pos: V3[]): V3 {
  let m = 0;
  let c: V3 = [0, 0, 0];
  for (const seg of s.mass) {
    const at = seg.child >= 0 ? scale(add(pos[seg.bone]!, pos[seg.child]!), 0.5) : pos[seg.bone]!;
    c = add(c, scale(at, seg.m));
    m += seg.m;
  }
  return m > 0 ? scale(c, 1 / m) : pos[s.hips]!;
}

// ---- the support polygon ----------------------------------------------------------------------------------------
function hull(points: [number, number][]): [number, number][] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const crossZ = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) { while (lower.length >= 2 && crossZ(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]!; while (upper.length >= 2 && crossZ(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
/** Whether (x, z) is inside a counter-clockwise convex polygon, at least `margin` from every edge. */
function insidePoly(poly: [number, number][], x: number, z: number, margin = 0): boolean {
  if (poly.length < 3) return false;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i]!, [bx, bz] = poly[(i + 1) % poly.length]!;
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 1e-12) continue;
    if (((bx - ax) * (z - az) - (bz - az) * (x - ax)) / l < margin) return false;
  }
  return true;
}
function nearestOnPoly(poly: [number, number][], x: number, z: number): [number, number] {
  if (poly.length === 1) return poly[0]!;
  let best: [number, number] = poly[0]!, bd = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i]!, [bx, bz] = poly[(i + 1) % poly.length]!;
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = l2 < 1e-12 ? 0 : clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1);
    const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(px - x, pz - z);
    if (d < bd) { bd = d; best = [px, pz]; }
  }
  return best;
}

const FEET = ["leftFoot", "rightFoot"] as const;
/** The support polygon of the feet that are down (their sole within 3 cm of the ground), in x and z. */
function supportOf(sk: IkSkeleton, s: Setup, w: { pos: V3[]; rot: Q[] }, ground: number): [number, number][] {
  const pts: [number, number][] = [];
  const half = s.height * 0.028;
  for (const f of FEET) {
    const i = sk.roles[f];
    if (i === undefined) continue;
    const p = w.pos[i]!;
    if (p[1] - (s.ankle[f] ?? 0) > ground + 0.03) continue;
    const toes = sk.roles[f === "leftFoot" ? "leftToes" : "rightToes"];
    const fwd = qrot(w.rot[s.hips]!, s.fwdHips);
    let toe: V3 = toes !== undefined ? w.pos[toes]! : add(p, scale(norm([fwd[0], 0, fwd[2]], [0, 0, 1]), s.footLen * 0.75));
    if (dist([toe[0], 0, toe[2]], [p[0], 0, p[2]]) < 1e-6) toe = add(p, [0, 0, s.footLen * 0.75]);
    const along = norm([toe[0] - p[0], 0, toe[2] - p[2]], [0, 0, 1]);
    const side: V3 = [along[2] * half, 0, -along[0] * half];
    const heel = sub(p, scale(along, s.footLen * 0.2));
    for (const q of [add(heel, side), sub(heel, side), add(toe, side), sub(toe, side)]) pts.push([q[0], q[2]]);
  }
  return hull(pts);
}

// ---- the solve ----------------------------------------------------------------------------------------------------
interface Goals { pos: Partial<Record<Effector, V3>>; keepRot: Partial<Record<Effector, Q>>; hipsFixed: boolean; hipsXZ?: [number, number] }

class Work {
  w: { pos: V3[]; rot: Q[] };
  constructor(readonly sk: IkSkeleton, readonly s: Setup, readonly pose: Pose) { this.w = fk(sk, pose); }
  refresh(): void { this.w = fkRaw(this.sk, this.pose.rot, this.pose.hips, this.s.hips); }
  parentRot(i: number): Q { const p = this.sk.bones[i]!.parent; return p < 0 ? [0, 0, 0, 1] : this.w.rot[p]!; }
  parentPos(i: number): V3 { const p = this.sk.bones[i]!.parent; return p < 0 ? [0, 0, 0] : this.w.pos[p]!; }
  /** Sets bone `i`'s world rotation (its local follows), held to its limit. */
  setWorldRot(i: number, q: Q): void {
    let local = qnorm(qmul(qconj(this.parentRot(i)), q));
    const l = this.s.limitOf[i];
    if (l !== undefined) local = clampLimit(l, this.sk.bones[i]!.rot, local);
    this.pose.rot[i] = local;
  }
  /** Moves the hips bone to a world position. */
  setHipsWorld(p: V3): void {
    this.pose.hips = qrot(qconj(this.parentRot(this.s.hips)), sub(p, this.parentPos(this.s.hips)));
  }
}

/** Turns the chain's bones, each a share, so the world point of bone `end` goes toward `goal`. */
function bendChain(k: Work, chain: readonly number[], end: number, goal: V3): void {
  for (let j = 0; j < chain.length; j++) {
    const b = chain[j]!;
    const base = k.w.pos[b]!;
    const from = sub(k.w.pos[end]!, base), to = sub(goal, base);
    if (len(from) < 1e-9 || len(to) < 1e-9) continue;
    const turn = qpart(qbetween(norm(from), norm(to)), 1 / (chain.length - j));
    k.setWorldRot(b, qmul(turn, k.w.rot[b]!));
    k.refresh();
  }
}

/** Solves one limb so its end reaches `goal` (or points straight at it when it can't). */
function solveLimb(k: Work, limb: Limb, goal: V3, pole: V3): void {
  const { sk } = k;
  const A = k.w.pos[limb.upper]!;
  const rl = sk.bones[limb.lower]!.rot;
  const lp = sk.bones[limb.lower]!.pos, w = sk.bones[limb.end]!.pos, h = limb.hinge;
  const u = qrot(qconj(rl), lp);
  const D = sub(goal, A);
  const Dl = len(D);
  const p = dot(u, h) * dot(w, h), q = dot(u, w) - p, r = dot(u, cross(h, w));
  const M = Math.hypot(q, r);
  const reachAt = (t: number) => Math.sqrt(Math.max(0, dot(u, u) + dot(w, w) + 2 * (p + q * Math.cos(t) + r * Math.sin(t))));
  let theta = clamp(0, limb.min, limb.max);
  if (M > 1e-12) {
    const c = (Dl * Dl - dot(u, u) - dot(w, w)) / 2 - p;
    const phi = Math.atan2(r, q), alpha = Math.acos(clamp(c / M, -1, 1));
    const wrap = (t: number) => { let x = t; while (x > Math.PI) x -= 2 * Math.PI; while (x <= -Math.PI) x += 2 * Math.PI; return x; };
    const cands = [wrap(phi + alpha), wrap(phi - alpha)];
    const inRange = cands.filter((t) => t >= limb.min - 1e-9 && t <= limb.max + 1e-9);
    if (inRange.length > 0) theta = clamp(inRange.reduce((a, b) => (Math.abs(b - limb.min) > Math.abs(a - limb.min) ? b : a)), limb.min, limb.max);
    else {
      const clamped = cands.map((t) => clamp(t, limb.min, limb.max));
      theta = clamped.reduce((a, b) => (Math.abs(reachAt(b) - Dl) < Math.abs(reachAt(a) - Dl) ? b : a));
    }
  }
  const lowerLocal = qnorm(qmul(rl, qaxis(h, theta)));
  const eU = add(lp, qrot(lowerLocal, w));
  const kU = qrot(rl, h);
  const e = norm(eU);
  let kp = sub(kU, scale(e, dot(kU, e)));
  kp = len(kp) < 1e-9 ? perpendicular(e) : norm(kp);
  const ek = cross(e, kp);
  const d = Dl < 1e-9 ? norm(qrot(k.w.rot[limb.upper]!, eU)) : scale(D, 1 / Dl);
  let pp = sub(pole, scale(d, dot(pole, d)));
  if (len(pp) < 1e-6) { const kn = sub(k.w.pos[limb.lower]!, A); pp = sub(kn, scale(d, dot(kn, d))); }
  if (len(pp) < 1e-6) pp = perpendicular(d);
  const side = dot(lp, ek);
  const X = scale(norm(pp), side < 0 ? -1 : 1);
  const H = norm(cross(X, d));
  const Fl = qbasis(e, kp, ek), Fw = qbasis(d, H, cross(d, H));
  k.setWorldRot(limb.upper, qmul(Fw, qconj(Fl)));
  k.pose.rot[limb.lower] = lowerLocal;
  k.refresh();
}

function keepWorldRot(k: Work, bone: number | undefined, q: Q | undefined): void {
  if (bone === undefined || q === undefined) return;
  k.setWorldRot(bone, q);
  k.refresh();
}

function run(k: Work, g: Goals): void {
  const { sk, s } = k;
  const R = sk.roles;
  for (let it = 0; it < ITERATIONS; it++) {
    // The hips: where they were asked to be (or the balance pass's place on the ground).
    if (g.pos.hips !== undefined) k.setHipsWorld(g.pos.hips);
    else if (g.hipsXZ !== undefined) { const h = k.w.pos[s.hips]!; k.setHipsWorld([g.hipsXZ[0], h[1], g.hipsXZ[1]]); }
    k.refresh();
    // The spine shares the head's bend, and leans toward a hand the arm can't reach.
    // The pelvis tips too (a bend at the hip joints), so a deep reach of the head is not all in the back.
    if (g.pos.head !== undefined && R.head !== undefined && s.neckChain.length > 0) bendChain(k, [s.hips, ...s.neckChain], R.head, g.pos.head);
    for (const [hand, key] of [["leftHand", "leftArm"], ["rightHand", "rightArm"]] as const) {
      const goal = g.pos[hand], limb = s.limbs[key];
      if (goal === undefined || limb === undefined || s.spine.length === 0) continue;
      const shoulder = k.w.pos[limb.upper]!;
      const off = dist(goal, shoulder) - limb.length * 0.995;
      if (off <= 0) continue;
      const want = sub(goal, scale(norm(sub(goal, shoulder)), limb.length * 0.99));
      bendChain(k, s.spine, limb.upper, add(shoulder, scale(sub(want, shoulder), 0.5)));
    }
    // A pinned foot out of the legs' reach brings the hips down to it (or toward it, when they may move freely).
    if (g.pos.hips === undefined) {
      for (const [foot, key] of [["leftFoot", "leftLeg"], ["rightFoot", "rightLeg"]] as const) {
        const goal = g.pos[foot], limb = s.limbs[key];
        if (goal === undefined || limb === undefined || g.hipsFixed) continue;
        const top = k.w.pos[limb.upper]!;
        const reach = limb.length * 0.999;
        const d = sub(goal, top);
        if (len(d) <= reach) continue;
        const hp = k.w.pos[s.hips]!;
        if (g.hipsXZ !== undefined) {
          const flat = Math.hypot(d[0], d[2]);
          const v = flat < reach ? Math.sqrt(reach * reach - flat * flat) : 0;
          const drop = -d[1] - v;
          if (drop > 0) k.setHipsWorld([hp[0], hp[1] - drop, hp[2]]);
        } else k.setHipsWorld(add(hp, scale(norm(d), len(d) - reach)));
        k.refresh();
      }
    }
    // The limbs, legs first (the hips are where they will stay this round), then the arms.
    const legPole = qrot(k.w.rot[s.hips]!, s.fwdHips);
    for (const [foot, key] of [["leftFoot", "leftLeg"], ["rightFoot", "rightLeg"]] as const) {
      const goal = g.pos[foot], limb = s.limbs[key];
      if (goal === undefined || limb === undefined) continue;
      solveLimb(k, limb, goal, legPole);
      keepWorldRot(k, R[foot], g.keepRot[foot]);
    }
    const armPole = qrot(k.w.rot[s.armPoleBone]!, s.armPole);
    for (const [hand, key] of [["leftHand", "leftArm"], ["rightHand", "rightArm"]] as const) {
      const goal = g.pos[hand], limb = s.limbs[key];
      if (goal === undefined || limb === undefined) continue;
      solveLimb(k, limb, goal, armPole);
      keepWorldRot(k, R[hand], g.keepRot[hand]);
    }
  }
}

function goalsOf(sk: IkSkeleton, w: { pos: V3[]; rot: Q[] }, input: SolveInput): Goals {
  const g: Goals = { pos: {}, keepRot: {}, hipsFixed: false };
  for (const e of EFFECTORS) {
    const i = sk.roles[e];
    if (i === undefined) continue;
    const t = input.targets?.[e];
    if (t !== undefined && t.every((x) => Number.isFinite(x))) g.pos[e] = [t[0], t[1], t[2]];
    else if (input.pins?.[e] === true) g.pos[e] = w.pos[i]!;
    // A foot or a hand that is held keeps its turn in the world (a planted foot stays flat).
    if (g.pos[e] !== undefined && e !== "head" && e !== "hips") g.keepRot[e] = w.rot[i]!;
  }
  g.hipsFixed = g.pos.hips !== undefined;
  return g;
}

function finish(k: Work, g: Goals, ground: number): SolveResult {
  const { sk, s } = k;
  k.refresh();
  const residual: SolveResult["residual"] = {};
  for (const e of EFFECTORS) {
    const goal = g.pos[e], i = sk.roles[e];
    if (goal !== undefined && i !== undefined) residual[e] = dist(k.w.pos[i]!, goal);
  }
  const com = comOf(s, k.w.pos);
  const support = supportOf(sk, s, k.w, ground);
  return { pose: k.pose, residual, com, support, inside: insidePoly(support, com[0], com[2]) };
}

function balanced(k: Work, g: Goals, ground: number): void {
  const { sk, s } = k;
  if (g.hipsFixed) return;
  let hipsXZ: [number, number] | undefined;
  for (let round = 0; round < BALANCE_ROUNDS; round++) {
    const com = comOf(s, k.w.pos);
    const poly = supportOf(sk, s, k.w, ground);
    if (poly.length < 3 || insidePoly(poly, com[0], com[2], 0.005)) return;
    // Aim a little inside: toward the polygon's middle from its nearest edge point.
    const near = nearestOnPoly(poly, com[0], com[2]);
    const mid = poly.reduce<[number, number]>((a, p) => [a[0] + p[0] / poly.length, a[1] + p[1] / poly.length], [0, 0]);
    const inward = norm([mid[0] - near[0], 0, mid[1] - near[1]], [0, 0, 0]);
    const aim: [number, number] = [near[0] + inward[0] * 0.015, near[1] + inward[2] * 0.015];
    const h = k.w.pos[s.hips]!;
    hipsXZ = [h[0] + (aim[0] - com[0]) * 1.1, h[2] + (aim[1] - com[2]) * 1.1];
    run(k, { ...g, hipsXZ });
  }
}

export function solve(sk: IkSkeleton, pose: Pose, input: SolveInput): SolveResult {
  const s = setupOf(sk);
  const ground = input.ground ?? 0;
  const k = new Work(sk, s, clonePose(pose));
  const g = goalsOf(sk, k.w, input);
  run(k, g);
  if (input.balance === true) balanced(k, g, ground);
  return finish(k, g, ground);
}

/** A small position-based relax under gravity with ground contact: free limbs hang, the body comes down onto its feet. */
export function settle(sk: IkSkeleton, pose: Pose, input: SolveInput): SolveResult {
  const s = setupOf(sk);
  const ground = input.ground ?? 0;
  const k = new Work(sk, s, clonePose(pose));
  const g = goalsOf(sk, k.w, input);
  const R = sk.roles;
  // 1. Each free limb hangs: its joints as particles under gravity, the upper end held, the bones' lengths kept, nothing below the ground.
  const hang = (limb: Limb): V3 => {
    const pts: V3[] = [k.w.pos[limb.upper]!, k.w.pos[limb.lower]!, k.w.pos[limb.end]!];
    const lens = [dist(pts[0]!, pts[1]!), dist(pts[1]!, pts[2]!)];
    const step = s.height * 0.02;
    for (let it = 0; it < 60; it++) {
      for (let j = 1; j < pts.length; j++) pts[j] = [pts[j]![0], pts[j]![1] - step, pts[j]![2]];
      for (let pass = 0; pass < 4; pass++) {
        for (let j = 0; j < lens.length; j++) {
          const a = pts[j]!, b = pts[j + 1]!;
          const d = sub(b, a), l = len(d);
          if (l < 1e-12) continue;
          const corr = scale(d, (l - lens[j]!) / l);
          if (j === 0) pts[1] = sub(b, corr);
          else { pts[j] = add(a, scale(corr, 0.5)); pts[j + 1] = sub(b, scale(corr, 0.5)); }
        }
        for (let j = 1; j < pts.length; j++) if (pts[j]![1] < ground) pts[j] = [pts[j]![0], ground, pts[j]![2]];
      }
    }
    return pts[2]!;
  };
  const armPole = qrot(k.w.rot[s.armPoleBone]!, s.armPole);
  for (const [hand, key] of [["leftHand", "leftArm"], ["rightHand", "rightArm"]] as const) {
    const limb = s.limbs[key];
    if (limb === undefined || g.pos[hand] !== undefined) continue;
    solveLimb(k, limb, hang(limb), armPole);
  }
  const legPole = qrot(k.w.rot[s.hips]!, s.fwdHips);
  for (const [foot, key] of [["leftFoot", "leftLeg"], ["rightFoot", "rightLeg"]] as const) {
    const limb = s.limbs[key];
    if (limb === undefined || g.pos[foot] !== undefined) continue;
    solveLimb(k, limb, hang(limb), legPole);
    // A free foot comes down level: its rest turn under the shin.
    const i = R[foot];
    if (i !== undefined) { k.pose.rot[i] = [...sk.bones[i]!.rot] as Q; k.refresh(); }
  }
  // 2. With no foot held, the body comes down until its lowest sole meets the ground (or up, when a foot is below it).
  const soles = FEET.filter((f) => R[f] !== undefined).map((f) => ({ f, y: k.w.pos[R[f]!]![1] - (s.ankle[f] ?? 0) }));
  if (soles.length > 0 && !FEET.some((f) => g.pos[f] !== undefined) && !g.hipsFixed) {
    const low = Math.min(...soles.map((x) => x.y));
    const h = k.w.pos[s.hips]!;
    k.setHipsWorld([h[0], h[1] - (low - ground), h[2]]);
    k.refresh();
  }
  // 3. Feet at or near the ground stand on it (held there), then the solve with balance.
  const next: SolveInput = { ...input, targets: { ...input.targets }, pins: { ...input.pins }, balance: true };
  for (const f of FEET) {
    const i = R[f];
    if (i === undefined || g.pos[f] !== undefined) continue;
    const p = k.w.pos[i]!, sole = p[1] - (s.ankle[f] ?? 0);
    if (sole < ground + 0.05) next.targets![f] = [p[0], ground + (s.ankle[f] ?? 0), p[2]];
  }
  const g2 = goalsOf(sk, k.w, next);
  run(k, g2);
  balanced(k, g2, ground);
  return finish(k, g2, ground);
}
