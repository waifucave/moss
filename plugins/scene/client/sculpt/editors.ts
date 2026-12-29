// The panel's meshes under edit: one `MeshEditor` (with its own undo history) per mesh the person or the bot has touched,
// and at most one of them sculpting or painting at a time. The node-level steps both use (simplify, paint all) live here too,
// so a bot's `scene_decimate` and the person's button run the same code and leave the same undoable steps.
import type { Camera, Mesh, Object3D } from "three";
import { RATIO_MAX, RATIO_MIN } from "../../shared/mesh-ops";
import { MeshEditor, type EditorHooks } from "./editor";
import { partsOf } from "./parts";

export type NodeResult = { ok: true; note: string } | { ok: false; error: string };

export class Editors {
  private readonly byMesh = new Map<Mesh, MeshEditor>();
  private activeEditor: MeshEditor | undefined;

  constructor(private readonly hooks: EditorHooks, private readonly camera: () => Camera | undefined) {}

  /** The editor of `mesh`, made on first use. */
  of(mesh: Mesh, label: string): MeshEditor {
    let e = this.byMesh.get(mesh);
    if (e === undefined) {
      const camera = this.camera();
      if (camera === undefined) throw new Error("There is no view to edit in (the 3D view needs graphics acceleration).");
      e = new MeshEditor(mesh, camera, this.hooks, undefined, label);
      this.byMesh.set(mesh, e);
    }
    return e;
  }

  get active(): MeshEditor | undefined { return this.activeEditor; }

  /** Makes `editor` the one that sculpts or paints: whichever was, stops. */
  activate(editor: MeshEditor | undefined): void {
    if (this.activeEditor !== undefined && this.activeEditor !== editor) this.activeEditor.deactivate();
    this.activeEditor = editor;
  }

  /** Whether any mesh of the node has edits not yet saved. */
  dirty(object: Object3D, id: string): boolean {
    return partsOf(object, id).some((p) => this.byMesh.get(p.mesh)?.dirty === true);
  }

  /** Whether any mesh of the scene has edits not yet saved: they live in this panel alone. */
  get unsaved(): boolean {
    return [...this.byMesh.values()].some((e) => e.dirty);
  }

  /** Lets go of the editors whose mesh is no longer under `root` (its node was removed, or shows another file). */
  keepUnder(root: Object3D): void {
    for (const [mesh, e] of [...this.byMesh]) {
      let at: Object3D | null = mesh;
      while (at !== null && at !== root) at = at.parent;
      if (at === root) continue;
      if (this.activeEditor === e) this.activeEditor = undefined;
      e.dispose();
      this.byMesh.delete(mesh);
    }
  }

  markSaved(object: Object3D, id: string): void {
    for (const p of partsOf(object, id)) this.byMesh.get(p.mesh)?.markSaved();
  }

  /** Simplifies every part of the node that can be (each one undo step on its own part) to about `ratio` of its triangles. */
  async decimateNode(object: Object3D, id: string, ratio: number): Promise<NodeResult> {
    if (!(ratio >= RATIO_MIN && ratio <= RATIO_MAX)) return { ok: false, error: `the share of triangles to keep must be between ${RATIO_MIN} and ${RATIO_MAX}` };
    const parts = partsOf(object, id);
    if (parts.length === 0) return { ok: false, error: "this node has no mesh to simplify (a group holds only other nodes)" };
    let before = 0, after = 0, done = 0;
    const skipped: string[] = [];
    for (const p of parts) {
      const e = this.of(p.mesh, p.name);
      const why = e.refusal(false);
      if (why !== undefined) { skipped.push(`${p.name} (${why.replace(/^.*? is /, "").replace(/:.*$/, "")})`); continue; }
      try {
        const r = await e.decimate(ratio);
        before += r.before;
        after += r.after;
        done++;
      } catch (err) {
        skipped.push(`${p.name} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (done === 0) return { ok: false, error: `nothing was simplified: ${skipped.join("; ")}` };
    return { ok: true, note: `Simplified ${done} part${done === 1 ? "" : "s"} from ${before} to ${after} triangles${skipped.length > 0 ? `; left alone: ${skipped.join("; ")}` : ""}. Undo in the panel steps it back. The edit is kept in the panel and goes to a file when the scene is saved or exported.` };
  }

  /** Paints every part of the node one colour as vertex colours (one undo step per part). */
  paintNode(object: Object3D, id: string, color: string): NodeResult {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) return { ok: false, error: "a colour is #rrggbb" };
    const parts = partsOf(object, id);
    if (parts.length === 0) return { ok: false, error: "this node has no mesh to paint (a group holds only other nodes)" };
    let done = 0;
    const skipped: string[] = [];
    for (const p of parts) {
      const e = this.of(p.mesh, p.name);
      const why = e.refusal(false);
      if (why !== undefined) { skipped.push(p.name); continue; }
      e.fill(color);
      done++;
    }
    if (done === 0) return { ok: false, error: `nothing was painted: ${skipped.join(", ")} can't take vertex colours (skinned, instanced or several materials)` };
    return { ok: true, note: `Painted ${done} part${done === 1 ? "" : "s"} ${color}${skipped.length > 0 ? `; left alone: ${skipped.join(", ")}` : ""}. The colours are saved with the mesh when the scene is saved or exported.` };
  }

  /** Lets go of the editors of a node's parts (its mesh objects are going: they were saved to a file, or removed). */
  release(object: Object3D, id: string): void {
    for (const p of partsOf(object, id)) {
      const e = this.byMesh.get(p.mesh);
      if (e === undefined) continue;
      if (this.activeEditor === e) this.activeEditor = undefined;
      e.dispose();
      this.byMesh.delete(p.mesh);
    }
    this.hooks.state?.();
  }

  deactivateAll(): void {
    this.activate(undefined);
  }

  dispose(): void {
    for (const e of this.byMesh.values()) e.dispose();
    this.byMesh.clear();
    this.activeEditor = undefined;
  }
}
