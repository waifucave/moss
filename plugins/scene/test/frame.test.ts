// Fit to view's maths (client/frame.ts): where the camera goes to frame a box. The rows put a real three camera where the function
// says and project the box's corners, so they check what a person sees, not the function's own algebra.
import { describe, expect, test } from "bun:test";
import { BoxGeometry, Box3, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3 } from "three";
import { DEFAULT_RADIUS, FIT_MARGIN, frameBox, framePoints, worldPoints } from "../client/frame";

const FOV = 50;

/** The box's corners in the view after the camera is placed as `frameBox` says: x and y run -1 to 1 across the view. */
function seen(box: Box3, dir: Vector3, aspect: number): { xs: number[]; ys: number[]; inFront: boolean } {
  const { target, distance } = frameBox(box, dir, FOV, aspect, FIT_MARGIN);
  const camera = new PerspectiveCamera(FOV, aspect, 0.01, 10_000);
  camera.position.copy(target).add(dir.clone().normalize().multiplyScalar(distance));
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const xs: number[] = [], ys: number[] = [];
  let inFront = true;
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    const p = new Vector3(x, y, z);
    const inCam = p.clone().applyMatrix4(camera.matrixWorldInverse);
    if (inCam.z >= 0) inFront = false;
    p.project(camera);
    xs.push(p.x);
    ys.push(p.y);
  }
  return { xs, ys, inFront };
}
const span = (v: number[]) => (Math.max(...v) - Math.min(...v)) / 2;
const worst = (v: number[]) => Math.max(...v.map(Math.abs));
const standing = new Box3(new Vector3(-0.25, 0, -0.15), new Vector3(0.25, 1.7, 0.15));
const armsOut = new Box3(new Vector3(-0.8, 0, -0.15), new Vector3(0.8, 1.7, 0.15));
const front = new Vector3(0, 0, 1);

describe("Fit to view's framing", () => {
  test("a standing figure's box (0.5 wide, 1.7 tall, 0.3 deep) in a wide view (2.5 : 1) fills at least 85 % of the view's height and no corner is outside the view", () => {
    const v = seen(standing, front, 2.5);
    expect(v.inFront).toBe(true);
    expect(span(v.ys)).toBeGreaterThanOrEqual(0.85);
    expect(worst(v.ys)).toBeLessThanOrEqual(1);
    expect(worst(v.xs)).toBeLessThanOrEqual(1);
  });

  test("a figure with its arms out (1.6 wide, 1.7 tall) in a view narrower than tall (0.4 : 1) has no corner outside the view, and fills at least 85 % of the view's width", () => {
    const v = seen(armsOut, front, 0.4);
    expect(v.inFront).toBe(true);
    expect(worst(v.xs)).toBeLessThanOrEqual(1);
    expect(worst(v.ys)).toBeLessThanOrEqual(1);
    expect(span(v.xs)).toBeGreaterThanOrEqual(0.85);
  });

  test("seen from above at an angle (the default direction 1, 0.7, 1.2) every corner is inside the view, in a wide and in a narrow view", () => {
    for (const aspect of [2.5, 1, 0.4]) {
      const v = seen(armsOut, new Vector3(1, 0.7, 1.2), aspect);
      expect(v.inFront).toBe(true);
      expect(worst(v.xs)).toBeLessThanOrEqual(1);
      expect(worst(v.ys)).toBeLessThanOrEqual(1);
    }
  });

  test("straight from above or below gives finite numbers and every corner inside the view", () => {
    for (const dir of [new Vector3(0, 1, 0), new Vector3(0, -1, 0)]) {
      const f = frameBox(standing, dir, FOV, 1.5, FIT_MARGIN);
      expect(Number.isFinite(f.distance)).toBe(true);
      expect([f.target.x, f.target.y, f.target.z].every(Number.isFinite)).toBe(true);
      const v = seen(standing, dir, 1.5);
      expect(v.xs.concat(v.ys).every(Number.isFinite)).toBe(true);
      expect(worst(v.xs)).toBeLessThanOrEqual(1);
      expect(worst(v.ys)).toBeLessThanOrEqual(1);
    }
  });

  test("the camera looks at the box's centre", () => {
    const f = frameBox(standing, front, FOV, 2, FIT_MARGIN);
    expect(f.target.x).toBeCloseTo(0, 9);
    expect(f.target.y).toBeCloseTo(0.85, 9);
    expect(f.target.z).toBeCloseTo(0, 9);
  });

  test("an empty box keeps today's default frame (target 0, 0.5, 0, radius 2.5)", () => {
    const f = frameBox(new Box3(), front, FOV, 2, FIT_MARGIN);
    expect(f.target.toArray()).toEqual([0, 0.5, 0]);
    expect(f.distance).toBeCloseTo((DEFAULT_RADIUS / Math.sin((FOV * Math.PI) / 360)) * 1.15, 9);
  });

  test("a standing figure's own points, seen from the default elevated direction (1, 0.7, 1.2) in a wide view (2.5 : 1), fill at least 85 % of the view's height with no point outside", () => {
    const dir = new Vector3(1, 0.7, 1.2);
    const parts: [number, number, number, number, number, number][] = [
      [-0.2, 0, -0.08, -0.04, 0.85, 0.08], [0.04, 0, -0.08, 0.2, 0.85, 0.08], // legs
      [-0.2, 0.85, -0.1, 0.2, 1.4, 0.1], // body
      [-0.34, 0.8, -0.05, -0.2, 1.4, 0.05], [0.2, 0.8, -0.05, 0.34, 1.4, 0.05], // arms down
      [-0.1, 1.4, -0.1, 0.1, 1.7, 0.1], // head
    ];
    const pts: number[] = [];
    for (const [x0, y0, z0, x1, y1, z1] of parts) for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) pts.push(x, y, z);
    const { target, distance } = framePoints(pts, dir, FOV, 2.5, FIT_MARGIN);
    const camera = new PerspectiveCamera(FOV, 2.5, 0.01, 10_000);
    camera.position.copy(target).add(dir.clone().normalize().multiplyScalar(distance));
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i < pts.length; i += 3) {
      const p = new Vector3(pts[i], pts[i + 1], pts[i + 2]).project(camera);
      xs.push(p.x);
      ys.push(p.y);
    }
    expect(worst(xs)).toBeLessThanOrEqual(1);
    expect(worst(ys)).toBeLessThanOrEqual(1);
    expect(span(ys)).toBeGreaterThanOrEqual(0.85);
  });

  test("a mesh's points are read in world space, a hidden one is left out, and a big one is sampled", () => {
    const a = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    a.position.set(5, 0, 0);
    const hidden = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    hidden.visible = false;
    a.add(hidden);
    const pts = worldPoints(a);
    const box = new Box3().setFromArray(pts);
    expect(box.min.x).toBeCloseTo(4.5, 9);
    expect(box.max.x).toBeCloseTo(5.5, 9);
    expect(worldPoints(a, 10).length / 3).toBeLessThanOrEqual(24);
  });
});
