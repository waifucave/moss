// Storage (spec §5.4 "Storage"): each plugin's data folder on each computer and its synced store.
//
// * The data folder is `<home>/plugin-data/<id>/` (a child's under its parent's, `plugin-data/moss/web/`), never
//   synced, kept when the plugin is removed, and fenced from bots' writes (§9.1, the fence's `plugin-data`). The core
//   makes it (0700) when a host half asks for it.
// * The synced store holds up to 1 MB of JSON per plugin (`SYNCED_STORE_LIMIT_BYTES`, counted as UTF-8 of the whole
//   store), keyed by strings of at most 256 characters. It sits in the fenced settings folder
//   (`<home>/settings/plugin-stores/`), never in the plugin's folder or its data folder: a plugin's own `stdio`
//   server can write its data folder, and the store is where add-on hashes a user OK'd live (§5.4 "Add-ons"). Lane H
//   syncs these files with the account's settings; here they are this computer's copy.
// * A plugin reaches only its own store and folder: the plugin is the one the host stamped (review S3), never one an
//   argument names.
import { SYNCED_STORE_LIMIT_BYTES } from "@waifucave/moss-plugin-sdk";
import { join } from "node:path";
import { errorCode, fileLanded, queuedText, queueFileWrite } from "../../file-writes";
import { ContractError, Listeners, type Unsubscribe } from "../../contracts/common";
import { listenerArg, stringArg, type ApiHandlers } from "./router";
import { lastKeptAside, pluginDataFolder, pluginPath, readJsonOrKeepAside } from "../paths";

export { pluginDataFolder, pluginPath };

export interface SyncedStoreBackend {
  read(pluginId: string): Record<string, unknown>;
  write(pluginId: string, values: Record<string, unknown>): void;
  /** Resolves once what was last written is kept, and rejects when it couldn't be. Without it a write is kept when it returns. */
  written?(pluginId: string): Promise<void>;
  /** When the plugin's file was last found damaged and moved aside: what it held then is gone without having been removed. */
  damagedAt?(pluginId: string): number | undefined;
}

/** The store files under `<home>/settings/plugin-stores/<id>.json`, written whole beside the main thread (file-writes.ts); a read sees the newest. */
export function fileSyncedStores(mossHome: string): SyncedStoreBackend {
  const file = (id: string) => `${pluginPath(join(mossHome, "settings", "plugin-stores"), id)}.json`;
  return {
    read(id) {
      const f = file(id);
      const queued = queuedText(f);
      if (queued !== undefined) return queued.text === undefined ? {} : JSON.parse(String(queued.text)) as Record<string, unknown>;
      return readJsonOrKeepAside(f, `${id}'s synced store`);
    },
    write(id, values) {
      void queueFileWrite(file(id), JSON.stringify(values), { mode: 0o600, dirMode: 0o700, flush: true, what: `${id}'s synced store` });
    },
    written: (id) => fileLanded(file(id)),
    damagedAt: (id) => lastKeptAside(file(id)),
  };
}

export function memorySyncedStores(): SyncedStoreBackend & { data: Map<string, Record<string, unknown>> } {
  const data = new Map<string, Record<string, unknown>>();
  return { data, read: (id) => structuredClone(data.get(id) ?? {}), write: (id, v) => void data.set(id, structuredClone(v)) };
}

