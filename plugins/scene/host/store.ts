// Where the scenes are kept. Every scene is a file in the plugin's data folder on this environment, and none is ever deleted:
// a scene is a person's work. The plugin's synced store, 1 MB for all scenes together, only carries them to the person's
// other environments: when it is full the scenes left alone longest leave IT, each once its file is written here. Of the two
// copies the one changed more often (`rev`) is the scene, so a change made on another environment is taken over. "Longest"
// comes from a small index key (key -> last touched, ms), because the document itself has no room for a time (its schema is
// strict); a scene the index doesn't know counts as the oldest. Writes to one scope run one after another, so a bot's edit
// and the person's can't overwrite each other.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { emptyDoc, validateDoc, type SceneDoc } from "../shared/doc";
import { STORAGE_PREFIX, sceneKey, UNREADABLE, type Scope } from "../shared/contract";
import type { SceneApi } from "./types";

/** What the core accepts as a store key (`STORE_KEY_RE` in the core's plugin host). */
const STORE_KEY = /^(?!\.)(?!moss\.)(?!.*\.\.)[A-Za-z0-9._-]{1,128}$/;
/** Where the last-touched times are kept. */
export const TOUCHED_KEY = "scene-touched";
/** A scene is marked touched again only when the last mark is older than this (fewer writes). */
const TOUCH_EVERY_MS = 30_000;
const FALLBACK_PREFIX = "scene.";

/** The store key of a scope's scene: the contract's `sceneKey` when the store accepts it, otherwise the same scope in a
 *  form it does (ids may hold `/`, `:` or be long; the key is a plain name of at most 128 characters). */
export function storeKey(scope: Scope): string {
  const wanted = sceneKey(scope);
  if (STORE_KEY.test(wanted)) return wanted;
  const raw = "session" in scope ? scope.session : scope.bot;
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
  return `${FALLBACK_PREFIX}${"session" in scope ? "s" : "b"}.${safe}-${createHash("sha1").update(raw).digest("hex").slice(0, 10)}`;
}

const isSceneKey = (k: string): boolean => k !== TOUCHED_KEY && (k.startsWith(STORAGE_PREFIX) || k.startsWith(FALLBACK_PREFIX));
const isFull = (e: unknown): boolean => e instanceof Error && /holds up to|too (big|large)|full/i.test(e.message);
const says = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export type Saved = { ok: true } | { ok: false; error: string };

/** A file that is there and isn't JSON: kept as it is, and never taken for an empty scene. */
const DAMAGED = Symbol("a scene's file that can't be read");
const revOf = (v: unknown): number => {
  const rev = v !== null && typeof v === "object" ? (v as { rev?: unknown }).rev : undefined;
  return typeof rev === "number" ? rev : -1;
};

export class SceneStore {
  readonly #api: Pick<SceneApi, "storage">;
  readonly #now: () => number;
  readonly #tails = new Map<string, Promise<unknown>>();
  /** Every write of a file goes one after another: a copy taken over from the synced store never lands on a newer save. */
  #writes: Promise<unknown> = Promise.resolve();
  #off: (() => void) | undefined;

  constructor(api: Pick<SceneApi, "storage">, now: () => number = Date.now) {
    this.#api = api;
    this.#now = now;
  }

  /** Writes the scenes the synced store holds to their files here, now and as other environments' scenes come in. */
  async start(): Promise<void> {
    const synced = this.#api.storage.synced;
    if (this.#folder === undefined) return;
    const keep = (key: string): Promise<unknown> => this.#inLine(() => this.#keep(key)).catch(() => undefined);
    this.#off = synced.watch?.((key) => { if (isSceneKey(key)) void keep(key); });
    for (const key of (await synced.keys?.().catch(() => [])) ?? []) if (isSceneKey(key)) await keep(key);
  }

  stop(): void {
    this.#off?.();
    this.#off = undefined;
  }

  /** `fn` after every earlier job on the same scope has finished (whether it failed or not). */
  async locked<T>(scope: Scope, fn: () => Promise<T>): Promise<T> {
    const key = storeKey(scope);
    const run = (this.#tails.get(key) ?? Promise.resolve()).then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.#tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }

  /** A scope's scene; an empty one where none is kept. A kept one this build can't read is refused: taken for an empty scene, the
   *  next change would be written over it. */
  async read(scope: Scope): Promise<SceneDoc> {
    const key = storeKey(scope);
    const file = await this.#file(key), carried = await this.#api.storage.synced.get(key);
    const kept = carried !== undefined && carried !== null && (file === undefined || file === DAMAGED || revOf(carried) > revOf(file)) ? carried : file;
    if (kept === undefined) return emptyDoc();
    const valid = kept === DAMAGED ? undefined : validateDoc(kept);
    if (valid === undefined || "error" in valid) throw new Error(UNREADABLE);
    return valid.doc;
  }

  /** Saves a scope's scene: to its file here, then to the synced store for the person's other environments. */
  async save(scope: Scope, doc: SceneDoc): Promise<Saved> {
    const key = storeKey(scope);
    if (this.#folder === undefined) {
      // A MOSS without data folders: the synced store is all there is, and nothing in it makes room for another scene.
      try {
        await this.#api.storage.synced.set(key, doc);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: isFull(e) ? "the 3D scenes' store is full, so this change was not saved. No scene was removed for it" : says(e) };
      }
    }
    return this.#inLine(async () => {
      try {
        await this.#write(key, doc);
      } catch (e) {
        return { ok: false, error: `the scene could not be saved: ${says(e)}` };
      }
      await this.#carry(key, doc).catch(() => undefined);
      return { ok: true };
    });
  }

  #inLine<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#writes.then(job, job);
    this.#writes = run.catch(() => undefined);
    return run;
  }

