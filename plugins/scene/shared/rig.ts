// Rigging an unrigged humanoid mesh: a template humanoid skeleton fitted to the mesh's shape, automatic skin weights (at most four
// bones a vertex, summing to 1), and the result as a SkinnedMesh whose bones are named by role (shared/humanoid.ts), so the glTF the
// scene writes keeps its skin. No renderer.
//
// The fit reads the mesh in horizontal slices (+Y up, the figure facing +Z, its left at +X, as glTF and VRM 1.0 have it):
//  * the crotch is the top of the run of slices where the legs are two pieces either side of the middle;
//  * the arms are the parts out past the torso's own width (the torso measured below the armpits, where nothing else touches it);
//    each arm's root ring gives the shoulder joint, its farthest point the hand's end, and its centre line the elbow and the wrist;
//  * the neck is the narrowest slice above the shoulders; the knees and ankles are the legs' centres at their heights.
// A joint can be put by hand (`markers`), and the rest are fitted around it.
//
// The weights: each vertex belongs to a region (a leg, an arm, or the trunk and head, by the same slices), and takes the four nearest
// bones of that region by distance to each bone's segment, weighted by the inverse fourth power of the distance: a leg never moves
// with an arm, and the joints blend.
import { Bone, type BufferGeometry, Float32BufferAttribute, type Mesh, Skeleton, SkinnedMesh, Uint16BufferAttribute } from "three";
import { CORE_ROLES, type Role } from "./humanoid";
import type { V3 } from "./ik";

export interface Fit {
  /** Each role's joint, in the mesh's own space. */
  joints: Partial<Record<Role, V3>>;
  /** The roles in parent order, and each one's parent role. */
  order: Role[];
  parent: Partial<Record<Role, Role | null>>;
  /** What the slices found, for the weights: the middle's x, the crotch's height, the figure's height, the torso's half width by height. */
  shape: { cx: number; crotch: number; height: number; minY: number; armEdge: (y: number) => number; armFrom: number };
}

const PARENT: Readonly<Partial<Record<Role, Role | null>>> = {
  hips: null, spine: "hips", chest: "spine", neck: "chest", head: "neck",
  leftShoulder: "chest", leftUpperArm: "leftShoulder", leftLowerArm: "leftUpperArm", leftHand: "leftLowerArm",
  rightShoulder: "chest", rightUpperArm: "rightShoulder", rightLowerArm: "rightUpperArm", rightHand: "rightLowerArm",
  leftUpperLeg: "hips", leftLowerLeg: "leftUpperLeg", leftFoot: "leftLowerLeg", leftToes: "leftFoot",
  rightUpperLeg: "hips", rightLowerLeg: "rightUpperLeg", rightFoot: "rightLowerLeg", rightToes: "rightFoot",
};
const ORDER: readonly Role[] = [
  "hips", "spine", "chest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand", "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes", "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
];
const BINS = 96;

interface Cluster { lo: number; hi: number; cx: number; cz: number; n: number }

/** The mesh's vertices as flat x, y, z arrays. */
function points(g: BufferGeometry): { x: Float64Array; y: Float64Array; z: Float64Array; n: number } {
  const p = g.getAttribute("position");
  const n = p.count;
  const x = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = p.getX(i); y[i] = p.getY(i); z[i] = p.getZ(i); }
  return { x, y, z, n };
}

