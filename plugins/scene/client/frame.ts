// Where the camera goes to frame a box: pure maths, no renderer and no DOM, so a test can check it with a bare camera.
import { Box3, Vector3 } from "three";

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

/** Frames `box`: the camera looks at its centre from `toCamera` (a direction from the target to the camera, any length but not
 *  zero), with `fovDeg` the vertical field of view and `aspect` the view's width over its height. The box's eight corners are put
 *  in the camera's own axes (world up is +Y, as OrbitControls keeps it) and the distance is the least one at which every corner is
 *  inside the view by its own depth, in both directions, times `margin`. An empty box is the empty scene's default. */
export function frameBox(box: Box3, toCamera: Vector3, fovDeg: number, aspect: number, margin: number): Framing {
  if (box.isEmpty()) {
    return { target: new Vector3(...DEFAULT_TARGET), distance: (DEFAULT_RADIUS / Math.sin((fovDeg * Math.PI) / 360)) * DEFAULT_MARGIN };
  }
  const target = box.getCenter(new Vector3());
  const back = toCamera.clone().normalize();
  // The camera's right and up. Straight above or below, "right" is world +X.
  const right = new Vector3().crossVectors(new Vector3(0, 1, 0), back);
  if (right.lengthSq() < 1e-9) right.set(1, 0, 0);
  right.normalize();
  const up = new Vector3().crossVectors(back, right);
  const tanV = Math.tan((fovDeg * Math.PI) / 360);
  const tanH = tanV * Math.max(aspect, 1e-3);
  const p = new Vector3();
  let distance = 0.05;
  let nearest = 0;
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    p.set(x, y, z).sub(target);
    // A corner `along` the way to the camera is that much nearer to it, so it needs that much more distance.
    const along = p.dot(back);
    nearest = Math.max(nearest, along);
    distance = Math.max(distance, Math.max(Math.abs(p.dot(up)) / tanV, Math.abs(p.dot(right)) / tanH) * margin + along);
  }
  // Never so close that a corner is at or behind the camera.
  return { target, distance: Math.max(distance, nearest + 0.05) };
}

/** Frames the points themselves (a flat x, y, z list: the object's vertices as they are now) instead of their box. */
export function framePoints(points: ArrayLike<number>, toCamera: Vector3, fovDeg: number, aspect: number, margin: number): Framing {
  return frameBox(new Box3().setFromArray(Array.from(points)), toCamera, fovDeg, aspect, margin);
}