  get #folder(): string | undefined {
    const data = this.#api.storage.dataFolder;
    return data === undefined ? undefined : join(data, "scenes");
  }

  /** A scene's file; undefined where there is none. One that can't be opened is an error, not a missing one. */
  async #file(key: string): Promise<unknown> {
    if (this.#folder === undefined) return undefined;
    let text: string;
    try {
      text = await readFile(join(this.#folder, `${key}.json`), "utf8");
    } catch (e) {
      if ((e as { code?: unknown }).code === "ENOENT") return undefined;
      throw e;
    }
    try {
      return JSON.parse(text);
    } catch {
      return DAMAGED;
    }
  }

  /** The whole new file or the old one, never half of it. */
  async #write(key: string, value: unknown): Promise<void> {
    await mkdir(this.#folder!, { recursive: true });
    const to = join(this.#folder!, `${key}.json`), part = `${to}.${randomUUID()}.part`;
    try {
      await writeFile(part, JSON.stringify(value));
      await rename(part, to);
    } catch (e) {
      await rm(part, { force: true }).catch(() => undefined);
      throw e;
    }
  }

  /** The synced store's copy of a scene written to its file, unless the file is as new. */
  async #keep(key: string): Promise<void> {
    const carried = await this.#api.storage.synced.get(key);
    if (carried === undefined || carried === null) return;
    const file = await this.#file(key);
    if (file === undefined || file === DAMAGED || revOf(carried) > revOf(file)) await this.#write(key, carried);
  }

  /** Puts a saved scene in the synced store; where that is full, the scenes left alone longest leave it, each kept in its file. */
  async #carry(key: string, doc: SceneDoc): Promise<void> {
    const synced = this.#api.storage.synced;
    try {
      await synced.set(key, doc);
    } catch (first) {
      if (!isFull(first)) return;
      for (const other of await this.#oldest(key)) {
        try {
          await this.#keep(other);
          await synced.delete!(other);
          await synced.set(key, doc);
          break;
        } catch {
          continue;
        }
      }
      await this.#forget(key);
    }
    await this.#touch(key);
  }

  async #touched(): Promise<Record<string, number>> {
    try {
      const v = await this.#api.storage.synced.get(TOUCHED_KEY);
      if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === "number"));
    } catch {
      return {};
    }
  }

  async #touch(key: string): Promise<void> {
    try {
      const t = await this.#touched();
      const now = this.#now();
      if (t[key] !== undefined && now - t[key]! < TOUCH_EVERY_MS) return;
      await this.#api.storage.synced.set(TOUCHED_KEY, { ...t, [key]: now });
    } catch {
      // the time is a hint for pruning; a scene saved is saved
    }
  }

  /** Takes pruned scenes' marks off the index (those whose scene is gone). */
  async #forget(keep: string): Promise<void> {
    const synced = this.#api.storage.synced;
    try {
      const have = new Set(await synced.keys!());
      const t = await this.#touched();
      const next = Object.fromEntries(Object.entries(t).filter(([k]) => have.has(k) || k === keep));
      if (Object.keys(next).length !== Object.keys(t).length) await synced.set(TOUCHED_KEY, next);
    } catch {
      // as above
    }
  }

  /** Every other scene's key, oldest first. Empty when the store can't list or delete. */
  async #oldest(except: string): Promise<string[]> {
    const synced = this.#api.storage.synced;
    if (typeof synced.keys !== "function" || typeof synced.delete !== "function") return [];
    const t = await this.#touched();
    let keys: string[];
    try {
      keys = await synced.keys();
    } catch {
      return [];
    }
    return keys.filter((k) => k !== except && isSceneKey(k)).sort((a, b) => (t[a] ?? 0) - (t[b] ?? 0) || (a < b ? -1 : 1));
  }
}
