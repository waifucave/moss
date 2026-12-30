// THE MODEL'S FILES, one copy in the home for both apps (the owner, 2026-12-24: "Download it at first start"). The installers carry the engine that runs
// the model; its 1.2 GB come here, once, some minutes after the engine's first start:
//
//   <home>/run/local-model/<which>/<file>        the files, each checked against its SHA-256 as a whole before it has its name
//   <home>/run/local-model/<which>/<file>.part   one on its way; a try that broke off goes on where it ended, a restart included
//   <home>/run/local-model/<which>/model.json    written last: these are whole, and what they are. A folder without it is never run
//
//   * The run folder is fenced for every runner, so nothing a bot runs changes them. An update of the apps leaves them alone.
//   * A model that replaces another has a folder of its own: the older one answers until the new one is whole, then goes.
//   * "Download again" fetches beside the copy that is here, which answers until the new one is whole and checked: <which>.again takes its place then.
//   * A copy an app here still carries (every release up to 1094 did) is taken over instead of downloaded, and checked as a download is.
//   * Quiet: never on a connection the person pays for by the amount, on a battery that is low, or beside a turn; each of these waits and goes on by
//     itself. What the person starts in Settings begins at once. Nothing is asked of the network while the files are here, paused or removed.
import { createHash, type Hash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bytesText } from "../computers/copy-room";
import { pinnedFetch, type PlatformFetch } from "../plugin-host/pinned-fetch";
import { fetchFrom, WrongFile, type FetchFrom } from "./fetch";
import type { ModelFilesChoice } from "./files-choice";
import { proxyOf } from "./link";
import { MOSS_LOCAL_MODEL, type LocalModelFacts } from "./model";
import { modelFilesOf, modelFolder, modelsRoot } from "./where";

export type ModelFilesState =
  /** `tight`: the disk has no room for a second copy beside it. */
  | { at: "here"; total: number; tight?: true }
  /** They come by themselves, later; `why`: what they wait for. `beside` (in each of these): the copy that is here stays until the new one is whole. */
  | { at: "waiting"; bytes: number; total: number; why?: string; beside?: true }
  | { at: "coming"; bytes: number; total: number; beside?: true }
  | { at: "paused"; bytes: number; total: number; beside?: true }
  | { at: "removed"; total: number }
  /** They can't be fetched as things are. */
  | { at: "stopped"; bytes: number; total: number; why: string; beside?: true };

/** A model that is whole on this disk. */
export interface WholeModel { dir: string; model: LocalModelFacts; weights: string; vision?: string }

/** The room that has to be free, before the first byte. */
export const ROOM_BYTES = 3 * 1024 ** 3;
export const noRoomText = (free: number): string => `It needs 3 GB of free space, and there is ${bytesText(free)}.`;
export const WRONG_FILE_TEXT = "What arrived isn't the right file, so it was thrown away.";
export const UNREACHABLE_TEXT = "GitHub can't be reached now. MOSS tries again by itself.";
/** Where a proxy is named and there is no way out beside it: a fetch of MOSS's own never goes through one (`pinned-fetch.ts`). */
export const NOT_BY_PROXY_TEXT = "MOSS's downloads don't go through your proxy, and GitHub can't be reached without it.";
export const NO_ROOM_FOR_BOTH_TEXT = "There is no room for a second copy. Open Settings on that environment to remove the current model first.";
/** What the disk itself refuses: the person can put that right, and GitHub has no part in it. (Of a very long path its end: the line is one of the settings
 *  list's, 200 characters at most.) */
export const cantSaveText = (dir: string): string => `It can't be saved in ${dir.length <= 110 ? dir : dir.slice(-110).replace(/^[^/\\\\]*/, "").toWellFormed()}. See whether that disk works and MOSS may write there.`;