/** `p` and the points where the mesh's triangles cross each slice's middle height (`BINS` slices from `minY` over `H`). */
function withSlices(g: BufferGeometry, p: ReturnType<typeof points>, minY: number, H: number): ReturnType<typeof points> {
  const pos = g.getAttribute("position");
  const idx = g.getIndex();
  const tris = idx !== null ? idx.count / 3 : pos.count / 3;
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  const v = (k: number) => (idx !== null ? idx.getX(k) : k);
  const step = H / BINS;
  const fill = H * 0.004;
  const cut: number[] = [];
  for (let t = 0; t < tris; t++) {
    const a = v(3 * t), b = v(3 * t + 1), c = v(3 * t + 2);
    const P3 = [[pos.getX(a), pos.getY(a), pos.getZ(a)], [pos.getX(b), pos.getY(b), pos.getZ(b)], [pos.getX(c), pos.getY(c), pos.getZ(c)]] as const;
    const lo = Math.min(P3[0][1], P3[1][1], P3[2][1]), hi = Math.max(P3[0][1], P3[1][1], P3[2][1]);
    const first = Math.max(0, Math.ceil((lo - minY) / step - 0.5)), last = Math.min(BINS - 1, Math.floor((hi - minY) / step - 0.5));
    for (let bin = first; bin <= last; bin++) {
      const y = minY + (bin + 0.5) * step;
      for (let e = 0; e < 3; e++) {
        const A = P3[e]!, B = P3[(e + 1) % 3]!;
        if ((A[1] - y) * (B[1] - y) > 0 || A[1] === B[1]) continue;
        const f = (y - A[1]) / (B[1] - A[1]);
        cut.push(A[0] + (B[0] - A[0]) * f, A[2] + (B[2] - A[2]) * f);
      }
      // The triangle's piece of the slice's outline, filled in so an outline's points leave no gap along x or z.
      if (cut.length >= 4) {
        const [x0, z0, x1, z1] = cut as [number, number, number, number];
        const pieces = Math.min(32, Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / fill)));
        for (let k = 0; k <= pieces; k++) { const f = k / pieces; xs.push(x0 + (x1 - x0) * f); ys.push(y); zs.push(z0 + (z1 - z0) * f); }
      }
      cut.length = 0;
    }
  }
  const n = p.n + xs.length;
  const x = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n);
  x.set(p.x); y.set(p.y); z.set(p.z);
  x.set(xs, p.n); y.set(ys, p.n); z.set(zs, p.n);
  return { x, y, z, n };
}

/** The pieces of one slice along x: runs of vertices with no gap wider than `gap` between them. */
function clustersOf(xs: number[], zs: number[], gap: number): Cluster[] {
  if (xs.length === 0) return [];
  const idx = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const out: Cluster[] = [];
  let cur: Cluster | undefined;
  let sx = 0, sz = 0;
  for (const i of idx) {
    const x = xs[i]!;
    if (cur === undefined || x - cur.hi > gap) {
      if (cur !== undefined) { cur.cx = sx / cur.n; cur.cz = sz / cur.n; out.push(cur); }
      cur = { lo: x, hi: x, cx: 0, cz: 0, n: 0 };
      sx = 0; sz = 0;
    }
    cur.hi = x; cur.n++; sx += x; sz += zs[i]!;
  }
  cur!.cx = sx / cur!.n; cur!.cz = sz / cur!.n;
  out.push(cur!);
  return out;
}

const lerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const NOT_A_PERSON = "this mesh doesn't look like a person standing (+Y up, facing +Z)";

