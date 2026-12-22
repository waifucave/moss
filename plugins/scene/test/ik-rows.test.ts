// The humanoid solver's rows (shared/ik.ts) and the humanoid map's (shared/humanoid.ts), on skeletons built by code (test/figures.ts)
// and on the alpha figure's VRM read as a file.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_ROLES, mapHumanoid, vrmHumanBones } from "../shared/humanoid";
import { centerOfMass, effectorPos, fk, limitExcess, restPose, settle, solve, type IkSkeleton, type Pose, type SolveResult, type V3 } from "../shared/ik";
import { humanoid, humanoid60, lcg } from "./figures";

const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const finite = (p: Pose) => [...p.rot.flat(), ...p.hips].every((n) => Number.isFinite(n));
/** Every bone's length (its distance from its parent) in a pose. */
const lengths = (sk: IkSkeleton, p: Pose) => { const w = fk(sk, p).pos; return sk.bones.map((b, i) => (b.parent < 0 ? 0 : dist(w[i]!, w[b.parent]!))); };
/** Whether (x, z) lies inside a convex polygon (either winding). */
function inside(poly: readonly [number, number][], x: number, z: number): boolean {
  if (poly.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i]!, [bx, bz] = poly[(i + 1) % poly.length]!;
    const c = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    if (Math.abs(c) < 1e-12) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
}
const FEET = { leftFoot: true, rightFoot: true } as const;