const FIRST_MS = 3 * 60_000;
const AGAIN_MS = 5 * 60_000;
const ROOM_AGAIN_MS = 60 * 60_000;
/** After a try that broke off: soon, then less often. */
const BROKE_MS = [30_000, 60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
const LOOK_MS = 2_000;
const STAMP = "model.json";

export interface ModelFilesOptions {
  home: string;
  model?: LocalModelFacts;
  /** On, and this computer can run it. */
  wanted(): boolean;
  choice(): ModelFilesChoice | undefined;
  /** The `local-model` folders of the apps here, which may hold the model itself. */
  others(): string[];
  /** Something the person waits for is running. */
  busy(): boolean;
  /** Why it isn't a good moment to fetch a gigabyte, or undefined. */
  conditions(): Promise<string | undefined>;
  /** The state moved (`percent` alone, or more), or the files are whole. */
  changed(): void;
  log?(line: string): void;
  /** Test seams. */
  fetch?: PlatformFetch;
  free?(dir: string): Promise<number | undefined>;
  env?: Record<string, string | undefined>;
  waits?: { firstMs?: number; againMs?: number; brokeMs?: number; lookMs?: number };
  limits?: FetchFrom["limits"];
}

/** The disk is full, or as good as. */
class NoRoom extends Error { constructor(readonly text: string) { super(text); } }
/** Not now: the person's own doing goes first, or the moment turned bad. */
class NotNow extends Error { constructor(readonly text?: string) { super(text ?? "beside a turn"); } }

/** The disk refused: `code` is the system's own word. */
class OnDisk extends Error { readonly code: unknown; constructor(err: unknown) { super(err instanceof Error ? err.message : String(err)); this.code = (err as { code?: unknown } | null)?.code; } }
const onDisk = async <T>(work: Promise<T>): Promise<T> => { try { return await work; } catch (err) { throw new OnDisk(err); } };

const sizeOf = (path: string): Promise<number | undefined> => stat(path).then((s) => (s.isFile() ? s.size : undefined), () => undefined);
const json = async (path: string): Promise<{ format?: unknown; model?: LocalModelFacts; at?: Record<string, number> } | undefined> => { try { return JSON.parse(await readFile(path, "utf8")); } catch { return undefined; } };
async function hashed(path: string): Promise<Hash> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) h.update(chunk as Buffer);
  return h;
}
const freeOn = async (dir: string): Promise<number | undefined> => { try { const s = await statfs(dir); return s.bavail * s.bsize; } catch { return undefined; } };

/** The model in a folder of ours, when it is whole: every file of its size and of the time it had when it was checked. One whose time moved is
 *  checked again, and one that isn't what it was goes. */
async function wholeIn(dir: string): Promise<WholeModel | undefined> {
  const stamp = await json(join(dir, STAMP));
  if (stamp?.format !== 1 || stamp.model === undefined) return undefined;
  let moved = false;
  const at: Record<string, number> = {};
  for (const f of modelFilesOf(stamp.model)) {
    const path = join(dir, f.name);
    const s = await stat(path).catch(() => undefined);
    if (s === undefined || !s.isFile() || s.size !== f.bytes) return undefined;
    at[f.name] = Math.floor(s.mtimeMs);
    if (stamp.at?.[f.name] === at[f.name]) continue;
    moved = true;
    if ((await hashed(path)).digest("hex") !== f.sha256) { await rm(join(dir, STAMP), { force: true }); await rm(path, { force: true }); return undefined; }
  }
  if (moved) await writeStamp(dir, stamp.model, at);
  return named(dir, stamp.model);
}

function named(dir: string, model: LocalModelFacts): WholeModel {
  return { dir, model, weights: join(dir, model.weights.name), ...(model.vision === undefined ? {} : { vision: join(dir, model.vision.name) }) };
}

async function writeStamp(dir: string, model: LocalModelFacts, at: Record<string, number>): Promise<void> {
  await writeFile(join(dir, `${STAMP}.new`), `${JSON.stringify({ format: 1, model, at }, null, 2)}\n`, { mode: 0o600 });
  await rename(join(dir, `${STAMP}.new`), join(dir, STAMP));
}

