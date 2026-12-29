// The host half's working core, over the plugin API: applies operations (the person's, from the panel, and a bot's, from
// the tools) one after another per scope, saves each result, announces it to the open panels, keeps what the panel
// reports about the model files it loaded, and puts the requests only an open panel can answer (a snapshot, an export).
import { EVENT_CHANGED, EVENT_EXPORT, type ApplyResult, type ChangedMessage, type GetResult, type SceneCopy, type Scope } from "../shared/contract";
import type { SceneDoc } from "../shared/doc";
import { applyOp } from "../shared/ops";
import { askFirst, EXPORT_MS, Requests, SNAPSHOT_MS, takeSnapshot, type Picture } from "./requests";
import { sceneOf, SceneStore, storeKey } from "./store";
import { Uploads, type UploadAnswer } from "./uploads";
import type { ModelInfo, SceneApi } from "./types";

/** At most this many model reports are kept (the oldest go first); each is small. */
const MODEL_INFO_MAX = 300;
const NAMES_MAX = 500;
const NAME_LEN = 160;

export type ExportResult = { ok: true; bytes?: number } | { ok: false; error: string } | undefined;

export class Scenes {
  readonly store: SceneStore;
  readonly requests = new Requests();
  readonly #api: SceneApi;
  readonly #info = new Map<string, ModelInfo>();
  readonly uploads: Uploads;

  /** The scopes asked for so far, by their scene's key: whose panel to tell when another environment's store arrives. */
  readonly #scopes = new Map<string, Scope>();

