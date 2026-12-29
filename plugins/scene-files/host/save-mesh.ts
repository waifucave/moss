// Saving an edited mesh for the 3D panel (the `saveMesh` handler of this plugin's entry in the 3D plugin's point
// `scene.models`). The panel sends the mesh as GLB bytes in pieces (a call carries 64 KiB); on the last piece this writes
// `<original name>-edited.glb` NEXT TO the original (`-edited-2`, `-edited-3`… when a name is taken), never over a file, and
// answers with the new path, which the panel points the node at. The original is not touched.
const MAX_BYTES = 256 * 1024 * 1024;
const IDLE_MS = 60_000;
const MAX_OPEN = 4;

export interface SaveMeshPiece { id: string; seq: number; last: boolean; data: string; /** The original model's path in the file tree; none for a shape or a picked file. */ path?: string | null }
export type SaveMeshAnswer = { ok: true; path?: string; bytes?: number } | { ok: false; error: string };
export interface SaveMeshFiles {
  stat(path: string): Promise<{ type: string } | null>;
  write(path: string, data: Uint8Array): Promise<void>;
}

/** `chair.glb` -> `chair-edited.glb`, then `chair-edited-2.glb`… for the first name no file has. Undefined when the original has no place in the file tree to sit beside. */
export async function editedPath(original: string | null | undefined, exists: (p: string) => Promise<boolean>): Promise<string | undefined> {
  if (typeof original !== "string" || original === "" || original.startsWith("grant:")) return undefined;
  const slash = original.lastIndexOf("/");
  if (slash < 0) return undefined;
  const dir = original.slice(0, slash + 1);
  const file = original.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  const stem = (dot > 0 ? file.slice(0, dot) : file).replace(/-edited(-\d+)?$/, "");
  for (let n = 1; n < 1000; n++) {
    const candidate = `${dir}${stem}-edited${n === 1 ? "" : `-${n}`}.glb`;
    if (!(await exists(candidate))) return candidate;
  }
  return undefined;
}

export const NO_PLACE = "This part has no model file in the file tree to sit beside (a shape, or a file that was picked rather than found in the tree), so the edited mesh wasn't written. Use Save as to write the whole scene, edits included.";

export class MeshSaves {
  readonly #open = new Map<string, { parts: Uint8Array[]; next: number; size: number; at: number }>();
  /** Whole meshes are named and written one after another: two at once would find the same free name, and one would be gone. */
  #turn: Promise<unknown> = Promise.resolve();
  constructor(private readonly files: () => SaveMeshFiles, private readonly now: () => number = Date.now) {}

  async piece(args: unknown): Promise<SaveMeshAnswer> {
    const a = (args ?? {}) as Partial<SaveMeshPiece>;
    if (typeof a.id !== "string" || a.id === "" || a.id.length > 64 || !Number.isInteger(a.seq) || typeof a.last !== "boolean" || typeof a.data !== "string") return { ok: false, error: "not a piece of a mesh" };
    const t = this.now();
    for (const [k, v] of this.#open) if (t - v.at > IDLE_MS) this.#open.delete(k);
    let up = this.#open.get(a.id);
    if (a.seq === 0) {
      if (up === undefined && this.#open.size >= MAX_OPEN) return { ok: false, error: "too many saves at once" };
      up = { parts: [], next: 0, size: 0, at: t };
      this.#open.set(a.id, up);
    }
    if (up === undefined || a.seq !== up.next) {
      this.#open.delete(a.id);
      return { ok: false, error: "a piece of the mesh was lost on the way, so nothing was written" };
    }
    const bytes = new Uint8Array(Buffer.from(a.data, "base64"));
    up.size += bytes.length;
    if (up.size > MAX_BYTES) {
      this.#open.delete(a.id);
      return { ok: false, error: "the mesh is bigger than 256 MB, so nothing was written" };
    }
    up.parts.push(bytes);
    up.next++;
    up.at = t;
    if (!a.last) return { ok: true };
    this.#open.delete(a.id);
    const { path } = a, whole = up;
    const run = this.#turn.then(() => this.#write(path, whole));
    this.#turn = run.catch(() => undefined);
    return run;
  }

  async #write(path: string | null | undefined, up: { parts: Uint8Array[]; size: number }): Promise<SaveMeshAnswer> {
    const f = this.files();
    let target: string | undefined;
    try {
      target = await editedPath(path, async (p) => (await f.stat(p)) !== null);
    } catch (e) {
      // Whether a name is taken isn't known: writing there might be over a file.
      return { ok: false, error: `the file could not be written: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
    }
    if (target === undefined) return { ok: false, error: NO_PLACE };
    const out = new Uint8Array(up.size);
    let at = 0;
    for (const p of up.parts) { out.set(p, at); at += p.length; }
    if (out.length < 12 || new TextDecoder().decode(out.subarray(0, 4)) !== "glTF") return { ok: false, error: "that is not a glb file, so nothing was written" };
    try {
      await f.write(target, out);
    } catch (e) {
      return { ok: false, error: `the file could not be written: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
    }
    return { ok: true, path: target, bytes: out.length };
  }
}