/** The template skeleton fitted to a standing humanoid mesh (+Y up, facing +Z); `markers` move joints by hand. */
export function fitHumanoid(geometry: BufferGeometry, markers: Partial<Record<Role, V3>> = {}): Fit | { error: string } {
  let P = points(geometry);
  if (P.n < 50) return { error: `${NOT_A_PERSON}: it has too few points` };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < P.n; i++) { minX = Math.min(minX, P.x[i]!); maxX = Math.max(maxX, P.x[i]!); minY = Math.min(minY, P.y[i]!); maxY = Math.max(maxY, P.y[i]!); }
  const H = maxY - minY;
  if (!(H > 0)) return { error: `${NOT_A_PERSON}: it is flat` };
  // The surface read at every slice's middle height as well as at its vertices: a long face (a limb's side) has vertices only
  // at its ends, so the slices between would see nothing of it.
  P = withSlices(geometry, P, minY, H);
  const binOf = (y: number) => Math.min(BINS - 1, Math.max(0, Math.floor(((y - minY) / H) * BINS)));
  const yOf = (b: number) => minY + ((b + 0.5) / BINS) * H;
  const bx: number[][] = Array.from({ length: BINS }, () => []), bz: number[][] = Array.from({ length: BINS }, () => []);
  for (let i = 0; i < P.n; i++) { const b = binOf(P.y[i]!); bx[b]!.push(P.x[i]!); bz[b]!.push(P.z[i]!); }
  const gap = H * 0.012;
  const slices = bx.map((xs, b) => clustersOf(xs, bz[b]!, gap));
  // The legs: slices in the lower part with a piece either side of the middle and none across it.
  let cx = (minX + maxX) / 2;
  const split = (b: number, mid: number) => { const c = slices[b]!; return c.some((k) => k.hi < mid) && c.some((k) => k.lo > mid) && !c.some((k) => k.lo <= mid && k.hi >= mid); };
  let lo = -1, hi = -1;
  for (let b = binOf(minY + 0.08 * H); b <= binOf(minY + 0.62 * H); b++) {
    if (split(b, cx)) { if (lo < 0) lo = b; hi = b; } else if (lo >= 0) break;
  }
  if (lo < 0 || hi - lo < BINS * 0.08) return { error: `${NOT_A_PERSON}: no two legs were found` };
  // The middle, again, from the legs: halfway between the two pieces nearest the middle, in the run's middle slice.
  const legSides = (b: number) => {
    const c = slices[b]!;
    const left = c.filter((k) => k.lo > cx).sort((a, z) => a.cx - z.cx)[0];
    const right = c.filter((k) => k.hi < cx).sort((a, z) => z.cx - a.cx)[0];
    return { left, right };
  };
  const midRun = legSides(Math.round((lo + hi) / 2));
  if (midRun.left !== undefined && midRun.right !== undefined) cx = (midRun.left.cx + midRun.right.cx) / 2;
  const crotch = yOf(hi) + 0.5 * (H / BINS);
  // The torso's width above the crotch, where the arms don't touch it; the arms are whatever reaches past it.
  const centre = (b: number) => slices[b]!.find((k) => k.lo <= cx && k.hi >= cx) ?? slices[b]!.slice().sort((a, z) => Math.abs(a.cx - cx) - Math.abs(z.cx - cx))[0];
  const widths: number[] = [];
  for (let b = hi + 1; b < BINS; b++) { const c = centre(b); widths.push(c === undefined ? 0 : Math.max(cx - c.lo, c.hi - cx)); }
  // Followed up from the crotch, the torso's width may only grow a little (or halve) from one slice to the next: where an arm joins it (a
  // jump), or past the shoulders, the last width that grew gently is kept.
  const half: number[] = new Array(BINS).fill(0);
  let last = widths.find((w) => w > 0.02 * H) ?? H * 0.1;
  let chestW = last;
  for (let b = hi + 1; b < BINS; b++) {
    const w = widths[b - hi - 1]!;
    if (w >= last * 0.5 && w <= last * 1.1 + 0.004 * H) last = w;
    half[b] = last;
    chestW = Math.max(chestW, last);
  }
  for (let b = 0; b <= hi; b++) half[b] = half[hi + 1] ?? last;
  const halfWidth = (y: number) => half[binOf(y)]!;
  const armFrom = crotch + 0.1 * H;
  // An arm's point: past the torso's width there and well out from the middle (a head is narrower than the chest).
  const armEdge = (y: number) => Math.max(halfWidth(y), 0.85 * chestW) + H * 0.012;
  const isArm = (i: number, side: 1 | -1) => P.y[i]! > armFrom && (P.x[i]! - cx) * side > armEdge(P.y[i]!);
  const joints: Partial<Record<Role, V3>> = {};
  // The arms.
  let topOfArms = -Infinity;
  for (const side of [1, -1] as const) {
    const name = side === 1 ? "left" : "right";
    const arm: number[] = [];
    for (let i = 0; i < P.n; i++) if (isArm(i, side)) arm.push(i);
    if (arm.length < 12) return { error: `${NOT_A_PERSON}: no ${name} arm was found` };
    // The root ring: the arm's points nearest the torso.
    let minOut = Infinity;
    for (const i of arm) minOut = Math.min(minOut, (P.x[i]! - cx) * side);
    let rx = 0, ry = 0, rz = 0, rn = 0;
    for (const i of arm) if ((P.x[i]! - cx) * side < minOut + H * 0.04) { rx += P.x[i]!; ry += P.y[i]!; rz += P.z[i]!; rn++; }
    const root: V3 = [rx / rn, ry / rn, rz / rn];
    let tip: V3 = root, far = -1;
    for (const i of arm) { const d = Math.hypot(P.x[i]! - root[0], P.y[i]! - root[1], P.z[i]! - root[2]); if (d > far) { far = d; tip = [P.x[i]!, P.y[i]!, P.z[i]!]; } }
    for (const i of arm) topOfArms = Math.max(topOfArms, (P.x[i]! - cx) * side < minOut + H * 0.04 ? P.y[i]! : -Infinity);
    // A point on the arm's centre line at a share of the way from the root to the tip: the middle of the arm's points there.
    const axis: V3 = [tip[0] - root[0], tip[1] - root[1], tip[2] - root[2]];
    const L2 = axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2;
    const along = (t: number): V3 => {
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (const i of arm) {
        const s = ((P.x[i]! - root[0]) * axis[0] + (P.y[i]! - root[1]) * axis[1] + (P.z[i]! - root[2]) * axis[2]) / L2;
        if (Math.abs(s - t) < 0.035) { sx += P.x[i]!; sy += P.y[i]!; sz += P.z[i]!; n++; }
      }
      return n > 0 ? [sx / n, sy / n, sz / n] : lerp(root, tip, t);
    };
    joints[`${name}UpperArm`] = [cx + side * Math.max(minOut - 0.025 * H, 0.6 * minOut), root[1], root[2]];
    joints[`${name}LowerArm`] = along(0.42);
    joints[`${name}Hand`] = along(0.76);
  }
  // The neck: the narrowest slice between the arms' top and the head's top.
  let neckBin = binOf(topOfArms) + 1, narrow = Infinity;
  for (let b = binOf(topOfArms) + 1; b < binOf(maxY - 0.04 * H); b++) {
    const c = centre(b);
    if (c === undefined) continue;
    const w = c.hi - c.lo;
    if (w < narrow) { narrow = w; neckBin = b; }
  }
  const zAt = (b: number) => centre(Math.min(BINS - 1, Math.max(0, b)))?.cz ?? 0;
  const neckY = Math.max(yOf(neckBin), topOfArms + 0.01 * H);
  const shoulderY = (joints.leftUpperArm![1] + joints.rightUpperArm![1]) / 2;
  joints.hips = [cx, crotch + 0.04 * H, zAt(binOf(crotch + 0.04 * H))];
  joints.neck = [cx, Math.min(neckY, shoulderY + 0.04 * H), zAt(binOf(Math.min(neckY, shoulderY + 0.04 * H)))];
  joints.head = [cx, Math.min(maxY - 0.03 * H, neckY + 0.035 * H), zAt(binOf(neckY + 0.035 * H))];
  if (joints.head[1] <= joints.neck[1]) joints.head = [cx, joints.neck[1] + 0.02 * H, joints.neck[2]];
  const spineY = joints.hips[1] + (joints.neck[1] - joints.hips[1]) * 0.25, chestY = joints.hips[1] + (joints.neck[1] - joints.hips[1]) * 0.6;
  joints.spine = [cx, spineY, zAt(binOf(spineY))];
  joints.chest = [cx, chestY, zAt(binOf(chestY))];
  for (const name of ["left", "right"] as const) {
    const ua = joints[`${name}UpperArm`]!;
    joints[`${name}Shoulder`] = [cx + (ua[0] - cx) * 0.3, Math.min(ua[1], joints.neck[1] - 0.01 * H), ua[2]];
  }
  // The legs: each side's piece's centre at the hip, knee and ankle heights.
  const legAt = (y: number, side: 1 | -1): V3 | undefined => {
    const b = binOf(y);
    const c = slices[b]!.filter((k) => (k.cx - cx) * side > 0).sort((a, z) => Math.abs(a.cx - cx) - Math.abs(z.cx - cx))[0];
    return c === undefined ? undefined : [c.cx, y, c.cz];
  };
  for (const [name, side] of [["left", 1], ["right", -1]] as const) {
    const top = legAt(crotch - 0.02 * H, side), ankle = legAt(minY + 0.05 * H, side);
    if (top === undefined || ankle === undefined) return { error: `${NOT_A_PERSON}: the ${name} leg couldn't be followed down` };
    joints[`${name}UpperLeg`] = [top[0], crotch - 0.01 * H, top[2]];
    const kneeY = (crotch + ankle[1]) / 2;
    joints[`${name}LowerLeg`] = legAt(kneeY, side) ?? lerp(top, ankle, 0.5);
    joints[`${name}Foot`] = ankle;
    // The toes, when the foot reaches forward of the ankle.
    let fz = -Infinity, fx = 0, fy = 0;
    for (let i = 0; i < P.n; i++) if (P.y[i]! < minY + 0.06 * H && (P.x[i]! - cx) * side > 0 && P.z[i]! > fz) { fz = P.z[i]!; fx = P.x[i]!; fy = P.y[i]!; }
    if (fz - ankle[2] > 0.05 * H) joints[`${name}Toes`] = [ankle[0] + (fx - ankle[0]) * 0.3, Math.max(minY + 0.01 * H, fy * 0 + minY + 0.02 * H), ankle[2] + (fz - ankle[2]) * 0.7];
  }
  for (const [role, at] of Object.entries(markers) as [Role, V3][]) if (at !== undefined && at.every(Number.isFinite)) joints[role] = [at[0], at[1], at[2]];
  const order = ORDER.filter((r) => joints[r] !== undefined);
  const missing = CORE_ROLES.filter((r) => joints[r] === undefined);
  if (missing.length > 0) return { error: `${NOT_A_PERSON}: no place was found for ${missing.join(", ")}` };
  const parent: Partial<Record<Role, Role | null>> = {};
  for (const r of order) parent[r] = PARENT[r] ?? null;
  return { joints, order, parent, shape: { cx, crotch, height: H, minY, armEdge, armFrom } };
}

