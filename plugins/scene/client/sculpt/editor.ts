// Editing ONE mesh in place: sculpting (three.js's own `Sculptor`, derived from SculptGL), decimating and painting vertex
// colours, with one undo/redo history across all three. No React and no renderer here: the panel hands in the mesh and the
// camera, tests drive it with `strokeFromRay`. Nothing is written to a file here; the caller saves when the person says so.
//
// What `Sculptor` does that shapes this file: it REPLACES the mesh's geometry with a welded copy holding only positions,
// normals and triangles (so colours and texture coordinates of a sculpted mesh are dropped: `sculpt()` says so), it keeps its
// own spare capacity (read the result with `getGeometry()`, never cache `mesh.geometry`), and it has no symmetry and no undo.
// The source geometry it was given is left alone, which is what makes undo cheap: the geometry before a step is kept.
import { Raycaster, Vector2, Vector3, type BufferGeometry, type Camera, type Material, type Mesh } from "three";
import { Sculptor } from "three/examples/jsm/misc/Sculptor.js";
import { ORIGINAL } from "../graph";
import { colorAttribute, enableVertexColors, linearOf, meshOps, paintDab, paintFill, triangleCount, whyNotEditable, type MeshOps } from "../../shared/mesh-ops";

export const TOOLS = ["clay", "brush", "inflate", "smooth", "flatten", "pinch", "crease", "drag", "scale"] as const;
export type SculptTool = (typeof TOOLS)[number];

/** The undo history keeps at most this many steps and this many bytes of geometry (the oldest go first). */
export const MAX_UNDO_STEPS = 40;
export const MAX_UNDO_BYTES = 192 * 1024 * 1024;

type Step =
  | { kind: "geometry"; geometry: BufferGeometry; bytes: number; own: boolean }
  /** The `color` attribute before a paint step; `null` when the mesh had none (white everywhere). */
  | { kind: "color"; color: Float32Array | null; bytes: number };

const bytesOf = (g: BufferGeometry): number => {
  let n = g.index?.array.byteLength ?? 0;
  for (const k of Object.keys(g.attributes)) n += g.attributes[k]!.array.byteLength;
  return n;
};

export interface EditorHooks {
  /** What is drawn changed (the view draws again). */
  changed(): void;
  /** The edited state, or what can be undone, changed. */
  state?(): void;
  /** Sculpting stopped by something other than the person's own choice (a paint-all from the bot's tool): the panel
   *  moves its bar to Paint, whose brush works on the colours just made (the sculptor would drop them). */
  leftSculpt?(): void;
}

export interface SculptSettings { tool: SculptTool; size: number; strength: number; negative: boolean; detail: number }
export const DEFAULTS: Readonly<SculptSettings> = { tool: "clay", size: 50, strength: 0.5, negative: false, detail: 0.75 };

export class MeshEditor {
  private sculptor: Sculptor | undefined;
  private element: HTMLElement | undefined;
  private paintOff: (() => void) | undefined;
  private readonly undoSteps: Step[] = [];
  private redoSteps: Step[] = [];
  private readonly ownGeometries = new Set<BufferGeometry>();
  private readonly ownMaterials = new Set<Material>();
  /** The geometry (with its uv and colours) a sculpt began from, held until its first stroke is the first undo step. */
  private pendingOriginal: Extract<Step, { kind: "geometry" }> | undefined;
  private disposed = false;
  /** The mesh has been changed since the editor was given it (or since `markSaved`). */
  dirty = false;
  settings: SculptSettings = { ...DEFAULTS };
  /** The paint brush: a world radius (metres) and strength (0 to 1). */
  paint = { radius: 0.1, strength: 1, color: "#d94a4a" };

  /** An editor for ONE mesh, with its own history (the panel keeps one per part it has touched: `Editors`). */
  constructor(private readonly target: Mesh, private readonly camera: Camera, private readonly hooks: EditorHooks, private readonly ops: MeshOps = meshOps, private readonly label = "This part") {}

  get mesh(): Mesh { return this.target; }
  get sculpting(): boolean { return this.sculptor !== undefined; }
  get painting(): boolean { return this.paintOff !== undefined; }
  get canUndo(): boolean { return this.undoSteps.length > 0; }
  get canRedo(): boolean { return this.redoSteps.length > 0; }
  /** The triangles of the mesh now (while sculpting, Sculptor's geometry has spare room, which its draw range leaves out). */
  get triangles(): number {
    const g = this.target.geometry;
    return g.index !== null && Number.isFinite(g.drawRange.count) ? Math.min(g.drawRange.count, g.index.count) / 3 : triangleCount(g);
  }

