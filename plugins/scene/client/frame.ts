// Where the camera goes to frame a box: pure maths, no renderer and no DOM, so a test can check it with a bare camera.
import { Box3, type Mesh, type Object3D, type SkinnedMesh, Vector3 } from "three";

/** What an empty scene is framed on: the point and the sphere radius around it. */
export const DEFAULT_TARGET: readonly [number, number, number] = [0, 0.5, 0];
export const DEFAULT_RADIUS = 2.5;
/** The margin of the empty-scene frame (a sphere seen by the vertical angle). */
const DEFAULT_MARGIN = 1.15;

/** How much roomier than exact a fit is: the limiting side fills 1 / 1.1 of the view, so the outline and the handles stay in. */
export const FIT_MARGIN = 1.1;

export interface Framing {
  /** The point the camera looks at (the box's centre). */
  target: Vector3;
  /** How far the camera sits from the target, along the direction it looks from. */
  distance: number;
}

/** Frames `box` by its eight corners (see `framePoints`). An empty box is the empty scene's default. */
export function frameBox(box: Box3, toCamera: Vector3, fovDeg: number, aspect: number, margin: number): Framing {
  if (box.isEmpty()) return framePoints([], toCamera, fovDeg, aspect, margin);
  const corners: number[] = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(x, y, z);
  return framePoints(corners, toCamera, fovDeg, aspect, margin);
}

/** Frames points (a flat x, y, z list: an object's vertices as they are now): the camera looks from `toCamera` (a direction from the
 *  target to the camera, any length but not zero), `fovDeg` is the vertical field of view and `aspect` the view's width over its
 *  height. The target is put where the points' outline, as the camera sees it, is centred; the distance is the least one at which
 *  every point is inside the view by its own depth, in both directions, times `margin`. No points is the empty scene's default. */
export function framePoints(points: ArrayLike<number>, toCamera: Vector3, fovDeg: number, aspect: number, margin: number): Framing {
  const n = Math.floor(points.length / 3);
  if (n === 0) {
    return { target: new Vector3(...DEFAULT_TARGET), distance: (DEFAULT_RADIUS / Math.sin((fovDeg * Math.PI) / 360)) * DEFAULT_MARGIN };
  }
  const back = toCamera.clone().normalize();
  // The camera's right and up (world up is +Y, as OrbitControls keeps it). Straight above or below, "right" is world +X.
  const right = new Vector3().crossVectors(new Vector3(0, 1, 0), back);
  if (right.lengthSq() < 1e-9) right.set(1, 0, 0);
  right.normalize();
  const up = new Vector3().crossVectors(back, right);
  const tanV = Math.tan((fovDeg * Math.PI) / 360);
  const tanH = tanV * Math.max(aspect, 1e-3);
  const p = new Vector3();
  const lo = new Vector3(Infinity, Infinity, Infinity);
  const hi = new Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < n; i++) {
    p.set(points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!);
    lo.min(p);
    hi.max(p);
  }
  // The middle of the points' own box first. Then, a few times: the distance that fits every point from here, and the outline's
  // middle as the camera sees it (a nearer point looks bigger, so the box's middle is not the outline's), moved to the view's middle.
  const target = lo.clone().add(hi).multiplyScalar(0.5);
  let distance = 0.05;
  for (let round = 0; round < 6; round++) {
    distance = 0.05;
    let nearest = 0;
    for (let i = 0; i < n; i++) {
      p.set(points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!).sub(target);
      // A point `along` the way to the camera is that much nearer to it, so it needs that much more distance.
      const along = p.dot(back);
      nearest = Math.max(nearest, along);
      distance = Math.max(distance, Math.max(Math.abs(p.dot(up)) / tanV, Math.abs(p.dot(right)) / tanH) * margin + along);
    }
    // Never so close that a point is at or behind the camera.
    distance = Math.max(distance, nearest + 0.05);
    if (round === 5) break;
    let minU = Infinity, maxU = -Infinity, minW = Infinity, maxW = -Infinity;
    for (let i = 0; i < n; i++) {
      p.set(points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!).sub(target);
      const depth = distance - p.dot(back);
      const u = p.dot(right) / depth, w = p.dot(up) / depth;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u); minW = Math.min(minW, w); maxW = Math.max(maxW, w);
    }
    const du = ((minU + maxU) / 2) * distance, dw = ((minW + maxW) / 2) * distance;
    if (Math.abs(du) + Math.abs(dw) < 1e-6 * distance) break;
    target.addScaledVector(right, du).addScaledVector(up, dw);
  }
  return { target, distance };
}

/** How many vertices `worldPoints` keeps at most. */
export const MAX_FRAME_POINTS = 20_000;

/** The visible meshes' vertices under `object` as they are now (skinned and morphed as drawn), in world space, as a flat x, y, z
 *  list; at most about `cap` of them, an even sample when there are more. */
export function worldPoints(object: Object3D, cap = MAX_FRAME_POINTS): number[] {
  object.updateWorldMatrix(true, true);
  const meshes: Mesh[] = [];
  let total = 0;
  object.traverseVisible((o) => {
    const m = o as Mesh;
    const position = m.isMesh === true ? m.geometry?.getAttribute("position") : undefined;
    if (position === undefined) return;
    meshes.push(m);
    total += position.count;
  });
  const stride = Math.max(1, Math.ceil(total / Math.max(cap, 1)));
  const out: number[] = [];
  const v = new Vector3();
  for (const m of meshes) {
    (m as SkinnedMesh).skeleton?.update();
    const count = m.geometry.getAttribute("position")!.count;
    for (let i = 0; i < count; i += stride) {
      m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
      out.push(v.x, v.y, v.z);
    }
  }
  return out;
}
