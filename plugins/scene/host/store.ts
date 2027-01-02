// Where the scenes are kept. Every scene is a file in the plugin's data folder on this environment, and none is ever deleted: a
// scene is a person's work. The plugin's synced store only carries scenes to the person's other environments. It is 1 MB for all
// of them and syncs as ONE record, so a later store replaces an earlier one whole. Three things follow, all done here:
//
//  * What a file here has newer than a store that arrives is put back into it (another environment's change to another scene
//    must not undo one made here).
//  * Whether a scene is newer is told by who changed it and how often (`vv`, a count for each environment), not by its number of
//    changes alone. Changed on two environments apart from each other, the later one is the scene and the other is kept as a scene
//    of its own (`<key>.k<id>`), which the panel offers.
//  * When the store is full, the scenes changed longest ago leave it, each once its file is written here. Its line in the index
//    (`scene-versions`) stays, so that an environment which never got it says where it is and doesn't show an empty scene.
//
// Writes to one scope run one after another, so a bot's edit and the person's can't overwrite each other.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { emptyDoc, validateDoc, type SceneDoc } from "../shared/doc";
import { STORAGE_PREFIX, sceneKey, UNREADABLE, type Elsewhere, type SceneCopy, type Scope } from "../shared/contract";
import type { SceneApi } from "./types";

/** What the core accepts as a store key (`STORE_KEY_RE` in the core's plugin host). */
const STORE_KEY = /^(?!\.)(?!moss\.)(?!.*\.\.)[A-Za-z0-9._-]{1,128}$/;
/** Where the scenes' versions are, by key. */
export const INDEX_KEY = "scene-versions";
/** Where builds before the index keep when a scene was last changed. */
const TOUCHED_KEY = "scene-touched";
/** The index lists this many scenes; past it, the ones changed longest ago go down to `INDEX_KEEPS`. */
const INDEX_MAX = 1_500, INDEX_KEEPS = 1_000;
/** How many versions it was put over a scene remembers. */
const OVER_MAX = 8;
/** What a change made by a build without the index counts under. */
const UNNAMED = "old";

/** The store key of a scope's scene: the contract's `sceneKey` when the store accepts it, otherwise the same scope in a
 *  form it does (ids may hold `/`, `:` or be long; the key is a plain name of at most 128 characters). */
export function storeKey(scope: Scope): string {
  const wanted = sceneKey(scope);
  if (STORE_KEY.test(wanted)) return wanted;
  const raw = "session" in scope ? scope.session : scope.bot;
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
  return `${STORAGE_PREFIX}${"session" in scope ? "s" : "b"}.${safe}-${createHash("sha1").update(raw).digest("hex").slice(0, 10)}`;
}

/** A kept copy's key: its scene's, and which content it has. */
const COPY = /\.k[0-9a-f]{8}$/;
const copyKey = (key: string, id: string): string => `${key}.k${id.slice(0, 8)}`;
const isSceneKey = (k: string): boolean => k.startsWith(STORAGE_PREFIX);
const isFull = (e: unknown): boolean => e instanceof Error && /holds up to|too (big|large)|full/i.test(e.message);
const says = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
/** The scene a key belongs to: itself, or the one it is a kept copy of. */
export const sceneOf = (key: string): string => key.replace(COPY, "");
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export type Saved = { ok: true } | { ok: false; error: string; /** Another scene arrived since it was read: the change is made again, on that one. */ moved?: true };

/** How often each environment changed a scene, by the environment's id. */
type Counts = Record<string, number>;
/** `at`, `by`: when and on which environment it was last changed. `over`: the versions this one was put over, by their ids. `rev`: in the
 *  index, the document's own count of changes. */
interface Version { vv: Counts; at: number; by: string; id: string; over?: string[]; rev?: number }
/** `seen`: a kept copy the person has been told of here. */
interface Kept extends Version { doc: Record<string, unknown>; seen?: boolean }
interface Index { all: Record<string, Version>; /** Scenes changed before this may have gone from the index. */ cut: number }

/** What a scene holds, whatever the order of its fields and however often it was changed: two with one id are the same scene. */
export function contentId(doc: Record<string, unknown>): string {
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  const { rev: _rev, next: _next, ...content } = doc;
  return createHash("sha1").update(JSON.stringify(sorted(content))).digest("hex").slice(0, 16);
}
const holdsWork = (doc: Record<string, unknown>): boolean => !Array.isArray(doc.nodes) || doc.nodes.length > 0;

