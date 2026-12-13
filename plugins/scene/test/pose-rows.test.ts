// Posing a model in the panel's objects (shared/pose-rig.ts, client/pose/poser.ts) and the pose in the scene document (shared/doc.ts,
// the `setPose` operation): the alpha figure's VRM read as a file and parsed as the panel parses it, and a mannequin rigged by code.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Group, Vector3, type Object3D } from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { exportObject } from "../client/export";
import { parseModel } from "../client/model-load";
import { Poser } from "../client/pose/poser";
import { docBytes, emptyDoc } from "../shared/doc";
import { applyOp } from "../shared/ops";
import { applyDocPose, poseRigOf } from "../shared/pose-rig";
import { mannequin } from "./figures";

const VRM = join(import.meta.dir, "..", "..", "moss", "plugins", "alpha-figure", "vrm", "alpha.vrm");
const alpha = async (): Promise<Object3D> => parseModel("home/Mac/alpha.vrm", new Uint8Array(readFileSync(VRM)));
const worldOf = (root: Object3D, name: string): Vector3 => { root.updateMatrixWorld(true); return root.getObjectByName(name)!.getWorldPosition(new Vector3()); };

describe("posing a model", () => {
  test("the alpha figure's VRM has a humanoid skeleton to pose; a sphere has none and says so", async () => {
    const rig = poseRigOf(await alpha());
    if ("error" in rig) throw new Error(rig.error);
    expect(Object.keys(rig.sk.roles).length).toBeGreaterThanOrEqual(19);
    expect(rig.objects.length).toBe(rig.sk.bones.length);
    expect(Poser.why(await alpha())).toBeUndefined();
    expect(Poser.why(new Group())).toMatch(/skeleton|humanoid|bones/i);
  });

  test("a hand target moves the hand there; the pose goes to the document small and comes back on a fresh copy the same", async () => {
    const root = await alpha();
    const hand0 = worldOf(root, "leftHand");
    const target: [number, number, number] = [hand0.x - 0.25, hand0.y - 0.3, hand0.z + 0.3];
    const r = Poser.pose(root, { targets: { leftHand: target }, pins: { leftFoot: true, rightFoot: true } });
    if (!r.ok) throw new Error(r.error);
    expect(worldOf(root, "leftHand").distanceTo(new Vector3(...target))).toBeLessThan(0.01);
    expect(r.pose).toBeDefined();
    expect(new TextEncoder().encode(JSON.stringify(r.pose)).length).toBeLessThan(16 * 1024);
    const copy = await alpha();
    expect(applyDocPose(copy, r.pose)).toBeGreaterThan(0);
    expect(worldOf(copy, "leftHand").distanceTo(worldOf(root, "leftHand"))).toBeLessThan(0.002);
    // Reset puts the rest pose back.
    const back = Poser.reset(root);
    expect(back.ok).toBe(true);
    expect(worldOf(root, "leftHand").distanceTo(hand0)).toBeLessThan(1e-6);
  });

  test("a rigged mannequin poses too, and its clone (the graph's copy of a model) takes the document's pose", () => {
    const r = Poser.canRig(mannequin()) ? Poser.rig(mannequin()) : undefined;
    expect(r?.ok).toBe(true);
    const root = new Group();
    root.add((r as { ok: true; object: Object3D }).object);
    const posed = Poser.pose(root, { targets: { rightHand: [-0.3, 1.0, 0.4] }, pins: { leftFoot: true, rightFoot: true }, balance: true });
    if (!posed.ok) throw new Error(posed.error);
    const copy = cloneSkinned(root);
    applyDocPose(copy, undefined);
    applyDocPose(copy, posed.pose);
    expect(worldOf(copy, "rightHand").distanceTo(new Vector3(-0.3, 1.0, 0.4))).toBeLessThan(0.02);
    expect(Poser.canRig(new Group())).toBe(false);
  });

  test("rigging as the panel does: the mesh inside the node's model is rigged, written as a glb, loaded back, and poses", async () => {
    const model = new Group();
    model.add(mannequin());
    expect(Poser.canRig(model)).toBe(true);
    const r = Poser.rig(model);
    if (!r.ok) throw new Error(r.error);
    // The original is left as it was: the rigged copy is what is saved.
    expect(model.children[0]!.type).toBe("Mesh");
    const holder = new Group();
    holder.add(r.object);
    const back = await parseModel("home/Mac/rigged.glb", await exportObject(holder, "glb"));
    expect(Poser.why(back)).toBeUndefined();
    const root = new Group();
    root.add(back);
    const posed = Poser.pose(root, { targets: { rightHand: [-0.3, 1.0, 0.4] }, pins: { leftFoot: true, rightFoot: true } });
    if (!posed.ok) throw new Error(posed.error);
    expect(worldOf(root, "rightHand").distanceTo(new Vector3(-0.3, 1.0, 0.4))).toBeLessThan(0.02);
  });

  test("a model written while posed loads in its written pose, not snapped back to the rest it was posed from", async () => {
    const root = await alpha();
    const hand0 = worldOf(root, "leftHand");
    const r = Poser.pose(root, { targets: { leftHand: [hand0.x, hand0.y + 0.3, hand0.z + 0.2] }, pins: { leftFoot: true, rightFoot: true } });
    if (!r.ok) throw new Error(r.error);
    const posedHand = worldOf(root, "leftHand");
    const back = await parseModel("home/Mac/posed.glb", await exportObject(root, "glb"));
    applyDocPose(back, undefined);
    expect(worldOf(back, "leftHand").distanceTo(posedHand)).toBeLessThan(0.002);
  });

  test("settle from the bar's button: the free arms come down and the feet stay on the ground", async () => {
    const root = await alpha();
    const foot0 = worldOf(root, "leftFoot");
    const r = Poser.pose(root, { settle: true });
    if (!r.ok) throw new Error(r.error);
    expect(Math.abs(worldOf(root, "leftFoot").y - foot0.y)).toBeLessThan(0.01);
    expect(worldOf(root, "leftHand").y).toBeLessThan(worldOf(root, "leftUpperArm").y - 0.1);
  });
});