describe("the solver", () => {
  test("a reachable hand target is reached within 1 cm", () => {
    const sk = humanoid();
    const target: V3 = [0.35, 1.15, 0.35];
    const r = solve(sk, restPose(sk), { targets: { leftHand: target }, pins: FEET });
    expect(dist(effectorPos(sk, r.pose, "leftHand"), target)).toBeLessThan(0.01);
    expect(r.residual.leftHand!).toBeLessThan(0.01);
  });

  test("pinned feet stay within 1 mm while a hand moves, even far enough to bend the spine", () => {
    const sk = humanoid();
    const rest = restPose(sk);
    const feet0 = [effectorPos(sk, rest, "leftFoot"), effectorPos(sk, rest, "rightFoot")];
    let pose = rest;
    for (const t of [[0.35, 1.15, 0.35], [0.1, 0.9, 0.5], [0.6, 1.6, 0.2], [-0.2, 1.3, 0.6], [0.3, 0.6, 0.45]] as V3[]) {
      pose = solve(sk, pose, { targets: { rightHand: t }, pins: FEET }).pose;
      expect(dist(effectorPos(sk, pose, "leftFoot"), feet0[0]!)).toBeLessThan(0.001);
      expect(dist(effectorPos(sk, pose, "rightFoot"), feet0[1]!)).toBeLessThan(0.001);
    }
  });

  test("an unreachable target straightens the limb toward it: no NaN, no stretching, and the miss is reported", () => {
    const sk = humanoid();
    const rest = restPose(sk);
    const target: V3 = [3, 1.4, 2];
    const r = solve(sk, rest, { targets: { leftHand: target }, pins: { ...FEET, hips: true } });
    expect(finite(r.pose)).toBe(true);
    const before = lengths(sk, rest), after = lengths(sk, r.pose);
    after.forEach((l, i) => expect(Math.abs(l - before[i]!)).toBeLessThan(1e-6));
    expect(r.residual.leftHand!).toBeGreaterThan(1);
    expect(Number.isFinite(r.residual.leftHand!)).toBe(true);
    // The arm points at the target, straight: shoulder, elbow and hand in a line.
    const w = fk(sk, r.pose).pos, roles = sk.roles;
    const s = w[roles.leftUpperArm!]!, e = w[roles.leftLowerArm!]!, h = w[roles.leftHand!]!;
    expect(dist(s, h)).toBeCloseTo(dist(s, e) + dist(e, h), 4);
    const toT = [target[0] - s[0], target[1] - s[1], target[2] - s[2]], toH = [h[0] - s[0], h[1] - s[1], h[2] - s[2]];
    const cos = (toT[0]! * toH[0]! + toT[1]! * toH[1]! + toT[2]! * toH[2]!) / (Math.hypot(...toT) * Math.hypot(...toH));
    expect(cos).toBeGreaterThan(Math.cos((5 * Math.PI) / 180));
    // A target on the shoulder itself (no direction to point in) is no NaN either.
    expect(finite(solve(sk, rest, { targets: { leftHand: s as V3 } }).pose)).toBe(true);
  });

  test("joint limits are never exceeded, over many targets, near and far", () => {
    const sk = humanoid();
    const rnd = lcg(7);
    let pose = restPose(sk);
    for (let i = 0; i < 40; i++) {
      const p = (cx: number, cy: number, cz: number, spread: number): V3 => [cx + (rnd() - 0.5) * spread, cy + (rnd() - 0.5) * spread, cz + (rnd() - 0.5) * spread];
      const r = solve(sk, pose, {
        targets: { leftHand: p(0.4, 1.2, 0.2, 2), rightHand: p(-0.4, 1.2, 0.2, 2), head: p(0, 1.5, 0.1, 0.8), leftFoot: p(0.15, 0.1, 0.1, 0.6), rightFoot: p(-0.15, 0.1, -0.1, 0.6) },
        balance: i % 2 === 0,
      });
      expect(finite(r.pose)).toBe(true);
      expect(limitExcess(sk, r.pose)).toBeLessThan(0.01);
      pose = r.pose;
    }
  });

  test("the spine shares the bend: reaching the head forward turns spine, chest and neck, none alone", () => {
    const sk = humanoid();
    const r = solve(sk, restPose(sk), { targets: { head: [0, 1.45, 0.3] }, pins: { ...FEET, hips: true } });
    const angle = (q: readonly number[]) => (2 * Math.acos(Math.min(1, Math.abs(q[3]!))) * 180) / Math.PI;
    const turns = (["spine", "chest", "neck"] as const).map((role) => angle(r.pose.rot[sk.roles[role]!]!));
    const total = turns.reduce((a, b) => a + b, 0);
    for (const t of turns) {
      expect(t).toBeGreaterThan(2);
      expect(t / total).toBeLessThan(0.7);
    }
    expect(r.residual.head!).toBeLessThan(0.02);
  });

  test("balance on keeps the centre of mass over the feet; balance off can leave it outside", () => {
    const sk = humanoid();
    const reach = { targets: { head: [0, 1.25, 0.55] as V3, leftHand: [0.25, 1.0, 0.85] as V3, rightHand: [-0.25, 1.0, 0.85] as V3 }, pins: FEET };
    const off: SolveResult = solve(sk, restPose(sk), { ...reach, balance: false });
    const on: SolveResult = solve(sk, restPose(sk), { ...reach, balance: true });
    const comOff = centerOfMass(sk, off.pose), comOn = centerOfMass(sk, on.pose);
    expect(off.support.length).toBeGreaterThanOrEqual(3);
    expect(inside(off.support, comOff[0], comOff[2])).toBe(false);
    expect(off.inside).toBe(false);
    expect(inside(on.support, comOn[0], comOn[2])).toBe(true);
    expect(on.inside).toBe(true);
    expect(dist(on.com, comOn)).toBeLessThan(1e-9);
    // The feet stayed pinned while the hips moved back.
    const rest = restPose(sk);
    expect(dist(effectorPos(sk, on.pose, "leftFoot"), effectorPos(sk, rest, "leftFoot"))).toBeLessThan(0.001);
    expect(effectorPos(sk, on.pose, "hips")[2]).toBeLessThan(effectorPos(sk, off.pose, "hips")[2]);
  });

  test("the same input gives the same pose, on the same skeleton and on one built again", () => {
    const input = { targets: { leftHand: [0.3, 1.0, 0.4] as V3, head: [0.05, 1.5, 0.15] as V3, rightFoot: [-0.2, 0.15, 0.2] as V3 }, pins: { leftFoot: true }, balance: true };
    const a = solve(humanoid(), restPose(humanoid()), input);
    const b = solve(humanoid(), restPose(humanoid()), input);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    const sk = humanoid60();
    expect(JSON.stringify(solve(sk, restPose(sk), input))).toBe(JSON.stringify(solve(sk, restPose(sk), input)));
  });

  test("settle brings a figure held in the air down onto its feet, which stay on the ground, and lets the free arms hang", () => {
    const sk = humanoid();
    const lifted: Pose = { ...restPose(sk), hips: [0, 1.2, 0] };
    const r = settle(sk, lifted, {});
    expect(finite(r.pose)).toBe(true);
    const restFootY = effectorPos(sk, restPose(sk), "leftFoot")[1];
    for (const foot of ["leftFoot", "rightFoot"] as const) {
      const y = effectorPos(sk, r.pose, foot)[1];
      expect(y).toBeGreaterThan(restFootY - 0.001);
      expect(y).toBeLessThan(restFootY + 0.01);
    }
    const w = fk(sk, r.pose).pos;
    expect(w[sk.roles.leftHand!]![1]).toBeLessThan(w[sk.roles.leftUpperArm!]![1] - 0.2);
    expect(limitExcess(sk, r.pose)).toBeLessThan(0.01);
  });
});

