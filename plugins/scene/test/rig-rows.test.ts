// Rigging an unrigged humanoid mesh (shared/rig.ts) on a mannequin built by code: the fitted skeleton, the skin weights, a bone that
// moves its own part and no other, and the skin kept through the glTF the scene writes.
import { describe, expect, test } from "bun:test";
import { Box3, Group, Mesh, Quaternion, SphereGeometry, type SkinnedMesh, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { exportObject } from "../client/export";
import { CORE_ROLES } from "../shared/humanoid";
import { fitHumanoid, rigMesh } from "../shared/rig";
import { mannequin } from "./figures";

const rigged = (): SkinnedMesh => {
  const r = rigMesh(mannequin());
  if (!r.ok) throw new Error(r.error);
  return r.mesh;
};
/** The skinned (posed) position of vertex `i`. */
const skinned = (m: SkinnedMesh, i: number): Vector3 => {
  m.updateMatrixWorld(true);
  m.skeleton.update();
  return m.applyBoneTransform(i, new Vector3().fromBufferAttribute(m.geometry.getAttribute("position"), i));
};
/** The vertex nearest a point. */
function nearest(m: SkinnedMesh, x: number, y: number, z: number): number {
  const p = m.geometry.getAttribute("position");
  let best = 0, d = Infinity;
  for (let i = 0; i < p.count; i++) {
    const e = Math.hypot(p.getX(i) - x, p.getY(i) - y, p.getZ(i) - z);
    if (e < d) { d = e; best = i; }
  }
  return best;
}

describe("the rig", () => {
  test("the fitted skeleton has the 19 core bones, each inside the mesh's bounds, in parent order", () => {
    const mesh = mannequin();
    const fit = fitHumanoid(mesh.geometry);
    if ("error" in fit) throw new Error(fit.error);
    const box = mesh.geometry.boundingBox!.clone().expandByScalar(1e-6);
    for (const role of CORE_ROLES) {
      const j = fit.joints[role];
      expect(j, role).toBeDefined();
      expect(box.containsPoint(new Vector3(...j!)), role).toBe(true);
    }
    fit.order.forEach((role, i) => { const p = fit.parent[role]; if (p !== null && p !== undefined) expect(fit.order.indexOf(p)).toBeLessThan(i); });
    // The joints sit where the mannequin's shape says: the hips about its crotch, the head above the shoulders, the hands at the arms' ends.
    expect(fit.joints.hips![1]).toBeGreaterThan(0.8);
    expect(fit.joints.hips![1]).toBeLessThan(1.05);
    expect(fit.joints.head![1]).toBeGreaterThan(fit.joints.leftUpperArm![1]);
    expect(fit.joints.leftHand![0]).toBeGreaterThan(0.55);
    expect(fit.joints.rightHand![0]).toBeLessThan(-0.55);
    expect(fit.joints.leftFoot![1]).toBeLessThan(0.2);
    const r = rigged();
    const bones = r.skeleton.bones;
    expect(bones.length).toBeGreaterThanOrEqual(19);
    bones.forEach((b, i) => { if (b.parent !== null && bones.includes(b.parent as never)) expect(bones.indexOf(b.parent as never)).toBeLessThan(i); });
    const world = new Box3().setFromObject(r);
    r.updateMatrixWorld(true);
    for (const b of bones) expect(world.clone().expandByScalar(1e-6).containsPoint(b.getWorldPosition(new Vector3())), b.name).toBe(true);
  });

  test("every vertex's weights sum to 1, with at most 4 bones", () => {
    const m = rigged();
    const w = m.geometry.getAttribute("skinWeight"), idx = m.geometry.getAttribute("skinIndex");
    expect(w.itemSize).toBe(4);
    expect(idx.itemSize).toBe(4);
    expect(w.count).toBe(m.geometry.getAttribute("position").count);
    for (let i = 0; i < w.count; i++) {
      const sum = w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-4);
      for (let k = 0; k < 4; k++) expect(w.getComponent(i, k)).toBeGreaterThanOrEqual(0);
      for (let k = 0; k < 4; k++) expect(idx.getComponent(i, k)).toBeLessThan(m.skeleton.bones.length);
    }
  });

  test("turning the left upper arm moves a left-arm vertex and not a leg vertex", () => {
    const m = rigged();
    const arm = nearest(m, 0.62, 1.4, 0), leg = nearest(m, 0.09, 0.3, 0.065), otherArm = nearest(m, -0.62, 1.4, 0);
    const before = [skinned(m, arm), skinned(m, leg), skinned(m, otherArm)];
    const upper = m.skeleton.bones.find((b) => b.name === "leftUpperArm")!;
    upper.quaternion.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -Math.PI / 3));
    const after = [skinned(m, arm), skinned(m, leg), skinned(m, otherArm)];
    expect(after[0]!.distanceTo(before[0]!)).toBeGreaterThan(0.1);
    expect(after[1]!.distanceTo(before[1]!)).toBeLessThan(1e-6);
    expect(after[2]!.distanceTo(before[2]!)).toBeLessThan(1e-6);
  });

  test("the skin survives a glTF round trip: the written glb loads as a skinned mesh with the same bones and weights", async () => {
    const m = rigged();
    const root = new Group();
    root.add(m);
    const bytes = await exportObject(root, "glb");
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, "");
    let back: SkinnedMesh | undefined;
    gltf.scene.traverse((o) => { if ((o as SkinnedMesh).isSkinnedMesh === true) back = o as SkinnedMesh; });
    expect(back).toBeDefined();
    expect(back!.skeleton.bones.map((b) => b.name).sort()).toEqual(m.skeleton.bones.map((b) => b.name).sort());
    expect(back!.geometry.getAttribute("skinWeight").count).toBe(m.geometry.getAttribute("skinWeight").count);
    // It still deforms: the arm vertex follows its bone after the load.
    const arm = nearest(back!, 0.62, 1.4, 0);
    const before = skinned(back!, arm);
    back!.skeleton.bones.find((b) => b.name === "leftUpperArm")!.rotateZ(-Math.PI / 3);
    expect(skinned(back!, arm).distanceTo(before)).toBeGreaterThan(0.1);
  });

  test("a mesh with no two legs and no arms is not taken for a person", () => {
    const r = rigMesh(new Mesh(new SphereGeometry(0.5, 16, 12)));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/person|humanoid|legs/i);
  });
});