/** The same model inside an app of this computer, or undefined. */
async function inside(folder: string, model: LocalModelFacts): Promise<WholeModel | undefined> {
  const m = (await json(join(folder, "local-model.json")))?.model;
  if (m === undefined || modelFilesOf(m).map((f) => f.sha256).join() !== modelFilesOf(model).map((f) => f.sha256).join()) return undefined;
  const dir = join(folder, "model");
  for (const f of modelFilesOf(model)) if ((await sizeOf(join(dir, f.name))) !== f.bytes) return undefined;
  return named(dir, model);
}

export class ModelFiles {
  readonly #o: ModelFilesOptions;
  readonly #model: LocalModelFacts;
  readonly #dir: string;
  /** Where a new copy comes to be beside the one that is here. */
  readonly #second: string;
  readonly #total: number;
  #here = false;
  /** The person asked for them again: the new copy is on its way in `#second`. */
  #anew = false;
  /** The new copy is whole, and takes the other's place as soon as nothing reads that. */
  #fresh = false;
  #tight = false;
  /** Checked, or on the way, of the model this build names. */
  #bytes = 0;
  #why: { at: "waiting" | "stopped"; text?: string } | undefined;
  #coming = false;
  /** Held for a turn: it goes on in a moment, so nothing is said of it. */
  #beside = false;
  #run: { stop: AbortController; done: Promise<void> } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The person started it: neither the moment nor a delay counts. */
  #asked = false;
  #broke = 0;
  #begun = false;
  #closed = false;
  #said = "";

  constructor(o: ModelFilesOptions) {
    this.#o = o;
    this.#model = o.model ?? MOSS_LOCAL_MODEL;
    this.#dir = modelFolder(o.home, this.#model);
    this.#second = `${this.#dir}.again`;
    this.#total = modelFilesOf(this.#model).reduce((n, f) => n + f.bytes, 0);
  }

  get #to(): string { return this.#anew ? this.#second : this.#dir; }