  constructor(api: SceneApi, now?: () => number, uploadOptions: { max?: number; idleMs?: number } = {}) {
    this.#api = api;
    this.store = new SceneStore(api, { ...(now === undefined ? {} : { now }), taken: (key) => void this.#taken(key).catch(() => undefined) });
    this.uploads = new Uploads(() => {
      const files = "files" in api ? (api as { files?: { write(p: string, d: Uint8Array): Promise<void> } }).files : undefined;
      return files === undefined ? undefined : (p, d) => files.write(p, d);
    }, { ...uploadOptions, onPiece: (id) => this.requests.extend(id) });
  }

  /** A piece of a big file the panel sends for an export in progress. */
  exportData(args: unknown): Promise<UploadAnswer> {
    return this.uploads.piece(args);
  }

  read(scope: Scope): Promise<SceneDoc> {
    this.#scopes.set(storeKey(scope), scope);
    return this.store.read(scope);
  }

  /** What a panel shows of a scope: its scene, the copies kept of it, and where a scene is that hasn't come here. */
  async get(scope: Scope): Promise<GetResult> {
    const doc = await this.read(scope), copies = await this.store.copies(scope), elsewhere = await this.store.elsewhere(scope);
    return { doc, ...(copies.length === 0 ? {} : { copies: copies.slice(0, 20), moreCopies: copies.length > 20 }), ...(elsewhere === undefined ? {} : { elsewhere }) };
  }

  async #taken(key: string): Promise<void> {
    const scope = this.#scopes.get(sceneOf(key));
    if (scope !== undefined) await this.announce(scope, await this.store.read(scope), await this.store.copies(scope));
  }

  removeCopy(scope: Scope, id: string): Promise<ApplyResult> {
    return this.store.locked(scope, async () => {
      const result = await this.store.removeCopy(scope, id);
      if (!result.ok) return result;
      const doc = await this.read(scope);
      await this.announce(scope, doc, await this.store.copies(scope));
      return { ok: true as const, doc };
    });
  }

  /** Shows a kept copy as the scene; what was shown is kept in its place. */
  swap(scope: Scope, copy: string): Promise<ApplyResult> {
    return this.store.locked(scope, async () => {
      const r = await this.store.swap(scope, copy);
      if (!r.ok) return { ok: false as const, error: r.error };
      const doc = await this.read(scope);
      await this.announce(scope, doc, await this.store.copies(scope));
      return { ok: true as const, doc };
    });
  }

  /** Applies one operation to a scope's scene: saved, then announced; a refusal changes and announces nothing. */
  apply(scope: Scope, op: unknown): Promise<ApplyResult> {
    const once = async (again: number): Promise<ApplyResult> => {
      let doc: SceneDoc;
      try {
        doc = await this.read(scope);
      } catch (e) {
        return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
      }
      const result = applyOp(doc, op);
      if ("error" in result) return { ok: false as const, error: result.error };
      const saved = await this.store.save(scope, result.doc);
      if (!saved.ok) return saved.moved === true && again > 0 ? once(again - 1) : { ok: false as const, error: saved.error };
      await this.announce(scope, result.doc);
      return { ok: true as const, doc: result.doc, ...(result.id === undefined ? {} : { id: result.id }), ...(result.note === undefined ? {} : { note: result.note }) };
    };
    return this.store.locked(scope, () => once(5));
  }

  /** Tells the open panels the scene changed (they redraw). A failed send never undoes a saved scene. */
  async announce(scope: Scope, doc: SceneDoc, copies?: readonly SceneCopy[]): Promise<void> {
    const message: ChangedMessage = { scope, doc, ...(copies === undefined ? {} : { copies: copies.slice(0, 20), moreCopies: copies.length > 20 }) };
    try {
      await this.#api.ui.send(EVENT_CHANGED, message);
    } catch {
      // the panel reads the scene again when it opens; the scene is saved
    }
  }

  /** A snapshot from the open panel; undefined when no panel answered. */
  snapshot(scope: Scope, o: { width: number; height: number; focus?: string }, ms = SNAPSHOT_MS): Promise<Picture | undefined> {
    return takeSnapshot(this.requests, this.#api, { scope, width: o.width, height: o.height, ...(o.focus === undefined ? {} : { focus: o.focus }) }, ms);
  }

  /** The open panel writes the scene to `path`; undefined when no panel answered. With `write` (a bot's export: the tool
   *  call's own `files.write`) a file the panel sends in pieces is only buffered here and written by `write`, so the write
   *  is made as the caller of the tool call, not as the panel's. */
  async export(scope: Scope, format: string, path: string, ms = EXPORT_MS, o: { write?: (path: string, data: Uint8Array) => Promise<void> } = {}): Promise<ExportResult> {
    let sent: string | undefined;
    const a = (await askFirst(this.requests, this.#api, EVENT_EXPORT, { scope, format, path }, ms, (id) => { sent = id; this.uploads.expect(id, scope, path, o.write !== undefined); })) as { ok?: unknown; error?: unknown; bytes?: unknown } | undefined;
    const held = sent === undefined ? undefined : this.uploads.take(sent);
    if (sent !== undefined) this.uploads.drop(sent);
    if (a === undefined) return undefined;
    if (a.ok !== true) return { ok: false, error: typeof a.error === "string" ? a.error.slice(0, 300) : "the panel could not write it" };
    if (held !== undefined && o.write !== undefined) {
      try {
        await o.write(path, held);
      } catch (e) {
        return { ok: false, error: `the file could not be written: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
      }
      return { ok: true, bytes: held.length };
    }
    // A bot's export is written by its own call: a panel that says done without having sent the file in pieces has not given
    // it anything to write, so this is not a success.
    if (o.write !== undefined) return { ok: false, error: "the panel must send the file in pieces, and it did not, so nothing was written" };
    return { ok: true, ...(typeof a.bytes === "number" ? { bytes: a.bytes } : {}) };
  }

  /** What the panel reports of a model file it loaded: kept in memory, the latest per (scope, path). */
  noteModel(info: unknown): boolean {
    const v = info as Partial<Record<keyof ModelInfo, unknown>> | null;
    if (v === null || typeof v !== "object") return false;
    const s = v.scope as { session?: unknown; bot?: unknown } | undefined;
    const scope: Scope | undefined = typeof s?.session === "string" && s.session !== "" ? { session: s.session } : typeof s?.bot === "string" && s.bot !== "" ? { bot: s.bot } : undefined;
    if (scope === undefined || typeof v.path !== "string" || v.path === "") return false;
    const b = v.bounds as { min?: unknown; max?: unknown } | undefined;
    const vec = (x: unknown): [number, number, number] | undefined => (Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number" && Number.isFinite(n)) ? ([x[0], x[1], x[2]] as [number, number, number]) : undefined);
    const min = vec(b?.min), max = vec(b?.max);
    const names = (x: unknown): string[] => (Array.isArray(x) ? x.filter((n): n is string => typeof n === "string").slice(0, NAMES_MAX).map((n) => n.slice(0, NAME_LEN)) : []);
    const entry: ModelInfo = {
      scope, path: v.path.slice(0, 512),
      ...(min !== undefined && max !== undefined ? { bounds: { min, max } } : {}),
      nodeNames: names(v.nodeNames), boneNames: names(v.boneNames),
      triangles: typeof v.triangles === "number" && Number.isFinite(v.triangles) && v.triangles >= 0 ? Math.floor(v.triangles) : 0,
      ...(typeof v.error === "string" && v.error !== "" ? { error: v.error.slice(0, 300) } : {}),
    };
    const key = `${storeKey(scope)}\n${entry.path}`;
    this.#info.delete(key);
    this.#info.set(key, entry);
    while (this.#info.size > MODEL_INFO_MAX) this.#info.delete(this.#info.keys().next().value!);
    return true;
  }

  modelInfo(scope: Scope, path: string): ModelInfo | undefined {
    return this.#info.get(`${storeKey(scope)}\n${path}`);
  }

  stop(): void {
    this.store.stop();
    this.uploads.dropAll();
    this.requests.clear();
  }
}