  /** Why this mesh can't take the edit (`sculpt` also needs an even scale), as a sentence; undefined when it can. */
  refusal(sculpt: boolean): string | undefined {
    const why = whyNotEditable(this.target, sculpt);
    return why === undefined ? undefined : `${this.label} is ${why}: three.js's sculptor and simplifier work on plain single-material meshes.`;
  }

  private need(sculpt: boolean): void {
    const why = this.refusal(sculpt);
    if (why !== undefined) throw new Error(why);
  }

  /** Stops sculpting and painting (the edits and the history stay). */
  deactivate(): void {
    this.stopSculpt();
    this.stopPaint();
  }

  markSaved(): void {
    this.dirty = false;
    this.hooks.state?.();
  }

  dispose(): void {
    this.deactivate();
    this.undoSteps.splice(0).forEach((x) => this.forget(x));
    this.redoSteps.splice(0).forEach((x) => this.forget(x));
    this.disposed = true;
    for (const g of this.ownGeometries) g.dispose();
    for (const m of this.ownMaterials) m.dispose();
    this.ownGeometries.clear();
    this.ownMaterials.clear();
  }

  // ---- sculpting ------------------------------------------------------------------------------------------------
  /** Starts sculpting on `element` (the canvas): pointer strokes on the mesh change it. Returns a note when something the
   *  mesh had will be lost, or undefined; throws a sentence when sculpting can't start. */
  sculpt(element: HTMLElement): string | undefined {
    const mesh = this.target;
    this.need(true);
    this.stopPaint();
    this.stopSculpt();
    const geometry = mesh.geometry;
    const lost = ["uv", "uv1", "color", "skinIndex", "tangent"].filter((n) => geometry.getAttribute(n) !== undefined);
    // The geometry Sculptor is given stays as it is: it is the undo step of the first stroke (one undo gets it all back).
    this.pendingOriginal = lost.length > 0 ? { kind: "geometry", geometry, bytes: bytesOf(geometry), own: this.ownGeometries.has(geometry) } : undefined;
    this.sculptor = this.build(mesh, element);
    this.syncVertexColors();
    this.hooks.changed();
    return lost.length === 0 ? undefined : "Sculpting keeps the shape only: this part's colours and texture coordinates are dropped from it (undo brings them back).";
  }

  private build(mesh: Mesh, element: HTMLElement | undefined): Sculptor {
    const sculptor = new Sculptor(mesh, this.camera);
    const s = this.settings;
    sculptor.setTool(s.tool).setSize(s.size).setStrength(s.strength).setNegative(s.negative).setDetail(s.detail);
    sculptor.addEventListener("start", () => {
      // The state before this stroke: the geometry sculpting began from (first stroke, when it had attributes Sculptor drops),
      // else a copy of what Sculptor holds now.
      const first = this.pendingOriginal;
      this.pendingOriginal = undefined;
      if (first !== undefined) return void this.push(first);
      const geometry = sculptor.getGeometry();
      this.push({ kind: "geometry", geometry, bytes: bytesOf(geometry), own: true });
    });
    sculptor.addEventListener("change", () => this.hooks.changed());
    sculptor.addEventListener("end", () => {
      this.dirty = true;
      this.hooks.changed();
      this.hooks.state?.();
    });
    if (element !== undefined) {
      sculptor.connect(element);
      this.element = element;
    }
    return sculptor;
  }

  stopSculpt(): void {
    const sculptor = this.sculptor;
    if (sculptor === undefined) return;
    sculptor.endStroke();
    // Hand the mesh a compact geometry of its own (Sculptor's has spare room), so what is saved and drawn is just the surface.
    const mesh = this.target;
    const untouched = this.pendingOriginal;
    this.pendingOriginal = undefined;
    const compact = untouched !== undefined ? untouched.geometry : sculptor.getGeometry();
    sculptor.dispose();
    this.sculptor = undefined;
    this.element = undefined;
    // No stroke was made: the mesh goes back to what it was, with its uv and colours.
    if (mesh.geometry !== compact) mesh.geometry.dispose();
    mesh.geometry = compact;
    if (untouched === undefined || untouched.own) this.ownGeometries.add(compact);
    this.syncVertexColors();
    this.hooks.changed();
  }

  /** One brush stamp from a world ray, for tests and the bot (pointer strokes come through the canvas). */
  stamp(origin: Vector3, direction: Vector3, worldRadius: number): boolean {
    if (this.sculptor === undefined) throw new Error("Not sculpting.");
    return this.sculptor.strokeFromRay({ origin, direction } as never, worldRadius);
  }
  endStamps(): void { this.sculptor?.endStroke(); }

