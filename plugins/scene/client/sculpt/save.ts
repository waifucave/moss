// The bytes of an edited node as a glb. The files plugin writes them as a NEW file next to the original (never over it), and
// the scene document is then pointed at that file (the `setModel` operation), so the node loads the edited mesh from there.
import type { Material, Mesh, Object3D } from "three";
import { exportObject } from "../export";

const ORIGINAL = "originalMaterial";

/** The bytes of one node's own meshes as a glb: its transform and material overrides stay in the document (not in the
 *  file), and the nodes under it are left out (they are saved by their own). Puts everything back as it was. */
export async function exportNodeAlone(object: Object3D, id: string): Promise<Uint8Array> {
  const detached: { child: Object3D; parent: Object3D }[] = [];
  const swapped: { mesh: Mesh; material: Mesh["material"] }[] = [];
  const visit = (o: Object3D): void => {
    for (const c of [...o.children]) {
      if (c.userData.nodeId !== undefined && c.userData.nodeId !== id) {
        detached.push({ child: c, parent: o });
        o.remove(c);
      } else visit(c);
    }
    const mesh = o as Mesh;
    if (mesh.isMesh === true && mesh.userData[ORIGINAL] !== undefined && mesh.material !== mesh.userData[ORIGINAL]) {
      swapped.push({ mesh, material: mesh.material });
      mesh.material = mesh.userData[ORIGINAL] as Material;
    }
  };
  const keep = { p: object.position.clone(), q: object.quaternion.clone(), s: object.scale.clone(), visible: object.visible };
  try {
    visit(object);
    object.position.set(0, 0, 0);
    object.quaternion.identity();
    object.scale.set(1, 1, 1);
    object.visible = true;
    return await exportObject(object, "glb");
  } finally {
    for (const w of swapped) w.mesh.material = w.material;
    for (const d of detached) d.parent.add(d.child);
    object.position.copy(keep.p);
    object.quaternion.copy(keep.q);
    object.scale.copy(keep.s);
    object.visible = keep.visible;
    object.updateMatrixWorld(true);
  }
}
