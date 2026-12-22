// The 3D view: the one place three.js meets the GPU. A WebGL renderer in the panel's canvas, an orbiting camera, a grid,
// lights, selection and the move/rotate/scale handles. It draws ONLY when asked (`render()` coalesced to one frame) and
// never on a timer, so an idle panel does no work; nothing animates, so reduced motion needs no switch. Everything the
// panel knows about the scene is in the graph (graph.ts), which this view only looks at.
import {
  AmbientLight, Box3, BoxHelper, Color, DirectionalLight, GridHelper, HemisphereLight, Object3D, PerspectiveCamera, Raycaster, Scene,
  MOUSE, SRGBColorSpace, TOUCH, Vector2, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { MAX_SNAPSHOT_BYTES } from "../shared/contract";
import { FIT_MARGIN, frameBox, framePoints, worldPoints } from "./frame";
import type { SceneGraph } from "./graph";

export type Mode = "translate" | "rotate" | "scale";

export interface ViewHooks {
  /** A click on a node (its id) or on nothing (null). */
  pick(id: string | null): void;
  /** The handles moved a node: `final` once on release. */
  moved(id: string, final: boolean): void;
}

/** Whether this page can make a WebGL context at all (a headless test or a machine with no GPU cannot). */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** The selection outline's colour: the theme's text colour read where the view is drawn (dark on a light theme, light on a dark
 *  one), else a neutral grey; never a hue of its own. */
export const OUTLINE_FALLBACK = 0x8c8c8c;
export function outlineColor(at: Element | undefined = typeof document === "undefined" ? undefined : document.documentElement): number {
  try {
    if (at === undefined) return OUTLINE_FALLBACK;
    const css = getComputedStyle(at).getPropertyValue("--moss-color-text").trim();
    if (css === "") return OUTLINE_FALLBACK;
    const c = new Color();
    c.setStyle(css);
    // A theme whose text has a colour of its own still gets a plain outline.
    const hsl = c.getHSL({ h: 0, s: 0, l: 0 });
    return hsl.s < 0.08 ? c.getHex() : OUTLINE_FALLBACK;
  } catch {
    return OUTLINE_FALLBACK;
  }
}

const SNAP_MIN = 64;
const SNAP_MAX = 2048;

export class SceneView {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(50, 1, 0.01, 10_000);
  private readonly renderer: WebGLRenderer;
  private readonly orbit: OrbitControls;
  private readonly handles: TransformControls | undefined;
  private readonly grid = new GridHelper(20, 20, 0x808080, 0xa0a0a0);
  private selection: BoxHelper | undefined;
  private selected: Object3D | undefined;
  private frame = 0;
  private disposed = false;
  /** A frame was due while the page was hidden. */
  private stale = false;
  private dragging = false;
  /** A mesh is being sculpted or painted: the left button is the brush's, so the handles and picking step aside. */
  private editing = false;
  /** Posing a figure: its own handles are drawn and dragged, so the move handles, the outline and picking step aside. */
  private posing = false;
  private down: { x: number; y: number } | undefined;
  private width = 0;
  private height = 0;
  private readonly off: (() => void)[] = [];

  constructor(private readonly canvas: HTMLCanvasElement, private readonly graph: SceneGraph, private readonly hooks: ViewHooks, opts: { editable: boolean }) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    (this.grid.material as { transparent: boolean; opacity: number }).transparent = true;
    (this.grid.material as { opacity: number }).opacity = 0.5;
    this.scene.add(new HemisphereLight(0xffffff, 0x666670, 1.1), new AmbientLight(0xffffff, 0.3));
    const key = new DirectionalLight(0xffffff, 2.2);
    key.position.set(4, 8, 5);
    const back = new DirectionalLight(0xffffff, 0.8);
    back.position.set(-5, 3, -6);
    this.scene.add(key, back, this.grid, this.graph.root);
    this.camera.position.set(3.2, 2.4, 4.2);
    const shown = () => {
      if (!document.hidden && this.stale) {
        this.stale = false;
        this.render();
      }
    };
    document.addEventListener("visibilitychange", shown);
    this.off.push(() => document.removeEventListener("visibilitychange", shown));
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = false;
    this.orbit.addEventListener("change", () => this.render());
    if (opts.editable) {
      const handles = new TransformControls(this.camera, canvas);
      this.handles = handles;
      this.scene.add(handles.getHelper());
      handles.addEventListener("change", () => this.render());
      handles.addEventListener("dragging-changed", (e) => {
        this.dragging = (e as unknown as { value: boolean }).value;
        this.orbit.enabled = !this.dragging;
        const id = this.selected === undefined ? undefined : this.graph.nodeIdOf(this.selected);
        if (!this.dragging && id !== undefined) this.hooks.moved(id, true);
      });
      handles.addEventListener("objectChange", () => {
        const id = this.selected === undefined ? undefined : this.graph.nodeIdOf(this.selected);
        if (id !== undefined) this.hooks.moved(id, false);
      });
      const onDown = (e: PointerEvent) => { this.down = { x: e.clientX, y: e.clientY }; };
      const onUp = (e: PointerEvent) => {
        const d = this.down;
        this.down = undefined;
        if (d === undefined || this.editing || this.posing || this.dragging || this.handles?.axis != null) return;
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
        this.pickAt(e);
      };
      canvas.addEventListener("pointerdown", onDown);
      canvas.addEventListener("pointerup", onUp);
      this.off.push(() => canvas.removeEventListener("pointerdown", onDown), () => canvas.removeEventListener("pointerup", onUp));
    }
  }

  /** The canvas, for the mesh editor's pointer strokes. */
  get element(): HTMLCanvasElement {
    return this.canvas;
  }

  /** While editing a mesh: the left button (and one finger) belongs to the brush, the right button and two fingers move the
   *  view, the handles are hidden and a click doesn't pick. */
  setEditing(on: boolean): void {
    if (this.editing === on) return;
    this.editing = on;
    const buttons = this.orbit.mouseButtons as { LEFT: number | null };
    const touches = this.orbit.touches as { ONE: number | null };
    buttons.LEFT = on ? null : MOUSE.ROTATE;
    touches.ONE = on ? null : TOUCH.ROTATE;
    const helper = this.handles?.getHelper();
    if (helper !== undefined) helper.visible = !on;
    if (this.handles !== undefined) this.handles.enabled = !on;
    this.render();
  }

  /** Pose mode on or off: the move handles and the selection outline are hidden and a click doesn't pick. */
  setPosing(on: boolean): void {
    if (this.posing === on) return;
    this.posing = on;
    const helper = this.handles?.getHelper();
    if (helper !== undefined) helper.visible = !on && !this.editing && this.selected !== undefined;
    if (this.handles !== undefined) this.handles.enabled = !on && !this.editing;
    if (this.selection !== undefined) this.selection.visible = !on;
    this.render();
  }

  /** The camera's own drag on or off (off while a pose handle is dragged). */
  setOrbit(on: boolean): void {
    this.orbit.enabled = on;
  }

  get isDragging(): boolean {
    return this.dragging;
  }

  setMode(mode: Mode): void {
    this.handles?.setMode(mode);
    this.render();
  }

  /** Selects the object of node `id` (or nothing): the handles and the outline follow it. */
  select(id: string | null): void {
    const object = id === null ? undefined : this.graph.objectOf(id);
    if (object === this.selected) return;
    this.selected = object;
    if (this.selection !== undefined) {
      this.scene.remove(this.selection);
      this.selection.dispose();
      this.selection = undefined;
    }
    if (object === undefined) this.handles?.detach();
    else {
      this.handles?.attach(object);
      this.selection = new BoxHelper(object, outlineColor(this.canvas));
      this.selection.visible = !this.posing;
      this.scene.add(this.selection);
      if (this.posing) {
        const helper = this.handles?.getHelper();
        if (helper !== undefined) helper.visible = false;
      }
    }
    this.render();
  }

  resize(width: number, height: number): void {
    if (this.disposed || width <= 0 || height <= 0) return;
    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  /** Frames the whole scene (or one node's object) from where the camera looks now. */
  fit(object: Object3D = this.graph.root): void {
    const box = new Box3().setFromObject(object, true);
    const toCamera = this.camera.position.clone().sub(this.orbit.target);
    if (toCamera.lengthSq() < 1e-8) toCamera.set(1, 0.7, 1.2);
    // The object's own vertices as drawn now, so the outline the person sees is what fills the view (the box's far corners don't);
    // an object with no mesh (a light, a group with nothing in it) is framed by its box.
    const points = worldPoints(object);
    const { target, distance } = points.length > 0
      ? framePoints(points, toCamera, this.camera.fov, this.camera.aspect, FIT_MARGIN)
      : frameBox(box, toCamera, this.camera.fov, this.camera.aspect, FIT_MARGIN);
    this.camera.position.copy(target).add(toCamera.normalize().multiplyScalar(distance));
    this.camera.near = Math.max(distance / 1000, 0.001);
    this.camera.far = distance * 100 + 100;
    this.camera.updateProjectionMatrix();
    this.orbit.target.copy(target);
    this.orbit.update();
    this.render();
  }

  private pickAt(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObject(this.graph.root, true).find((h) => h.object.visible);
    this.hooks.pick(hit === undefined ? null : (this.graph.nodeIdOf(hit.object) ?? null));
  }

  /** Draws one frame soon, once however many ask. Nothing draws while the page is hidden or the view has no size; it
   *  draws when shown again. */
  render(): void {
    if (this.disposed || this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw(): void {
    if (this.disposed || this.width === 0) return;
    if (typeof document !== "undefined" && document.hidden) {
      this.stale = true;
      return;
    }
    this.selection?.update();
    this.renderer.render(this.scene, this.camera);
  }

  /** The view as a PNG of at most MAX_SNAPSHOT_BYTES, `width` by `height` (halved until it fits), with the handles and the
   *  outline left out and a light ground behind it; `focus` frames one object. The view is put back as it was. */
  async snapshot(width: number, height: number, focus?: Object3D): Promise<Uint8Array> {
    let w = Math.min(Math.max(Math.round(width), SNAP_MIN), SNAP_MAX);
    let h = Math.min(Math.max(Math.round(height), SNAP_MIN), SNAP_MAX);
    const keep = { pos: this.camera.position.clone(), target: this.orbit.target.clone(), near: this.camera.near, far: this.camera.far, aspect: this.camera.aspect };
    const handlesHelper = this.handles?.getHelper();
    const handlesWere = handlesHelper?.visible ?? false;
    const selectionWas = this.selection?.visible ?? false;
    // The Pose mode's target handles (pose/handles.ts) are left out too.
    const poseHandles = this.scene.getObjectByName("pose-handles");
    const poseHandlesWere = poseHandles?.visible ?? false;
    if (poseHandles !== undefined) poseHandles.visible = false;
    if (handlesHelper !== undefined) handlesHelper.visible = false;
    if (this.selection !== undefined) this.selection.visible = false;
    this.renderer.setClearColor(new Color(0xf2f2f2), 1);
    this.renderer.setPixelRatio(1);
    try {
      // The picture's own shape, so the fit frames what the picture will show (not the panel's).
      if (focus !== undefined) {
        this.camera.aspect = w / h;
        this.fit(focus);
      }
      for (;;) {
        this.renderer.setSize(w, h, false);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.render(this.scene, this.camera);
        const blob = await new Promise<Blob | null>((resolve) => this.canvas.toBlob(resolve, "image/png"));
        if (blob === null) throw new Error("the view could not be drawn to a picture");
        if (blob.size <= MAX_SNAPSHOT_BYTES || (w <= SNAP_MIN && h <= SNAP_MIN)) return new Uint8Array(await blob.arrayBuffer());
        w = Math.max(Math.floor(w / 2), SNAP_MIN);
        h = Math.max(Math.floor(h / 2), SNAP_MIN);
      }
    } finally {
      if (handlesHelper !== undefined) handlesHelper.visible = handlesWere;
      if (this.selection !== undefined) this.selection.visible = selectionWas;
      if (poseHandles !== undefined) poseHandles.visible = poseHandlesWere;
      this.renderer.setClearColor(0x000000, 0);
      this.camera.position.copy(keep.pos);
      this.orbit.target.copy(keep.target);
      this.camera.near = keep.near;
      this.camera.far = keep.far;
      this.camera.aspect = keep.aspect;
      this.camera.updateProjectionMatrix();
      this.orbit.update();
      this.resize(this.width, this.height);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    this.off.forEach((f) => f());
    this.handles?.dispose();
    this.orbit.dispose();
    this.selection?.dispose();
    this.grid.geometry.dispose();
    (this.grid.material as { dispose(): void }).dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