  /** A second copy that is whole takes the place of the first. One an earlier start left half fetched goes on. */
  async #take(): Promise<void> {
    if (this.#run !== undefined || !(await stat(this.#second).then((s) => s.isDirectory(), () => false))) return;
    if ((await wholeIn(this.#second)) === undefined && (await wholeIn(this.#dir)) !== undefined) { this.#anew = true; return; }
    await rm(this.#dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rename(this.#second, this.#dir);
    this.#anew = this.#fresh = false;
  }

  /** The model to run now: this build's, else the one before it while the new one isn't whole, else one an app here still carries. */
  async whole(): Promise<WholeModel | undefined> {
    await this.#take().catch((err: unknown) => this.#o.log?.(`the model's new copy waits: ${err instanceof Error ? err.message : String(err)}`));
    const own = await wholeIn(this.#dir);
    this.#here = own !== undefined;
    if (own !== undefined) {
      if (!this.#anew) { this.#bytes = this.#total; await this.#roomForBoth(); }
      else if (!this.#coming) this.#bytes = await this.#sofar();
      return own;
    }
    if (!this.#coming) this.#bytes = await this.#sofar();
    if (this.#o.choice() === "removed") return undefined;
    for (const folder of this.#o.others()) { const m = await inside(folder, this.#model); if (m !== undefined) return m; }
    for (const name of await readdir(modelsRoot(this.#o.home)).catch(() => [])) { const m = await wholeIn(join(modelsRoot(this.#o.home), name)); if (m !== undefined) return m; }
    return undefined;
  }

  state(): ModelFilesState {
    const total = this.#total, bytes = Math.min(this.#bytes, total);
    if (this.#here && !this.#anew) return { at: "here", total, ...(this.#tight ? { tight: true as const } : {}) };
    const choice = this.#o.choice(), beside = this.#anew ? { beside: true as const } : {};
    if (choice === "removed") return { at: "removed", total };
    if (choice === "paused") return { at: "paused", bytes, total, ...beside };
    if (this.#why?.at === "stopped") return { at: "stopped", bytes, total, why: this.#why.text!, ...beside };
    if (this.#coming || this.#beside) return { at: "coming", bytes, total, ...beside };
    return { at: "waiting", bytes, total, ...beside, ...(this.#why?.text === undefined ? {} : { why: this.#why.text }) };
  }

  /** Follows the switch and the person's choice: begins, goes on or stops. `asked`: the person wants it now. */
  follow(asked = false): void {
    if (this.#closed) return;
    if ((this.#here && !this.#anew) || !this.#o.wanted() || this.#o.choice() !== undefined) {
      this.#asked = false;
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#why = undefined;
      this.#beside = false;
      this.#run?.stop.abort(new NotNow());
      return;
    }
    if (asked) { this.#asked = true; this.#broke = 0; this.#why = undefined; }
    if (this.#run !== undefined && !this.#run.stop.signal.aborted) return;
    if (asked) this.#next(0);
    // What was fetched whole and is another file is another one the next time too: only the person, or the engine's next start, asks again.
    else if (this.#why?.at === "stopped") return;
    else if (this.#timer === undefined) this.#next(this.#begun ? 0 : this.#o.waits?.firstMs ?? FIRST_MS);
  }

  /** The person wants them anew while they are here: beside them, where the disk has the room. Else `first` (his yes to that) lets the old ones go before;
   *  a sentence says why not. */
  async again(first: boolean): Promise<"beside" | "first" | { why: string }> {
    if (this.#anew) return "beside";
    const free = await this.#roomForBoth();
    if (this.#tight) return free! + this.#total < ROOM_BYTES ? { why: noRoomText(free!) } : first ? "first" : { why: NO_ROOM_FOR_BOTH_TEXT };
    this.#anew = true;
    this.#bytes = 0;
    return "beside";
  }

  /** The copy that is here is good enough after all: the new one goes. */
  async keep(): Promise<void> {
    if (!this.#anew) return;
    await this.#stopped();
    await rm(this.#second, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    this.#anew = false;
    this.#why = undefined;
    this.#coming = this.#beside = false;
    this.#bytes = this.#total;
    this.#said = "";
  }

  async #roomForBoth(): Promise<number | undefined> {
    const free = await (this.#o.free ?? freeOn)(modelsRoot(this.#o.home));
    this.#tight = free !== undefined && free < ROOM_BYTES;
    return free;
  }

  /** The files go, all of them, once nothing reads them. */
  async remove(): Promise<void> {
    await this.#stopped();
    this.#anew = this.#fresh = this.#tight = false;
    await rm(modelsRoot(this.#o.home), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    this.#here = false;
    this.#bytes = 0;
    this.#said = "";
  }

  /** Whether what runs is what is here. */
  runs(m: WholeModel): boolean { return m.dir === this.#dir && !this.#fresh; }

  /** The new model is the one that runs: the ones before it go. */
  async clearOlder(): Promise<void> {
    if (!this.#here) return;
    const root = modelsRoot(this.#o.home);
    for (const name of await readdir(root).catch(() => [])) if (join(root, name) !== this.#dir && !(this.#anew && join(root, name) === this.#second)) await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined);
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#stopped();
  }

  async #stopped(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#run?.stop.abort(new NotNow());
    await this.#run?.done;
  }

  async #sofar(): Promise<number> {
    let n = 0;
    for (const f of modelFilesOf(this.#model)) n += (await sizeOf(join(this.#to, f.name))) ?? (await sizeOf(join(this.#to, `${f.name}.part`))) ?? 0;
    return n;
  }

  #next(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#closed || (this.#here && !this.#anew) || !this.#o.wanted() || this.#o.choice() !== undefined) return;
      if (this.#run !== undefined) { this.#next(this.#o.waits?.lookMs ?? LOOK_MS); return; }
      // Asked before anything is read: what came so far may be a gigabyte, and a turn may take an hour.
      if (this.#o.busy()) { this.#beside = this.#why === undefined; this.#next(this.#o.waits?.lookMs ?? LOOK_MS); this.#say(); return; }
      const stop = new AbortController();
      this.#begun = true;
      this.#run = { stop, done: this.#fetch(stop).catch((err: unknown) => this.#o.log?.(`the model's download: ${err instanceof Error ? err.message : String(err)}`)).finally(() => { this.#run = undefined; this.#coming = false; this.#say(); }) };
    }, ms);
    this.#timer.unref?.();
  }

  /** Tells of a change a person can see: what it waits for, a step of five hundredths, the end. */
  #say(): void {
    const s = this.state();
    const now = JSON.stringify("bytes" in s ? { ...s, bytes: Math.floor((s.bytes / s.total) * 20) } : s);
    if (now === this.#said) return;
    this.#said = now;
    this.#o.changed();
  }

  /** One go at it: until the files are here, or something is in the way. */
  async #fetch(stop: AbortController): Promise<void> {
    const w = this.#o.waits, dir = this.#to;
    const from = await this.#sofar();
    this.#coming = this.#beside;
    this.#beside = false;
    try {
      await onDisk(mkdir(dir, { recursive: true, mode: 0o700 }));
      this.#bytes = from;
      await this.#room();
      const at: Record<string, number> = {};
      for (const f of modelFilesOf(this.#model)) {
        const path = join(dir, f.name);
        if ((await sizeOf(path)) !== f.bytes) await this.#one(f, path, stop);
        at[f.name] = Math.floor((await onDisk(stat(path))).mtimeMs);
      }
      await onDisk(writeStamp(dir, this.#model, at));
      this.#here = true;
      this.#fresh = this.#anew;
      this.#anew = false;
      this.#why = undefined;
      this.#broke = 0;
      this.#asked = false;
      this.#o.log?.(`${this.#model.displayName} is here and checked`);
    } catch (err) {
      if (this.#closed || !this.#o.wanted() || this.#o.choice() !== undefined) return;
      this.#bytes = await this.#sofar();
      const full = err instanceof NoRoom ? err.text : (err as { code?: unknown }).code === "ENOSPC" ? noRoomText((await (this.#o.free ?? freeOn)(dir)) ?? 0) : undefined;
      if (full !== undefined) { this.#why = { at: "stopped", text: full }; this.#next(w?.againMs ?? ROOM_AGAIN_MS); }
      else if (err instanceof WrongFile) { this.#why = { at: "stopped", text: WRONG_FILE_TEXT }; this.#asked = false; }
      else if (err instanceof NotNow && err.text === undefined) { this.#beside = true; this.#next(w?.lookMs ?? LOOK_MS); return; }
      else if (err instanceof NotNow) { this.#why = { at: "waiting", text: err.text! }; this.#next(w?.againMs ?? AGAIN_MS); }
      else {
        if (this.#bytes > from) this.#broke = 0;
        this.#why = err instanceof OnDisk ? { at: "stopped", text: cantSaveText(dir) } : { at: "waiting", text: proxyOf(this.#o.env ?? process.env) !== undefined ? NOT_BY_PROXY_TEXT : UNREACHABLE_TEXT };
        this.#next(w?.brokeMs ?? BROKE_MS[Math.min(this.#broke++, BROKE_MS.length - 1)]!);
      }
      this.#o.log?.(`the model's download waits at ${bytesText(this.#bytes)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async #room(): Promise<void> {
    const free = await (this.#o.free ?? freeOn)(this.#to);
    if (free !== undefined && free + this.#bytes < ROOM_BYTES) throw new NoRoom(noRoomText(free));
  }

  /** One file: a copy an app here carries, else the network, from where the last try ended; checked, and only then named. */
  async #one(f: LocalModelFacts["weights"], path: string, stop: AbortController): Promise<void> {
    const part = `${path}.part`, before = this.#bytes - ((await sizeOf(part)) ?? 0);
    if (((await sizeOf(part)) ?? 0) < f.bytes) {
      for (const folder of this.#o.others()) {
        const m = await inside(folder, this.#model);
        if (m === undefined) continue;
        // A copy the disk shares with the app's where it can (macOS): no room, no time.
        try {
          await copyFile(join(m.dir, f.name), part, constants.COPYFILE_FICLONE);
        } catch (err) {
          if ((err as { code?: unknown }).code === "ENOSPC") throw new OnDisk(err);
          // It can't be read there: it is fetched like any other.
          this.#o.log?.(`${f.name} can't be taken over from an app of this environment: ${err instanceof Error ? err.message : String(err)}`);
          break;
        }
        this.#o.log?.(`${f.name} is taken over from an app of this environment`);
        break;
      }
    }
    // What an earlier try left may be what is wrong: then it is fetched once more, whole.
    for (let old = ((await sizeOf(part)) ?? 0) > 0; ; old = false) {
      try {
        await this.#whole(f, part, before, stop);
        break;
      } catch (err) {
        if (!(err instanceof WrongFile)) throw err;
        await rm(part, { force: true });
        this.#bytes = before;
        this.#o.log?.(`${f.name}: ${err.message}`);
        if (!old) throw err;
      }
    }
    await onDisk(rename(part, path));
    this.#bytes = before + f.bytes;
  }

  async #whole(f: LocalModelFacts["weights"], part: string, before: number, stop: AbortController): Promise<void> {
    let have = (await sizeOf(part)) ?? 0;
    if (have > f.bytes) throw new WrongFile(`${have} bytes are here, more than the file has`);
    if (have < f.bytes) await this.#goodMoment();
    let hash = have > 0 ? await onDisk(hashed(part)) : createHash("sha256");
    if (have < f.bytes) {
      this.#coming = true;
      this.#why = undefined;
      const file = await onDisk(open(part, have > 0 ? "r+" : "w", 0o600));
      let looked = Date.now(), asked = Date.now(), asking = false;
      const lookMs = this.#o.waits?.lookMs ?? LOOK_MS;
      try {
        this.#say();
        await fetchFrom({
          url: f.url, bytes: f.bytes, from: have, platform: this.#o.fetch ?? pinnedFetch(), signal: stop.signal, ...(this.#o.limits === undefined ? {} : { limits: this.#o.limits }),
          anew: async () => { await onDisk(file.truncate(0)); have = 0; hash = createHash("sha256"); },
          take: async (chunk) => {
            for (let off = 0; off < chunk.byteLength;) {
              const { bytesWritten } = await onDisk(file.write(chunk, off, chunk.byteLength - off, have + off));
              if (bytesWritten === 0) throw new OnDisk("nothing more was written");
              off += bytesWritten;
            }
            hash.update(chunk);
            have += chunk.byteLength;
            this.#bytes = before + have;
            this.#say();
            const now = Date.now();
            if (now - looked < lookMs) return;
            looked = now;
            if (this.#o.busy()) throw new NotNow();
            if (this.#asked || asking || now - asked < (this.#o.waits?.againMs ?? AGAIN_MS)) return;
            asked = now;
            asking = true;
            void this.#o.conditions().then((why) => { asking = false; if (why !== undefined && !this.#asked) stop.abort(new NotNow(why)); }, () => { asking = false; });
          },
        });
        await onDisk(file.sync());
      } finally {
        await file.close();
      }
    }
    if (hash.digest("hex") !== f.sha256) throw new WrongFile("its SHA-256 is another one");
  }

  async #goodMoment(): Promise<void> {
    if (this.#o.busy()) throw new NotNow();
    if (this.#asked) return;
    const why = await this.#o.conditions();
    if (why !== undefined) throw new NotNow(why);
  }
}