function containsWork(next: Kept, old: Kept): boolean {
  if (!Array.isArray(next.doc.nodes) || !Array.isArray(old.doc.nodes)) return false;
  const nodes = new Set(next.doc.nodes.map((n) => JSON.stringify(n)));
  return old.doc.nodes.every((n) => nodes.has(JSON.stringify(n)));
}

const joined = (a: Counts, b: Counts): Counts => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, Math.max(a[k] ?? 0, b[k] ?? 0)]));
const covers = (a: Counts, b: Counts): boolean => Object.entries(b).every(([k, n]) => (a[k] ?? 0) >= n);
/** What `a` is to `b`. */
function compare(a: Version, b: Version): "same" | "newer" | "older" | "apart" {
  if (a.id === b.id) return "same";
  const over = covers(a.vv, b.vv), under = covers(b.vv, a.vv);
  return over === under ? "apart" : over ? "newer" : "older";
}
const later = (a: Version, b: Version): boolean => (a.at !== b.at ? a.at > b.at : a.id > b.id);
const metaOf = ({ vv, at, by, id, over }: Version): Version => ({ vv, at, by, id, ...(over === undefined || over.length === 0 ? {} : { over }) });

/** A version as a file or the index holds it; undefined for anything else. */
function version(v: unknown): Version | undefined {
  if (!isObject(v) || !isObject(v.vv) || typeof v.id !== "string") return undefined;
  const vv = Object.fromEntries(Object.entries(v.vv).filter((e): e is [string, number] => typeof e[1] === "number"));
  return { vv, at: count(v.at), by: typeof v.by === "string" ? v.by : "", id: v.id, ...(typeof v.rev === "number" ? { rev: v.rev } : {}), ...(Array.isArray(v.over) ? { over: v.over.filter((x): x is string => typeof x === "string") } : {}) };
}
/** A scene no build with the index has written: all that is known is how often it was changed. */
const unnamed = (doc: Record<string, unknown>, vv: Counts, at: number): Kept => ({ vv: { ...vv, [UNNAMED]: Math.max(1, count(doc.rev)) }, at, by: "", id: contentId(doc), doc });

export interface StoreOptions {
  now?: () => number;
  /** A scene was taken over from another environment, or two were kept: whoever shows it redraws. */
  taken?: (key: string) => void;
}

export class SceneStore {
  readonly #api: Pick<SceneApi, "storage" | "plugin">;
  readonly #o: StoreOptions;
  readonly #tails = new Map<string, Promise<unknown>>();
  /** What reads and writes files goes one after another: a scene taken over never lands on a newer save. */
  #line: Promise<unknown> = Promise.resolve();
  /** The version each file here holds, as it was last read or written. */
  readonly #held = new Map<string, Version>();
  readonly #arrived = new Set<string>();
  /** What `read` last answered for a scene: a change is saved only over that. */
  readonly #based = new Map<string, string | undefined>();
  #me: string | undefined;
  #off: (() => void) | undefined;

  constructor(api: Pick<SceneApi, "storage" | "plugin">, o: StoreOptions = {}) {
    this.#api = api;
    this.#o = o;
  }

