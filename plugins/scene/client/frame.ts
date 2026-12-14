// Where the camera goes to frame a box: pure maths, no renderer and no DOM, so a test can check it with a bare camera.
import { Box3, Vector3 } from "three";

/** What an empty scene is framed on: the point and the sphere radius around it. */
export const DEFAULT_TARGET: readonly [number, number, number] = [0, 0.5, 0];
export const DEFAULT_RADIUS = 2.5;
/** The margin of the empty-scene frame (a sphere seen by the vertical angle). */
const DEFAULT_MARGIN = 1.15;

/** How much roomier than exact a fit is: today's 1.15. */
export const FIT_MARGIN = 1.15;

export interface Framing {
  /** The point the camera looks at (the box's centre). */
  target: Vector3;
  /** How far the camera sits from the target, along the direction it looks from. */
  distance: number;
}

/** Frames `box`: the camera looks at its centre from `toCamera` (a direction from the target to the camera, any length), with
 *  `fovDeg` the vertical field of view and `aspect` the view's width over its height. An empty box is the empty scene's default. */
export function frameBox(box: Box3, toCamera: Vector3, fovDeg: number, aspect: number, margin: number): Framing {
  void toCamera;
  void aspect;
  if (box.isEmpty()) {
    return { target: new Vector3(...DEFAULT_TARGET), distance: (DEFAULT_RADIUS / Math.sin((fovDeg * Math.PI) / 360)) * DEFAULT_MARGIN };
  }
  const target = box.getCenter(new Vector3());
  const radius = Math.max(box.getSize(new Vector3()).length() / 2, 0.05);
  return { target, distance: (radius / Math.sin((fovDeg * Math.PI) / 360)) * margin };
}
