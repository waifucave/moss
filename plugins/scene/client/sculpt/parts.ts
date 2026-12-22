// A node's meshes, for editing and saving. A node is one object in the graph; a model node holds a whole file's worth of
// meshes, and a node under it (its child in the document) holds its own: each node edits and saves only its own.
import type { Mesh, Object3D } from "three";
import { whyNotEditable, triangleCount } from "../../shared/mesh-ops";

export interface Part { readonly mesh: Mesh; readonly name: string; readonly triangles: number; readonly refusal: string | undefined }

/** Every mesh of the node `id`'s object, not those of other nodes under it, biggest first. */
export function partsOf(object: Object3D, id: string): Part[] {
  const out: Part[] = [];
  const visit = (o: Object3D, top: boolean): void => {
    if (!top && o.userData.nodeId !== undefined && o.userData.nodeId !== id) return;
    const mesh = o as Mesh;
    if (mesh.isMesh === true && mesh.geometry !== undefined) {
      const why = whyNotEditable(mesh);
      out.push({ mesh, name: o.name !== "" ? o.name : `Part ${out.length + 1}`, triangles: Math.round(triangleCount(mesh.geometry)), refusal: why === undefined ? undefined : `is ${why}` });
    }
    for (const c of o.children) visit(c, false);
  };
  visit(object, true);
  return out.sort((a, b) => b.triangles - a.triangles);
}