/** JSON data only: what the store keeps is what comes back, on every computer. */
function jsonValue(value: unknown): unknown {
  if (value === undefined) throw new ContractError("invalid", "the synced store takes JSON values; delete a key instead of storing undefined");
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    text = undefined;
  }
  if (text === undefined) throw new ContractError("invalid", "the synced store takes JSON values");
  const back = JSON.parse(text);
  if (!sameJson(back, value)) throw new ContractError("invalid", "the synced store takes JSON values (no bytes, dates, maps or undefined)");
  return back;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (!Array.isArray(b) && Object.getPrototypeOf(b) !== Object.prototype) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** A store key: a plain name of at most 128 characters (letters, digits, `.`, `_`, `-`), never starting with a dot,
 *  never holding `..`, and never under `moss.`, which MOSS keeps for its own keys in a plugin's store (§5.4: the
 *  add-on hashes a user OK'd). A key only names a field of the plugin's own store file (`fileSyncedStores` keeps one
 *  file per plugin, named from the plugin's id the host stamped), so it never names a file; the rule keeps keys
 *  readable and leaves no room to try. */
export const STORE_KEY_RE = /^(?!\.)(?!moss\.)(?!.*\.\.)[A-Za-z0-9._-]{1,128}$/;

/** Names every object has, which a key never takes. */
const OBJECT_NAMES = new Set(["__proto__", "constructor", "prototype"]);

function checkKey(key: string): string {
  if (!STORE_KEY_RE.test(key) || OBJECT_NAMES.has(key)) throw new ContractError("invalid", `${JSON.stringify(key.slice(0, 64))} isn't a store key: letters, digits, ".", "_" and "-", at most 128, not starting with "." or "moss.", no ".."`);
  return key;
}

export class SyncedStores {
  readonly #backend: SyncedStoreBackend;
  readonly #listeners = new Map<string, Listeners<string>>();
  readonly #changed: ((pluginId: string, key: string) => void) | undefined;
  readonly #all = new Listeners<{ pluginId: string; key: string }>();

  /** `changed` hears every key that changes, of every plugin (the daemon tells each plugin's own UI layer). */
  constructor(backend: SyncedStoreBackend, opts: { changed?(pluginId: string, key: string): void } = {}) {
    this.#backend = backend;
    this.#changed = opts.changed;
  }

  #emit(pluginId: string, key: string): void {
    this.#listeners.get(pluginId)?.emit(key);
    this.#all.emit({ pluginId, key });
    try {
      this.#changed?.(pluginId, key);
    } catch {
      // a listener's failure never undoes the write
    }
  }

  /** Resolves once what was last set, deleted or taken for this plugin is on the disk: awaited before anyone is told it is kept, and before a
   *  synced record says this computer holds it. */
  async written(pluginId: string): Promise<void> {
    try { await this.#backend.written?.(pluginId); } catch (err) {
      throw new ContractError("failed", `the synced store couldn't be saved on this environment (${errorCode(err)}); MOSS keeps the change and tries again`);
    }
  }

  /** When this plugin's store was last found damaged here (`SyncedStoreBackend.damagedAt`). */
  damagedAt(pluginId: string): number | undefined { return this.#backend.damagedAt?.(pluginId); }

  get(pluginId: string, key: string): unknown {
    checkKey(key);
    const values = this.#backend.read(pluginId);
    return Object.hasOwn(values, key) ? values[key] : undefined;
  }

  set(pluginId: string, key: string, value: unknown): void {
    checkKey(key);
    const values = this.#backend.read(pluginId);
    values[key] = jsonValue(value);
    const size = new TextEncoder().encode(JSON.stringify(values)).length;
    if (size > SYNCED_STORE_LIMIT_BYTES) throw new ContractError("refused", `the synced store holds up to ${SYNCED_STORE_LIMIT_BYTES} bytes; this would make it ${size}`);
    this.#backend.write(pluginId, values);
    this.#emit(pluginId, key);
  }

  delete(pluginId: string, key: string): void {
    checkKey(key);
    const values = this.#backend.read(pluginId);
    if (!Object.hasOwn(values, key)) return;
    delete values[key];
    this.#backend.write(pluginId, values);
    this.#emit(pluginId, key);
  }

  keys(pluginId: string): string[] {
    return Object.keys(this.#backend.read(pluginId)).filter((k) => STORE_KEY_RE.test(k) && !OBJECT_NAMES.has(k)).sort();
  }

  /** What of a plugin's store syncs between a person's computers (lead L12): every plain key; the `moss.` keys (the add-on
   *  hashes this person OK'd on this computer) stay local. */
  syncedView(pluginId: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(this.#backend.read(pluginId))) {
      if (STORE_KEY_RE.test(k) && !OBJECT_NAMES.has(k)) out[k] = v;
    }
    return out;
  }

  /** Another computer's whole store for this plugin: replaces every plain key, keeps this computer's `moss.` keys, and
   *  tells the listeners of each key that changed. A store with a bad key or value, or over `SYNCED_STORE_LIMIT_BYTES` once
   *  this computer's own keys are counted, is refused and nothing changes. */
  replaceFromSync(pluginId: string, incoming: Record<string, unknown>): string[] {
    const current = this.#backend.read(pluginId);
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(current)) if (!STORE_KEY_RE.test(k) && !OBJECT_NAMES.has(k)) next[k] = v;
    for (const [k, v] of Object.entries(incoming)) next[checkKey(k)] = jsonValue(v);
    const size = new TextEncoder().encode(JSON.stringify(next)).length;
    if (size > SYNCED_STORE_LIMIT_BYTES) throw new ContractError("refused", `the synced store holds up to ${SYNCED_STORE_LIMIT_BYTES} bytes; this would make it ${size}`);
    const keys = new Set([...Object.keys(current), ...Object.keys(next)]);
    const changed = [...keys].filter((k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]));
    if (changed.length === 0) return [];
    this.#backend.write(pluginId, next);
    for (const k of changed) if (STORE_KEY_RE.test(k)) this.#emit(pluginId, k);
    return changed;
  }

  /** Every key change of every plugin, here or from another computer. */
  watchAll(fn: (pluginId: string, key: string) => void): Unsubscribe {
    return this.#all.add((c) => fn(c.pluginId, c.key));
  }

  /** A key changed, here or (once lane H syncs it) from another computer: `changed` tells the listeners. */
  watch(pluginId: string, fn: (key: string) => void): Unsubscribe {
    let l = this.#listeners.get(pluginId);
    if (l === undefined) this.#listeners.set(pluginId, (l = new Listeners<string>()));
    return l.add(fn);
  }

  changed(pluginId: string, key: string): void {
    this.#emit(pluginId, key);
  }
}

export function storageApi(stores: SyncedStores): ApiHandlers {
  const key = (args: readonly unknown[]) => stringArg(args, 0, "a store key");
  return {
    "storage.synced.get": (ctx, args) => stores.get(ctx.pluginId, key(args)),
    "storage.synced.set": (ctx, args) => { stores.set(ctx.pluginId, key(args), args[1]); return stores.written(ctx.pluginId); },
    "storage.synced.delete": (ctx, args) => { stores.delete(ctx.pluginId, key(args)); return stores.written(ctx.pluginId); },
    "storage.synced.keys": (ctx) => stores.keys(ctx.pluginId),
    "storage.synced.watch": (ctx, args) => stores.watch(ctx.pluginId, listenerArg<string>(args, 0)),
  };
}