describe("the pose in the scene document", () => {
  const withModel = () => {
    const a = applyOp(emptyDoc(), { op: "add", name: "Alpha", kind: { type: "model", path: "home/Mac/alpha.vrm" } });
    if ("error" in a) throw new Error(a.error);
    return a.doc;
  };
  test("setPose keeps a model node's pose, null takes it off, and the rest of the node is unchanged", () => {
    const doc = withModel();
    const pose = { bones: { leftUpperArm: [0, 0, 0.5, 0.866] as [number, number, number, number] }, hips: [0, 0.7, 0.05] as [number, number, number] };
    const set = applyOp(doc, { op: "setPose", ref: "Alpha", pose });
    if ("error" in set) throw new Error(set.error);
    expect(set.doc.nodes[0]!.pose).toEqual(pose);
    expect(set.doc.rev).toBe(doc.rev + 1);
    const cleared = applyOp(set.doc, { op: "setPose", ref: "n1", pose: null });
    if ("error" in cleared) throw new Error(cleared.error);
    expect(cleared.doc.nodes[0]!.pose).toBeUndefined();
    expect({ ...cleared.doc.nodes[0]!, pose: undefined }).toEqual({ ...doc.nodes[0]!, pose: undefined });
  });

  test("a pose on a shape or a group, a bad quaternion, or too many bones is refused in a sentence", () => {
    let doc = withModel();
    const box = applyOp(doc, { op: "add", kind: { type: "primitive", shape: "box" } });
    if ("error" in box) throw new Error(box.error);
    doc = box.doc;
    const q = (n: number) => [0, 0, n, 1] as [number, number, number, number];
    const refusals = [
      applyOp(doc, { op: "setPose", ref: "n2", pose: { bones: { hips: q(0) } } }),
      applyOp(doc, { op: "setPose", ref: "n1", pose: { bones: { hips: [0, 0, 0, Number.NaN] } } }),
      applyOp(doc, { op: "setPose", ref: "n1", pose: { bones: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`b${i}`, q(0)])) } }),
    ];
    for (const r of refusals) expect("error" in r && typeof r.error === "string" && r.error.length > 10).toBe(true);
  });

  test("a full 60-bone pose fits one update of the plugin's store (16 KiB) and the scene stays a valid document", () => {
    const bones = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`mixamorig:LeftHandIndex${i}`, [0.12345, -0.54321, 0.33333, 0.76543] as [number, number, number, number]]));
    const set = applyOp(withModel(), { op: "setPose", ref: "n1", pose: { bones, hips: [0.01, 0.95, -0.02] } });
    if ("error" in set) throw new Error(set.error);
    expect(docBytes({ op: "setPose", ref: "n1", pose: set.doc.nodes[0]!.pose })).toBeLessThan(16 * 1024);
  });
});
