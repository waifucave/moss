// The Pose mode's target handles in the 3D view: a small sphere for each effector, grey (never the accent), darker when pinned,
// drawn over the figure. Dragging one moves it on the plane facing the camera through where it was; the panel solves on each move
// and keeps the pose when it is let go.
import {
  BackSide, Box3, Group, Mesh, MeshBasicMaterial, Plane, Raycaster, SphereGeometry, Vector2, Vector3,
  type Camera, type Object3D, type Scene,
} from "three";
import { EFFECTORS, type Effector, type V3 } from "../../shared/ik";
import { poseRigOf, type PoseRig } from "../../shared/pose-rig";

/** Greys only: the free handle light, the pinned one dark, the dragged one between, and a dark rim so a light one shows. */
export const HANDLE_COLORS: Record<string, number> = { free: 0xf2f2f2, pinned: 0x2e2e2e, active: 0x9a9a9a, rim: 0x141414 };

export interface HandleHost {
  readonly scene: Scene;
  readonly camera: Camera;
  readonly element: HTMLCanvasElement;
  render(): void;
  setOrbit(on: boolean): void;
}
export interface HandleHooks {
  /** A handle was taken: the pinned effectors are held where they are now. */
  start(e: Effector): void;
  move(e: Effector, p: V3): void;
  release(e: Effector, p: V3): void;
}

export class PoseHandles {
  private readonly group = new Group();
  private readonly spheres = new Map<Effector, { fill: Mesh; rim: Mesh }>();
  private readonly geometry: SphereGeometry;
  private readonly rig: PoseRig | undefined;
  private active: { e: Effector; plane: Plane } | undefined;
  private pins: Partial<Record<Effector, boolean>> = {};
  private readonly off: (() => void)[] = [];

  constructor(private readonly host: HandleHost, private readonly object: Object3D, private readonly hooks: HandleHooks) {
    const rig = poseRigOf(object);
    this.rig = "error" in rig ? undefined : rig;
    const size = new Box3().setFromObject(object).getSize(new Vector3());
    const radius = Math.max(0.012, Math.min(0.08, (Number.isFinite(size.y) ? size.y : 1.7) * 0.022));
    this.geometry = new SphereGeometry(radius, 16, 12);
    this.group.name = "pose-handles";
    this.group.renderOrder = 1000;
    for (const e of EFFECTORS) {
      if (this.rig?.sk.roles[e] === undefined) continue;
      const fill = new Mesh(this.geometry, new MeshBasicMaterial({ color: HANDLE_COLORS.free, depthTest: false, transparent: true, opacity: 0.95 }));
      const rim = new Mesh(this.geometry, new MeshBasicMaterial({ color: HANDLE_COLORS.rim, depthTest: false, transparent: true, opacity: 0.9, side: BackSide }));
      rim.scale.setScalar(1.3);
      fill.renderOrder = 1002;
      rim.renderOrder = 1001;
      fill.userData.effector = e;
      this.group.add(rim, fill);
      this.spheres.set(e, { fill, rim });
    }
    host.scene.add(this.group);
    const el = host.element;
    const down = (ev: PointerEvent) => this.down(ev);
    const move = (ev: PointerEvent) => this.moveTo(ev, false);
    const up = (ev: PointerEvent) => this.moveTo(ev, true);
    // Capture, so a handle is taken before the camera's own drag starts.
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    this.off.push(() => el.removeEventListener("pointerdown", down, true), () => el.removeEventListener("pointermove", move), () => el.removeEventListener("pointerup", up), () => el.removeEventListener("pointercancel", up));
    this.sync();
  }

  /** The handles where the effectors are now, coloured by `pins`. */
  sync(pins: Partial<Record<Effector, boolean>> = this.pins): void {
    this.pins = pins;
    if (this.rig === undefined) return;
    this.object.updateMatrixWorld(true);
    for (const [e, s] of this.spheres) {
      const bone = this.rig.objects[this.rig.sk.roles[e]!]!;
      bone.getWorldPosition(s.fill.position);
      s.rim.position.copy(s.fill.position);
      const color = this.active?.e === e ? HANDLE_COLORS.active : pins[e] === true ? HANDLE_COLORS.pinned : HANDLE_COLORS.free;
      (s.fill.material as MeshBasicMaterial).color.setHex(color!);
    }
    this.host.render();
  }

  private ray(ev: PointerEvent): Raycaster {
    const r = this.host.element.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), this.host.camera);
    return ray;
  }

  private down(ev: PointerEvent): void {
    if (ev.button !== 0 || this.spheres.size === 0) return;
    const hit = this.ray(ev).intersectObjects([...this.spheres.values()].map((s) => s.fill), false)[0];
    if (hit === undefined) return;
    const e = hit.object.userData.effector as Effector;
    const normal = this.host.camera.getWorldDirection(new Vector3()).negate();
    this.active = { e, plane: new Plane().setFromNormalAndCoplanarPoint(normal, hit.object.position) };
    this.host.setOrbit(false);
    ev.stopImmediatePropagation();
    this.host.element.setPointerCapture?.(ev.pointerId);
    this.hooks.start(e);
    this.sync();
  }

  private moveTo(ev: PointerEvent, final: boolean): void {
    const a = this.active;
    if (a === undefined) return;
    const p = this.ray(ev).ray.intersectPlane(a.plane, new Vector3());
    if (final) {
      this.active = undefined;
      this.host.setOrbit(true);
      this.host.element.releasePointerCapture?.(ev.pointerId);
    }
    if (p !== null) {
      const at: V3 = [p.x, p.y, p.z];
      if (final) this.hooks.release(a.e, at);
      else this.hooks.move(a.e, at);
    }
    this.sync();
  }

  dispose(): void {
    if (this.active !== undefined) this.host.setOrbit(true);
    this.off.forEach((f) => f());
    this.group.removeFromParent();
    for (const s of this.spheres.values()) { (s.fill.material as MeshBasicMaterial).dispose(); (s.rim.material as MeshBasicMaterial).dispose(); }
    this.geometry.dispose();
    this.host.render();
  }
}