  set<K extends keyof SculptSettings>(key: K, value: SculptSettings[K]): void {
    this.settings = { ...this.settings, [key]: value };
    const s = this.sculptor;
    if (s === undefined) return;
    switch (key) {
      case "tool": s.setTool(value as SculptTool); this.settings = { ...this.settings, size: s.getSize(), strength: s.getStrength(), negative: s.getNegative() }; break;
      case "size": s.setSize(value as number); break;
      case "strength": s.setStrength(value as number); break;
      case "negative": s.setNegative(value as boolean); break;
      case "detail": s.setDetail(value as number); break;
    }
    this.hooks.state?.();
  }

  // ---- decimate -------------------------------------------------------------------------------------------------
  /** Replaces the mesh's geometry with one of about `ratio` of the triangles. Returns the counts. */
  async decimate(ratio: number): Promise<{ before: number; after: number }> {
    const mesh = this.target;
    this.need(false);
    const wasSculpting = this.element !== undefined && this.sculptor !== undefined ? this.element : undefined;
    this.stopSculpt();
    this.stopPaint();
    const before = mesh.geometry;
    const out = await this.ops.decimate(before, ratio);
    const step: Step = { kind: "geometry", geometry: before, bytes: bytesOf(before), own: this.ownGeometries.has(before) };
    mesh.geometry = out;
    this.ownGeometries.add(out);
    this.push(step);
    this.dirty = true;
    if (wasSculpting !== undefined) this.sculptor = this.build(mesh, wasSculpting);
    this.hooks.changed();
    this.hooks.state?.();
    return { before: triangleCount(before), after: triangleCount(out) };
  }

  // ---- painting -------------------------------------------------------------------------------------------------
  /** The mesh's own geometry and a material that draws vertex colours, made once. `originalKey` is the graph's record name. */
  private preparePaint(originalKey: string): BufferGeometry {
    const mesh = this.target;
    if (!this.ownGeometries.has(mesh.geometry)) {
      const own = mesh.geometry.clone();
      mesh.geometry = own;
      this.ownGeometries.add(own);
    }
    const made = enableVertexColors(mesh, originalKey);
    if (made !== undefined) this.ownMaterials.add(made);
    return mesh.geometry;
  }

  private colorStep(geometry: BufferGeometry): Step {
    const a = geometry.getAttribute("color");
    const copy = a === undefined ? null : new Float32Array(a.array as Float32Array);
    return { kind: "color", color: copy, bytes: copy?.byteLength ?? 0 };
  }

  /** Paints the whole mesh one colour (one undo step). */
  fill(hex: string, originalKey = "originalMaterial"): number {
    this.need(false);
    const wasSculpting = this.sculptor !== undefined;
    this.stopSculpt();
    const geometry = this.preparePaint(originalKey);
    this.push(this.colorStep(geometry));
    const n = paintFill(geometry, linearOf(hex));
    this.dirty = true;
    this.hooks.changed();
    this.hooks.state?.();
    if (wasSculpting) this.hooks.leftSculpt?.();
    return n;
  }

  /** One dab at a world ray's first hit on the mesh. Returns whether it hit. `newStep` starts an undo step first. */
  dab(ray: { origin: Vector3; direction: Vector3 }, newStep: boolean, originalKey = "originalMaterial"): boolean {
    const mesh = this.target;
    this.need(false);
    const hit = new Raycaster(ray.origin, ray.direction.clone().normalize()).intersectObject(mesh, false)[0];
    if (hit === undefined) return false;
    const geometry = this.preparePaint(originalKey);
    if (newStep) this.push(this.colorStep(geometry));
    // The brush radius is in metres in the world; the geometry is in the mesh's own space.
    const local = mesh.worldToLocal(hit.point.clone());
    const scale = Math.max(1e-9, mesh.getWorldScale(new Vector3()).x);
    paintDab(geometry, local, this.paint.radius / scale, linearOf(this.paint.color), this.paint.strength);
    this.dirty = true;
    this.hooks.changed();
    return true;
  }