/** Each bone's segment: its joint to its child's (a hand, a foot, the head or the toes: a short way on). */
function segments(fit: Fit): { a: V3; b: V3 }[] {
  const H = fit.shape.height;
  return fit.order.map((role) => {
    const a = fit.joints[role]!;
    const child = fit.order.find((r) => fit.parent[r] === role && !/Shoulder$/.test(r) && !(role === "hips" && /UpperLeg$/.test(r)));
    if (child !== undefined) return { a, b: fit.joints[child]! };
    const p = fit.parent[role];
    if (role === "head") return { a, b: [a[0], a[1] + 0.1 * H, a[2]] };
    if (/Toes$/.test(role)) return { a, b: [a[0], a[1], a[2] + 0.03 * H] };
    if (/Foot$/.test(role)) return { a, b: [a[0], a[1] - 0.03 * H, a[2] + 0.1 * H] };
    if (p !== null && p !== undefined) { const pa = fit.joints[p]!; return { a, b: lerp(pa, a, 1.45) }; }
    return { a, b: a };
  });
}

function segDist(px: number, py: number, pz: number, a: V3, b: V3): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const l2 = dx * dx + dy * dy + dz * dz;
  let t = l2 < 1e-18 ? 0 : ((px - a[0]) * dx + (py - a[1]) * dy + (pz - a[2]) * dz) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - a[0] - dx * t, py - a[1] - dy * t, pz - a[2] - dz * t);
}

