// The scenes' place in the plugin's synced store. The store holds 1 MB for the WHOLE plugin (every scope's scene
// together), so when a save is refused for size the oldest untouched scenes are removed until it fits, never the one being
// written. "Oldest" comes from a small index key (key -> last touched, ms), because the document itself has no room for
// a time (its schema is strict); a scene the index doesn't know counts as the oldest. Writes to one scope run one after
// another, so a bot's edit and the person's can't overwrite each other.
import { createHash } from "node:crypto";
import { emptyDoc, MAX_DOC_BYTES, docBytes, validateDoc, type SceneDoc } from "../shared/doc";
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

export type Saved = { ok: true; /** How many other scenes were removed for it. */ dropped?: number } | { ok: false; error: string };

export class SceneStore {
  readonly #api: Pick<SceneApi, "storage">;
  readonly #now: () => number;
  readonly #tails = new Map<string, Promise<unknown>>();

  constructor(api: Pick<SceneApi, "storage">, now: () => number = Date.now) {
    this.#api = api;
    this.#now = now;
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
    const stored = await this.#api.storage.synced.get(storeKey(scope));
    if (stored === undefined || stored === null) return emptyDoc();
    const valid = validateDoc(stored);
    if ("error" in valid) throw new Error(UNREADABLE);
    return valid.doc;
  }

  /** Saves a scope's scene; when the store is full, removes the oldest other scenes until it fits. */
  async save(scope: Scope, doc: SceneDoc): Promise<Saved> {
    const key = storeKey(scope);
    const synced = this.#api.storage.synced;
    try {
      await synced.set(key, doc);
    } catch (first) {
      if (!isFull(first)) return { ok: false, error: says(first) };
      let freed = false;
      let dropped = 0;
      for (const victim of await this.#oldest(key)) {
        try {
          await synced.delete!(victim);
          dropped++;
        } catch {
          continue;
        }
        try {
          await synced.set(key, doc);
          freed = true;
          break;
        } catch (again) {
          if (!isFull(again)) return { ok: false, error: says(again) };
        }
      }
      if (!freed) return { ok: false, error: `the 3D store is full and no other scene is left to remove to make room: it holds 1 MB for every scene together, and this scene is ${docBytes(doc)} bytes (at most ${MAX_DOC_BYTES} each)` };
      await this.#forget(key);
      await this.#touch(key);
      return { ok: true, dropped };
    }
    await this.#touch(key);
    return { ok: true };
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