  /** Pointer painting on `element`: press and drag over the mesh. */
  startPaint(element: HTMLElement, originalKey = "originalMaterial"): void {
    this.need(false);
    this.stopSculpt();
    this.stopPaint();
    const camera = this.camera;
    let down = false;
    const rayOf = (e: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      const ndc = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const r = new Raycaster();
      r.setFromCamera(ndc, camera);
      return r.ray;
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      if (this.dab(rayOf(e), true, originalKey)) {
        down = true;
        try { element.setPointerCapture(e.pointerId); } catch { /* a detached or synthetic target */ }
      }
    };
    const onMove = (e: PointerEvent) => { if (down) this.dab(rayOf(e), false, originalKey); };
    const onUp = () => {
      if (!down) return;
      down = false;
      this.hooks.state?.();
    };
    element.addEventListener("pointerdown", onDown);
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", onUp);
    this.paintOff = () => {
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onUp);
    };
  }

  stopPaint(): void {
    this.paintOff?.();
    this.paintOff = undefined;
  }

  // ---- history --------------------------------------------------------------------------------------------------
  private push(step: Step): void {
    if (this.disposed) return;
    this.undoSteps.push(step);
    this.redoSteps.forEach((r) => this.forget(r));
    this.redoSteps = [];
    let total = this.undoSteps.reduce((n, s) => n + s.bytes, 0);
    while (this.undoSteps.length > 1 && (this.undoSteps.length > MAX_UNDO_STEPS || total > MAX_UNDO_BYTES)) {
      const gone = this.undoSteps.shift()!;
      total -= gone.bytes;
      this.forget(gone);
    }
    this.hooks.state?.();
  }

  /** The material draws vertex colours exactly when the geometry has some (a mesh sculpted loses its `color` attribute, and a
   *  material still asking for it draws black). A shared material is copied first: its other users keep theirs. */
  private syncVertexColors(): void {
    const mesh = this.target;
    if (Array.isArray(mesh.material)) return;
    const want = mesh.geometry.getAttribute("color") !== undefined;
    const m = mesh.material as Material & { vertexColors?: boolean };
    if ((m.vertexColors === true) === want) return;
    let own = m;
    if (!this.ownMaterials.has(m)) {
      own = m.clone();
      this.ownMaterials.add(own);
      mesh.material = own;
    }
    (own as Material & { vertexColors?: boolean }).vertexColors = want;
    own.needsUpdate = true;
    // The graph puts `userData.originalMaterial` back on a reset and exports it: it must agree too, or a colour override
    // reset (or a save) brings back a material that asks for colours the mesh no longer has.
    const orig = mesh.userData[ORIGINAL] as (Material & { vertexColors?: boolean }) | Material[] | undefined;
    if (orig !== undefined && !Array.isArray(orig) && (orig.vertexColors === true) !== want) {
      if (orig === m) mesh.userData[ORIGINAL] = own;
      else {
        const copy = orig.clone() as Material & { vertexColors?: boolean };
        copy.vertexColors = want;
        this.ownMaterials.add(copy);
        mesh.userData[ORIGINAL] = copy;
      }
    }
  }

  /** A step leaves the history for good: a geometry of ours it held is freed (a shared model's is not ours to free). */
  private forget(step: Step): void {
    if (step.kind === "geometry" && step.own && this.ownGeometries.delete(step.geometry) && step.geometry !== this.target.geometry) step.geometry.dispose();
  }

  /** What the mesh holds now, as the same kind of step `step` is, so a redo can put it back. */
  private current(like: Step): Step {
    const mesh = this.target;
    if (like.kind === "geometry") {
      const g = this.sculptor !== undefined ? this.sculptor.getGeometry() : mesh.geometry.clone();
      return { kind: "geometry", geometry: g, bytes: bytesOf(g), own: true };
    }
    return this.colorStep(mesh.geometry);
  }

  private restore(step: Step): void {
    const mesh = this.target;
    if (step.kind === "geometry") {
      const was = this.sculptor !== undefined;
      const element = this.element;
      this.sculptor?.dispose();
      this.sculptor = undefined;
      const old = mesh.geometry;
      mesh.geometry = step.geometry;
      if (was || this.ownGeometries.delete(old)) old.dispose();
      if (step.own) this.ownGeometries.add(step.geometry);
      // Sculptor copies what it is given into a geometry of its own, so the step's stays whole.
      this.pendingOriginal = undefined;
      if (was) this.sculptor = this.build(mesh, element);
      this.syncVertexColors();
    } else {
      const a = colorAttribute(mesh.geometry);
      if (step.color === null) for (let i = 0; i < a.count; i++) a.setXYZ(i, 1, 1, 1);
      else a.array.set(step.color);
      a.needsUpdate = true;
    }
  }

  undo(): boolean {
    const step = this.undoSteps.pop();
    if (step === undefined) return false;
    this.redoSteps.push(this.current(step));
    this.restore(step);
    this.dirty = true;
    this.hooks.changed();
    this.hooks.state?.();
    return true;
  }

  redo(): boolean {
    const step = this.redoSteps.pop();
    if (step === undefined) return false;
    this.undoSteps.push(this.current(step));
    this.restore(step);
    this.dirty = true;
    this.hooks.changed();
    this.hooks.state?.();
    return true;
  }
}
