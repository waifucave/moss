// Saving an edited node as a NEW glb file: the source file is never written over. The scene document is then pointed at
// the new file (the `setModel` operation), so the node loads the edited mesh from there.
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

/** The path a node's edited mesh goes to, next to the model it came from: `chair.glb` -> `chair-sculpt.glb`, then
 *  `chair-sculpt-2.glb`… for the first that is free. Undefined when the node has no place in the tree to sit beside (a
 *  shape, or a model the person opened by picking it: its path is a grant, writable only where a Save dialog says). */
export async function siblingPath(path: string | undefined, exists: (p: string) => Promise<boolean>): Promise<string | undefined> {
  if (path === undefined || path.startsWith("grant:")) return undefined;
  const slash = path.lastIndexOf("/");
  if (slash < 0) return undefined;
  const dir = path.slice(0, slash + 1);
  const file = path.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  const stem = (dot > 0 ? file.slice(0, dot) : file).replace(/-sculpt(-\d+)?$/, "");
  for (let n = 1; n < 1000; n++) {
    const candidate = `${dir}${stem}-sculpt${n === 1 ? "" : `-${n}`}.glb`;
    if (!(await exists(candidate))) return candidate;
  }
  return undefined;
}