describe("the humanoid map", () => {
  test("the alpha figure's VRM (read as a file): its own humanoid list names all 19 core bones", () => {
    const bytes = readFileSync(join(import.meta.dir, "..", "..", "moss", "plugins", "alpha-figure", "vrm", "alpha.vrm"));
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + bytes.readUInt32LE(12))));
    const names: string[] = json.nodes.map((n: { name?: string }) => n.name ?? "");
    const m = mapHumanoid(names, vrmHumanBones(json));
    expect(m.missing).toEqual([]);
    for (const role of CORE_ROLES) expect(names[m.roles[role]!]).toBe(json.nodes[json.extensions.VRMC_vrm.humanoid.humanBones[role].node].name);
  });

  test("Mixamo's names, fingers and ends left alone", () => {
    const names = ["Armature", "mixamorig:Hips", "mixamorig:Spine", "mixamorig:Spine1", "mixamorig:Spine2", "mixamorig:Neck", "mixamorig:Head", "mixamorig:HeadTop_End",
      ...["Left", "Right"].flatMap((s) => [`mixamorig:${s}Shoulder`, `mixamorig:${s}Arm`, `mixamorig:${s}ForeArm`, `mixamorig:${s}Hand`, `mixamorig:${s}HandIndex1`, `mixamorig:${s}HandThumb2`,
        `mixamorig:${s}UpLeg`, `mixamorig:${s}Leg`, `mixamorig:${s}Foot`, `mixamorig:${s}ToeBase`, `mixamorig:${s}Toe_End`])];
    const m = mapHumanoid(names);
    expect(m.missing).toEqual([]);
    const at = (role: keyof typeof m.roles) => names[m.roles[role]!];
    expect(at("hips")).toBe("mixamorig:Hips");
    expect(at("chest")).toBe("mixamorig:Spine1");
    expect(at("upperChest")).toBe("mixamorig:Spine2");
    expect(at("leftUpperArm")).toBe("mixamorig:LeftArm");
    expect(at("leftLowerArm")).toBe("mixamorig:LeftForeArm");
    expect(at("rightHand")).toBe("mixamorig:RightHand");
    expect(at("rightUpperLeg")).toBe("mixamorig:RightUpLeg");
    expect(at("rightLowerLeg")).toBe("mixamorig:RightLeg");
    expect(at("leftToes")).toBe("mixamorig:LeftToeBase");
  });

  test("other common names (VRoid's, Blender's, Unreal's) and the rig's own role names", () => {
    const vroid = ["J_Bip_C_Hips", "J_Bip_C_Spine", "J_Bip_C_Chest", "J_Bip_C_UpperChest", "J_Bip_C_Neck", "J_Bip_C_Head",
      ...["L", "R"].flatMap((s) => [`J_Bip_${s}_Shoulder`, `J_Bip_${s}_UpperArm`, `J_Bip_${s}_LowerArm`, `J_Bip_${s}_Hand`, `J_Bip_${s}_UpperLeg`, `J_Bip_${s}_LowerLeg`, `J_Bip_${s}_Foot`, `J_Bip_${s}_ToeBase`])];
    expect(mapHumanoid(vroid).missing).toEqual([]);
    expect(vroid[mapHumanoid(vroid).roles.rightLowerArm!]).toBe("J_Bip_R_LowerArm");
    const blender = ["pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head", ...["l", "r"].flatMap((s) => [`clavicle_${s}`, `upperarm_${s}`, `lowerarm_${s}`, `hand_${s}`, `thigh_${s}`, `calf_${s}`, `foot_${s}`, `ball_${s}`])];
    const b = mapHumanoid(blender);
    expect(b.missing).toEqual([]);
    expect(blender[b.roles.leftUpperLeg!]).toBe("thigh_l");
    expect(blender[b.roles.rightShoulder!]).toBe("clavicle_r");
    const own = humanoid().bones.map((x) => x.name);
    const o = mapHumanoid(own);
    expect(o.missing).toEqual([]);
    for (const role of CORE_ROLES) expect(own[o.roles[role]!]).toBe(role);
  });

  test("a skeleton with no legs names what is missing", () => {
    expect(mapHumanoid(["Hips", "Spine", "Head"]).missing).toContain("leftUpperLeg");
  });
});