/** Skin weights of `geometry` for the fitted skeleton: four bone indices (into `fit.order`) and four weights a vertex. */
export function skinWeights(geometry: BufferGeometry, fit: Fit): { index: Uint16Array; weight: Float32Array } {
  const P = points(geometry);
  const segs = segments(fit);
  const at = (r: Role) => fit.order.indexOf(r);
  const pick = (roles: Role[]) => roles.map(at).filter((i) => i >= 0);
  const region = {
    trunk: pick(["hips", "spine", "chest", "neck", "head", "leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftUpperLeg", "rightUpperLeg"]),
    left: { leg: pick(["hips", "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes"]), arm: pick(["chest", "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand"]) },
    right: { leg: pick(["hips", "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes"]), arm: pick(["chest", "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand"]) },
  };
  const { cx, crotch, height: H, armEdge, armFrom } = fit.shape;
  const index = new Uint16Array(P.n * 4), weight = new Float32Array(P.n * 4);
  const eps = H * 0.004;
  const best = [0, 0, 0, 0], bestD = [0, 0, 0, 0];
  for (let v = 0; v < P.n; v++) {
    const x = P.x[v]!, y = P.y[v]!, z = P.z[v]!;
    const side = x >= cx ? region.left : region.right;
    const out = Math.abs(x - cx);
    const allowed = y < crotch ? side.leg : y > armFrom && out > armEdge(y) ? side.arm : region.trunk;
    let k = 0;
    for (const s of allowed) {
      const d = segDist(x, y, z, segs[s]!.a, segs[s]!.b);
      // Kept sorted, nearest first, four at most.
      let j = Math.min(k, 3);
      if (k >= 4 && d >= bestD[3]!) continue;
      while (j > 0 && bestD[j - 1]! > d) { if (j < 4) { best[j] = best[j - 1]!; bestD[j] = bestD[j - 1]!; } j--; }
      best[j] = s; bestD[j] = d;
      if (k < 4) k++;
    }
    let sum = 0;
    const w = [0, 0, 0, 0];
    for (let j = 0; j < k; j++) { w[j] = 1 / (bestD[j]! + eps) ** 4; sum += w[j]!; }
    for (let j = 0; j < 4; j++) {
      index[v * 4 + j] = j < k ? best[j]! : 0;
      weight[v * 4 + j] = j < k && sum > 0 ? w[j]! / sum : 0;
    }
    // Rounded so the four sum to 1 exactly in float32: the largest takes the remainder.
    const s4 = weight[v * 4]! + weight[v * 4 + 1]! + weight[v * 4 + 2]! + weight[v * 4 + 3]!;
    weight[v * 4] = weight[v * 4]! + (1 - s4);
  }
  return { index, weight };
}

