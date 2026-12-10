// What a loaded model has, for the host's `modelInfo` report (shared/contract.ts).
import { Box3, type BufferGeometry, type Mesh, type Object3D } from "three";
import type { ModelInfo } from "../shared/contract";

/** Each names list is cut to this many UTF-8 bytes (as JSON), so the whole report stays well inside a call's 64 KiB. */
export const NAMES_BYTES = 20 * 1024;
const utf8 = new TextEncoder();

const trianglesOf = (g: BufferGeometry): number => {
  const count = g.getIndex()?.count ?? g.getAttribute("position")?.count ?? 0;
  return Math.floor(count / 3);
};

function names(list: readonly string[]): string[] {
  const out: string[] = [];
  let bytes = 2;
  for (const n of list) {
    bytes += utf8.encode(JSON.stringify(n)).length + 1;
    if (bytes > NAMES_BYTES) break;
    out.push(n);
  }
  return out;
}

export function describeModel(root: Object3D): Pick<ModelInfo, "bounds" | "nodeNames" | "boneNames" | "triangles"> {
  root.updateWorldMatrix(true, true);
  const nodes = new Set<string>();
  const bones = new Set<string>();
  let triangles = 0;
  root.traverse((o) => {
    if (o !== root && o.name !== "") (o as { isBone?: boolean }).isBone === true ? bones.add(o.name) : nodes.add(o.name);
    const mesh = o as Mesh;
    if (mesh.isMesh === true && mesh.geometry) triangles += trianglesOf(mesh.geometry);
  });
  const box = new Box3().setFromObject(root);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return {
    ...(box.isEmpty() ? {} : { bounds: { min: [round(box.min.x), round(box.min.y), round(box.min.z)] as const, max: [round(box.max.x), round(box.max.y), round(box.max.z)] as const } }),
    nodeNames: names([...nodes]),
    boneNames: names([...bones]),
    triangles,
  };
}