  /** Brings the files here and the synced store together, now and whenever another environment's store arrives. */
  async start(): Promise<void> {
    if (this.#folder === undefined) return;
    this.#off = this.#synced.watch?.((key) => this.#heard(key));
    await this.#inLine(async () => {
      const index = await this.#index(), files = await this.#files(), stored = await this.#synced.keys?.().catch(() => []) ?? [];
      for (const key of new Set([...stored.filter(isSceneKey), ...files])) await this.#settle(key, index).catch(() => undefined);
    });
  }

  stop(): void {
    this.#off?.();
    this.#off = undefined;
  }

  /** Every store that has arrived is taken in. */
  settled(): Promise<void> {
    return this.#inLine(async () => undefined);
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
    let doc: unknown;
    if (this.#folder === undefined) doc = (await this.#synced.get(key)) ?? undefined;
    else {
      const kept = await this.#inLine(async () => (await this.#settle(key).catch(() => undefined)) ?? (await this.#read(key)));
      this.#based.set(key, kept?.id);
      doc = kept?.doc;
    }
    if (doc === undefined) return emptyDoc();
    const valid = validateDoc(doc);
    if ("error" in valid) throw new Error(UNREADABLE);
    return valid.doc;
  }

  /** Where a scene is that shows empty here: changed on another environment, and gone from the full store before it got here. */
  async elsewhere(scope: Scope): Promise<Elsewhere | undefined> {
    if (this.#folder === undefined) return undefined;
    const key = storeKey(scope), index = await this.#index(), v = index.all[key];
    if (v === undefined || (await this.#carried(key, index).catch(() => undefined)) !== undefined) return undefined;
    const mine = await this.#read(key).catch(() => undefined);
    return mine === undefined || compare(v, mine) === "newer" || compare(v, mine) === "apart" ? { by: v.by, at: v.at } : undefined;
  }

  /** One slot can hold successive versions of the same unseen conflict.
   * Address a displayed option by its content, so an old click cannot remove
   * the newer work now in that slot. */
  async #copies(key: string): Promise<Array<{ slot: string; kept: Kept }>> {
    const out: Array<{ slot: string; kept: Kept }> = [];
    for (const slot of await this.#files()) {
      if (!COPY.test(slot) || sceneOf(slot) !== key) continue;
      const kept = await this.#read(slot).catch(() => undefined);
      if (kept && holdsWork(kept.doc)) out.push({ slot, kept });
    }
    return out.sort((a, b) => b.kept.at - a.kept.at || a.slot.localeCompare(b.slot));
  }

  async copies(scope: Scope): Promise<SceneCopy[]> {
    if (this.#folder === undefined) return [];
    const key = storeKey(scope), shown = (await this.#read(key).catch(() => undefined))?.id;
    return (await this.#copies(key)).filter(({ kept }) => kept.id !== shown)
      .map(({ kept: c }) => ({ id: c.id.slice(0, 8), by: c.by, at: c.at, ...(c.seen ? { seen: true } : {}) }));
  }

  /** Clearing a kept version uses the same versioned empty document as Clear.
   * An older store arriving later cannot bring its contents back. */
  async removeCopy(scope: Scope, id: string): Promise<Saved> {
    if (this.#folder === undefined || !/^[0-9a-f]{8}$/.test(id)) return { ok: false, error: "there is no such copy" };
    const key = storeKey(scope);
    return this.#inLine(async () => {
      const match = (await this.#copies(key)).find(({ kept }) => kept.id.startsWith(id));
      if (!match || match.kept.id === (await this.#read(key))?.id) return { ok: false, error: "there is no such copy" };
      const doc = { ...emptyDoc(), rev: count(match.kept.doc.rev) + 1 };
      await this.#change(match.slot, doc as unknown as Record<string, unknown>, match.kept);
      return { ok: true };
    });
  }

  /** Saves a scope's scene: to its file here, then to the synced store for the person's other environments. */
  async save(scope: Scope, doc: SceneDoc): Promise<Saved> {
    const key = storeKey(scope);
    if (this.#folder === undefined) {
      // A MOSS without data folders: the synced store is all there is, and nothing in it makes room for another scene.
      try {
        await this.#synced.set(key, doc);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: isFull(e) ? "the 3D scenes' store is full, so this change was not saved. No scene was removed for it" : says(e) };
      }
    }
    return this.#inLine(async () => {
      try {
        const was = await this.#read(key);
        if (was?.id !== this.#based.get(key)) return { ok: false, error: "the scene was changed meanwhile", moved: true };
        await this.#change(key, doc as unknown as Record<string, unknown>, was);
        this.#based.set(key, contentId(doc as unknown as Record<string, unknown>));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: `the scene could not be saved: ${says(e)}` };
      }
    });
  }

  /** Shows a kept copy as the scope's scene; what was shown is kept as a copy in its place. */
  async swap(scope: Scope, id: string): Promise<Saved> {
    const key = storeKey(scope);
    if (this.#folder === undefined || !/^[0-9a-f]{8}$/.test(id)) return { ok: false, error: "there is no such copy" };
    return this.#inLine(async () => {
      try {
        const found = (await this.#copies(key)).find(({ kept }) => kept.id.startsWith(id));
        if (!found) return { ok: false, error: "there is no such copy" };
        const { slot: from, kept: copy } = found, shown = await this.#read(key);
        if (shown?.id === copy.id) return { ok: false, error: "there is no such copy" };
        if ("error" in validateDoc(copy.doc)) return { ok: false, error: UNREADABLE };
        if (shown !== undefined) await this.#keepCopy(key, shown, true);
        await this.#write(from, { ...copy, seen: true });
        const doc = { ...copy.doc, rev: Math.max(count(shown?.doc.rev), count(copy.doc.rev)) + 1, next: Math.max(count(shown?.doc.next), count(copy.doc.next), 1) };
        await this.#change(key, doc, shown);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: `the copy could not be shown: ${says(e)}` };
      }
    });
  }

  /** The person has been told of the copies kept so far. */
  async seen(scope: Scope, ids?: readonly string[]): Promise<void> {
    if (this.#folder === undefined) return;
    await this.#inLine(async () => {
      for (const { slot, kept } of await this.#copies(storeKey(scope))) {
        if (!kept.seen && (!ids || ids.includes(kept.id.slice(0, 8)))) await this.#write(slot, { ...kept, seen: true });
      }
    });
  }

  get #synced(): SceneApi["storage"]["synced"] {
    return this.#api.storage.synced;
  }
  get #folder(): string | undefined {
    const data = this.#api.storage.dataFolder;
    return data === undefined ? undefined : join(data, "scenes");
  }

  #inLine<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#line.then(job, job);
    this.#line = run.catch(() => undefined);
    return run;
  }

  /** This environment's id among those that change scenes: a folder brought over from another environment gets one of its own. */
  async #self(): Promise<string> {
    if (this.#me !== undefined) return this.#me;
    const { computer = "", device } = this.#api.plugin ?? {}, here = device ?? computer, file = join(this.#folder!, "..", "environment.json");
    const was = await readFile(file, "utf8").then((t) => JSON.parse(t) as { id?: unknown; here?: unknown }, () => undefined);
    if (typeof was?.id === "string" && was.here === here) return (this.#me = was.id);
    const id = randomUUID().slice(0, 8);
    await mkdir(join(this.#folder!, ".."), { recursive: true });
    await writeFile(file, JSON.stringify({ id, here }));
    return (this.#me = id);
  }

  // ---- files -------------------------------------------------------------------------------------------------------

  async #files(): Promise<string[]> {
    const names = await readdir(this.#folder!).catch(() => [] as string[]);
    return names.filter((n) => isSceneKey(n) && n.endsWith(".json")).map((n) => n.slice(0, -5));
  }

  /** A scene's file; undefined where there is none. One that can't be opened, or isn't JSON, is an error, not a missing one. */
  async #read(key: string): Promise<Kept | undefined> {
    let text: string;
    try {
      text = await readFile(join(this.#folder!, `${key}.json`), "utf8");
    } catch (e) {
      if ((e as { code?: unknown }).code === "ENOENT") return undefined;
      throw e;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error(UNREADABLE);
    }
    const v = version(value), doc = isObject(value) ? value.doc : undefined;
    const kept = v !== undefined && isObject(doc) ? { ...v, doc, ...((value as Record<string, unknown>).seen === true ? { seen: true } : {}) } : isObject(value) ? unnamed(value, {}, 0) : undefined;
    if (kept === undefined) throw new Error(UNREADABLE);
    this.#held.set(key, metaOf(kept));
    return kept;
  }

  /** The whole new file or the old one, never half of it. */
  async #write(key: string, kept: Kept): Promise<void> {
    await mkdir(this.#folder!, { recursive: true });
    const to = join(this.#folder!, `${key}.json`), part = `${to}.${randomUUID()}.part`;
    try {
      await writeFile(part, JSON.stringify({ ...metaOf(kept), ...(kept.seen === true ? { seen: true } : {}), doc: kept.doc }));
      await rename(part, to);
    } catch (e) {
      await rm(part, { force: true }).catch(() => undefined);
      throw e;
    }
    this.#held.set(key, metaOf(kept));
  }

  /** A change made here, over `was`. */
  async #change(key: string, doc: Record<string, unknown>, was: Kept | undefined): Promise<void> {
    const me = await this.#self();
    const kept: Kept = { vv: { ...was?.vv, [me]: (was?.vv[me] ?? 0) + 1 }, at: Math.max(this.#o.now?.() ?? Date.now(), (was?.at ?? 0) + 1), by: this.#api.plugin?.computer ?? "", id: contentId(doc), doc, ...(was?.over === undefined ? {} : { over: was.over }) };
    await this.#write(key, kept);
    await this.#carry(key, kept).catch(() => undefined);
  }

  /** Keeps a version as a scene of its own beside `key`'s; an empty one holds no work. */
  async #keepCopy(key: string, v: Kept, seen = false, room = true): Promise<void> {
    if (!holdsWork(v.doc)) return;
    const copies = await this.#copies(key);
    if (copies.some(({ kept }) => kept.id === v.id)) return;
    // The losing environment has continued the same line of work. Only a
    // strict descendant with every old node intact can replace an unseen copy.
    const previous = !seen && v.by !== "" ? copies.find(({ kept }) =>
      !kept.seen && kept.by === v.by && compare(v, kept) === "newer" && containsWork(v, kept)) : undefined;
    let at = previous?.slot ?? copyKey(key, v.id);
    let vv = v.vv;
    if (!previous) {
      const prior = await this.#read(at);
      if (prior && !holdsWork(prior.doc)) {
        if (!seen && covers(prior.vv, v.vv)) return;
        vv = joined(vv, prior.vv);
        const me = await this.#self();
        vv[me] = (vv[me] ?? 0) + 1;
      } else if (prior) {
        // A previous slot may have advanced to another version already.
        do { at = copyKey(key, randomUUID()); } while (await this.#read(at));
      }
    }
    const copy: Kept = { vv, at: v.at, by: v.by, id: v.id, doc: v.doc, ...(seen ? { seen: true } : {}) };
    await this.#write(at, copy);
    if (room) await this.#carry(at, copy).catch(() => undefined);
  }

  /** Another environment may have advanced a slot before learning that its
   * previous contents had already been seen here. Keep those beside the
   * original scene, never under a nested copy key. */
  async #beside(slot: string, value: Kept, room: boolean): Promise<void> {
    if (!holdsWork(value.doc)) return;
    const parent = sceneOf(slot);
    if ((await this.#copies(parent)).some((c) => c.slot !== slot && c.kept.id === value.id)) return;
    let spare = copyKey(parent, value.id);
    if (spare === slot) spare = copyKey(parent, value.id.slice(8));
    while (spare === slot || await this.#read(spare)) spare = copyKey(parent, randomUUID());
    await this.#write(spare, value);
    if (room) await this.#carry(spare, value).catch(() => undefined);
  }

  // ---- the synced store --------------------------------------------------------------------------------------------

  async #index(): Promise<Index> {
    const v = await this.#synced.get(INDEX_KEY).catch(() => undefined);
    const all: Record<string, Version> = {};
    if (isObject(v) && isObject(v.all)) for (const [k, x] of Object.entries(v.all)) { const read = version(x); if (read !== undefined) all[k] = read; }
    return { all, cut: isObject(v) ? count(v.cut) : 0 };
  }

  /** The store's copy of a scene. One whose content isn't what the index says was changed by a build that doesn't know the index. */
  async #carried(key: string, index: Index): Promise<Kept | undefined> {
    const doc = await this.#synced.get(key), known = index.all[key];
    if (!isObject(doc)) return undefined;
    if (known?.id === contentId(doc)) return { ...known, doc };
    // An older copy than the index tells of: what it says isn't in the store.
    if (known?.rev !== undefined && count(doc.rev) <= known.rev) return undefined;
    const touched = await this.#synced.get(TOUCHED_KEY).catch(() => undefined);
    return unnamed(doc, known?.vv ?? {}, isObject(touched) ? count(touched[key]) : 0);
  }

  /** Brings a scene's file and the store's copy together, and answers what the scene is now. With `room` false nothing is put in the store. */
  async #settle(key: string, given?: Index, room = true): Promise<Kept | undefined> {
    const index = given ?? (await this.#index()), theirs = await this.#carried(key, index);
    let mine: Kept | undefined;
    try {
      mine = await this.#read(key);
    } catch (e) {
      // A damaged file stays, under another name; without a copy in the store it is what there is.
      if (theirs === undefined || !(e instanceof Error) || e.message !== UNREADABLE) throw e;
      const file = join(this.#folder!, `${key}.json`);
      await rename(file, `${file}.damaged-${this.#o.now?.() ?? Date.now()}`);
    }
    const put = async (v: Kept): Promise<void> => { if (room) await this.#carry(key, v).catch(() => undefined); };
    if (theirs === undefined) {
      const known = index.all[key];
      // The store never held it, or an older one: it goes there, unless it is so old that the index has let go of it.
      if (mine !== undefined && (known === undefined ? mine.at >= index.cut : compare(mine, known) === "newer" || compare(mine, known) === "apart")) await put(mine);
      return mine;
    }
    if (mine === undefined) {
      await this.#write(key, theirs);
      this.#o.taken?.(key);
      return theirs;
    }
    switch (compare(theirs, mine)) {
      case "same": {
        const vv = joined(mine.vv, theirs.vv), last = later(theirs, mine) ? theirs : mine;
        const now: Kept = { ...metaOf(last), vv, doc: count(theirs.doc.rev) > count(mine.doc.rev) ? theirs.doc : mine.doc, ...(mine.seen === true ? { seen: true } : {}) };
        if (!covers(mine.vv, vv) || now.at !== mine.at) await this.#write(key, now);
        if (index.all[key] === undefined || !covers(theirs.vv, vv)) await put(now);
        return now;
      }
      case "older":
        await put(mine);
        return mine;
      case "newer":
        // It was put over what is here by an environment that saw both: what is here is kept.
        if (COPY.test(key)) {
          // A versioned empty scene is an explicit removal.
          if (mine.seen && holdsWork(theirs.doc)) await this.#beside(key, mine, room);
        } else if (theirs.over?.includes(mine.id) === true) await this.#keepCopy(key, mine, false, room);
        await this.#write(key, theirs);
        this.#o.taken?.(key);
        return theirs;
      case "apart": {
        const [shown, other] = later(theirs, mine) ? [theirs, mine] : [mine, theirs];
        // A concurrent edit of the same copy slot must stay accessible
        // beside the scene, never hidden inside a copy of a copy.
        if (COPY.test(key)) await this.#beside(key, other, room);
        else await this.#keepCopy(key, other, false, room);
        const now: Kept = {
          ...metaOf(shown), vv: joined(mine.vv, theirs.vv), over: [...new Set([other.id, ...(shown.over ?? []), ...(other.over ?? [])])].slice(0, OVER_MAX),
          doc: { ...shown.doc, rev: Math.max(count(mine.doc.rev), count(theirs.doc.rev)) + 1, next: Math.max(count(mine.doc.next), count(theirs.doc.next), 1) },
        };
        await this.#write(key, now);
        await put(now);
        this.#o.taken?.(key);
        return now;
      }
    }
  }

  /** Puts a scene in the store with its line in the index. Where the store is full, scenes changed before it leave, the longest ago first,
   *  each kept in its file here; where that isn't enough, its line alone says where it is. */
  async #carry(key: string, v: Kept): Promise<void> {
    const index = await this.#index();
    index.all[key] = { ...metaOf(v), rev: count(v.doc.rev) };
    const keys = Object.keys(index.all);
    if (keys.length > INDEX_MAX) {
      for (const k of keys.sort((a, b) => index.all[a]!.at - index.all[b]!.at).slice(0, keys.length - INDEX_KEEPS)) {
        index.cut = Math.max(index.cut, index.all[k]!.at + 1);
        delete index.all[k];
      }
    }
    const set = async (): Promise<void> => {
      await this.#synced.set(key, v.doc);
      await this.#synced.set(INDEX_KEY, index);
    };
    try {
      return await set();
    } catch (e) {
      if (!isFull(e)) throw e;
    }
    const when = (k: string): number => index.all[k]?.at ?? 0;
    const others = (await this.#synced.keys?.() ?? []).filter((k) => k !== key && isSceneKey(k) && when(k) < v.at).sort((a, b) => when(a) - when(b) || (a < b ? -1 : 1));
    for (const other of others) {
      try {
        const kept = await this.#settle(other, index, false);
        if (kept !== undefined) index.all[other] = { ...metaOf(kept), rev: count(kept.doc.rev) };
        await this.#synced.delete?.(other);
        return await set();
      } catch {
        continue;
      }
    }
    // An older copy of it must not stand for it.
    await this.#synced.delete?.(key);
    await this.#synced.set(INDEX_KEY, index);
  }

  /** A key of the store changed, here or by another environment's store. */
  #heard(key: string): void {
    if (key !== INDEX_KEY && !isSceneKey(key)) return;
    const first = this.#arrived.size === 0;
    this.#arrived.add(key);
    if (!first) return;
    void this.#inLine(async () => {
      const heard = [...this.#arrived];
      this.#arrived.clear();
      const index = await this.#index(), keys = new Set(heard.filter(isSceneKey));
      // A store that doesn't say of a scene here what is known of it: it was made apart from it.
      if (heard.includes(INDEX_KEY)) for (const [k, v] of this.#held) { const said = index.all[k]; if (said === undefined || said.id !== v.id || !covers(said.vv, v.vv)) keys.add(k); }
      for (const k of keys) await this.#settle(k, index).catch(() => undefined);
    });
  }
}