/** The mesh rigged: a SkinnedMesh over a copy of the geometry (with skin attributes) bound to a new skeleton fitted to it, its bones
 *  under it. The mesh's own place, name and material are kept. */
export function rigMesh(mesh: Mesh, markers?: Partial<Record<Role, V3>>): { ok: true; mesh: SkinnedMesh; fit: Fit } | { ok: false; error: string } {
  if ((mesh as { isSkinnedMesh?: boolean }).isSkinnedMesh === true) return { ok: false, error: "this mesh is rigged already" };
  if (Array.isArray(mesh.material)) return { ok: false, error: "this mesh is made of more than one material, which the rig doesn't take yet" };
  const fit = fitHumanoid(mesh.geometry, markers);
  if ("error" in fit) return { ok: false, error: fit.error };
  const geometry = mesh.geometry.clone();
  const { index, weight } = skinWeights(geometry, fit);
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(index, 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(weight, 4));
  const bones = fit.order.map((role) => { const b = new Bone(); b.name = role; return b; });
  fit.order.forEach((role, i) => {
    const p = fit.parent[role];
    const at = fit.joints[role]!;
    if (p === null || p === undefined) bones[i]!.position.set(...at);
    else {
      const pa = fit.joints[p]!;
      bones[i]!.position.set(at[0] - pa[0], at[1] - pa[1], at[2] - pa[2]);
      bones[fit.order.indexOf(p)]!.add(bones[i]!);
    }
  });
  const skinned = new SkinnedMesh(geometry, mesh.material);
  skinned.name = mesh.name;
  skinned.position.copy(mesh.position);
  skinned.quaternion.copy(mesh.quaternion);
  skinned.scale.copy(mesh.scale);
  skinned.add(bones[0]!);
  skinned.updateMatrixWorld(true);
  skinned.bind(new Skeleton(bones));
  return { ok: true, mesh: skinned, fit };
}
