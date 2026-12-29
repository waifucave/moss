// The library's kept files over the person's environments: they live on the main one, and any may be asked for by its id.
//
// * One rule moves them: an environment that isn't the main one offers what it holds to the main one, which fetches what it lacks and checks
//   it; only then does the first let go. So a file sent while the main one was off gets there when it is back, and when another environment
//   becomes the main one, everything follows. Two that both take themselves for the main one keep what they have until they agree.
// * A file is looked for here, then on the main environment, then on the others that can be reached. Which one that is, nobody needs to know.
// * A deletion travels the same way and always wins.
// * A file that can't be fetched waits, longer each time, and holds up no other. Where it lies it is looked at then: a content that isn't what
//   its record says is damaged, is said to be, and isn't offered again.
// * An environment whose MOSS doesn't know this is passed over: its files are shown from their path, as before.
import { open, type FileHandle } from "node:fs/promises";
import { z } from "zod";
import { KeptFileId, LIBRARY_LINK, type LibraryLinkCall, type ReplyFile } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { awayError, type OutOf } from "../../links/away";
import { Kept, KeptStore, newKeptId, type NotKept, type Taking } from "./store";

export { KEPT_FILE_MAX } from "@waifucave/moss-protocol";
export { KEPT_LEAVES_FREE, type Kept, type NotKept } from "./store";

const PIECE = 3 * 1024 * 1024;
const AT_ONCE = 200;
const Ids = z.object({ ids: z.array(KeptFileId).max(AT_ONCE) });
const Offer = z.object({ files: z.array(Kept).max(AT_ONCE), /** Damaged where they lie: the main one may have the content, or know they were deleted. */ damaged: z.array(Kept).max(AT_ONCE).default([]), gone: z.array(z.object({ id: KeptFileId, at: z.number() })).max(2_000) });
const Offered = z.object({ main: z.boolean(), kept: z.array(z.string()).default([]), gone: z.array(z.string()).default([]), full: z.array(z.string()).default([]),
  /** Couldn't be fetched the last time, and how long until the first of them is tried again. */ failed: z.array(z.string()).default([]), wait: z.number().nonnegative().optional() });
const Look = z.object({ files: z.array(Kept).max(AT_ONCE), gone: z.array(z.string()).max(AT_ONCE) });
const Read = z.object({ id: KeptFileId, offset: z.number().int().nonnegative(), max: z.number().int().min(1).max(PIECE), session: z.string().max(256).optional() });
const Piece = z.object({ bytes: z.instanceof(Uint8Array) });
const Page = z.object({ after: z.string().max(100).optional() });
const Listed = z.object({ files: z.array(Kept).max(AT_ONCE), more: z.boolean(), bytes: z.number(), count: z.number() });
const Waiting = z.object({ files: z.number().int().nonnegative(), bytes: z.number().nonnegative(), /** The main environment has no room for all of them. */ noRoom: z.literal(true).optional(), damaged: z.number().int().positive().optional() });
/** One that can't be fetched is tried again after `soonMs`, then after four times as long each time, at most this. */
const LONGEST_WAIT_MS = 24 * 60 * 60_000;

/** Where a file is: here; on another environment; deleted by the person; on one that can't be reached; or nowhere that is known. */
export type Where = { here: string; file: Kept } | { on: string; file: Kept } | { gone: true } | { away: string } | { none: true };

export interface KeptFilesDeps {
  home: string;
  self(): string;
  now(): number;
  /** The main environment's name; undefined while none is known. */
  main(): string | undefined;
  /** The person's other environments, and whether one can be reached now. */
  others(): string[];
  up(computer: string): boolean;
  /** Whether it was one of them and isn't any more. */
  out: OutOf | undefined;
  ask(computer: string, call: LibraryLinkCall, params: Record<string, unknown>): Promise<unknown>;
  /** A picture's small preview. */
  preview?(path: string, name: string): Promise<string | undefined>;
  free?(): Promise<number>;
  log?(line: string): void;
  /** Tests shorten the waits. */
  waits?: { soonMs?: number; laterMs?: number; lookMs?: number };
}

const same = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** A successful write can still leave part of the piece unwritten. */
export async function writeFilePiece(file: FileHandle, bytes: Uint8Array, at: number): Promise<void> {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset, at + offset);
    if (bytesWritten === 0) throw new Error("The file couldn't be written.");
    offset += bytesWritten;
  }
}

export class KeptFiles {
  readonly #store: KeptStore;
  readonly #listeners = new Set<() => void>();
  readonly #seen = new Map<string, { on: string; file: Kept; at: number }>();
  /** What is being fetched, by environment: one file at a time from each. */
  readonly #fetching = new Map<string, Map<string, Kept>>();
  /** The contents that couldn't be fetched, by where they lie: how often, and when to try again. */
  readonly #failed = new Map<string, { times: number; until: number; /** The one that has it heard of it: it looks whether its own is whole. */ told?: true }>();
  /** What the main environment had no room for. */
  #full = 0;
  #handing: Promise<void> | undefined;
  #again = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: KeptFilesDeps) {
    this.#store = new KeptStore({ home: o.home, self: o.self, now: o.now, ...(o.free === undefined ? {} : { free: o.free }), ...(o.log === undefined ? {} : { log: o.log }), changed: (more) => { for (const f of this.#listeners) f(); if (more) this.handOn(); } });
    void this.#store.ready.then(() => this.handOn());
  }

  isMain(): boolean { return same(this.o.main(), this.o.self()); }
  /** The environment a file that was found lies on. */
  on(w: Extract<Where, { file: Kept }>): string { return "on" in w ? w.on : this.o.self(); }
  /** The other environment these files are kept on; undefined: this one, or none is known. */
  keeper(): string | undefined { return this.isMain() ? undefined : this.o.main(); }
  watch(fn: () => void): () => void { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; }

  /** Keeps a file as it is now; the message goes out with its id, wherever the main environment is. */
  take(t: Taking, waitMs?: number, id?: string): Promise<{ id: string } | { why: NotKept }> { return this.#store.take(t, waitMs, id); }
  /** The same, where one content is to have one id (`KeptStore.takeOnce`). */
  takeOnce(t: Taking, waitMs?: number): Promise<{ id: string } | { why: NotKept }> { return this.#store.takeOnce(t, waitMs); }
  /** Where the files put in here by a tool lie, until they are sent (`file-by-id.ts`): in memory only, the newest few hundred. */
  readonly originals = new Map<string, { entry: ReplyFile; at: number }>();
  madeFrom(id: string, entry: ReplyFile): void {
    this.originals.delete(id);
    this.originals.set(id, { entry, at: this.o.now() });
    if (this.originals.size > 300) this.originals.delete(this.originals.keys().next().value!);
  }
  /** The same for a file of the person's own message: its id at once, the copy behind. One that can't be taken is opened from its path. */
  takeBehind(t: Taking): string { const id = newKeptId(); void this.#store.take(t, 0, id).catch(() => {}); return id; }

  /** On the main environment: a file that was sent under `id` and that nobody ever kept. False: it is kept, was deleted, or can't be taken. */
  async bring(id: string, t: Taking): Promise<boolean> {
    if (!this.isMain() || (await this.#store.find(id)) !== undefined || this.#store.isGone(id) || this.#store.damaged().some((k) => k.id === id)) return false;
    return "id" in await this.#store.take(t, 60_000, id);
  }

  async where(id: string, source?: string): Promise<Where> {
    const mine = await this.#store.find(id);
    if (mine !== undefined) return { here: this.#store.pathOf(mine), file: mine };
    if (this.#store.isGone(id)) return { gone: true };
    const seen = this.#seen.get(id);
    if (seen !== undefined && this.o.now() - seen.at < 5_000 && this.o.up(seen.on)) return { on: seen.on, file: seen.file };
    const main = this.o.main(), others = this.o.others().filter((c) => !same(c, this.o.self()));
    const first = others.filter((c) => same(c, main)), rest = others.filter((c) => !same(c, main));
    for (const some of [first, rest]) {
      const said = await Promise.all(some.filter((c) => this.o.up(c)).map(async (on) => ({ on, look: await this.#look(on, id) })));
      if (said.some((s) => s.look?.gone.includes(id))) return { gone: true };
      const at = said.find((s) => s.look?.files.some((f) => f.id === id));
      if (at !== undefined) { const file = at.look!.files.find((f) => f.id === id)!; this.#seen.set(id, { on: at.on, file, at: this.o.now() }); return { on: at.on, file }; }
    }
    // The one that has it is one that can't be asked: the main one, else the one it was sent from.
    const away = first.find((c) => !this.o.up(c)) ?? rest.find((c) => same(c, source) && !this.o.up(c)) ?? rest.find((c) => !this.o.up(c));
    return away === undefined ? { none: true } : { away };
  }

  async #look(computer: string, id: string): Promise<z.infer<typeof Look> | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), this.o.waits?.lookMs ?? 8_000); });
    const asked = this.o.ask(computer, "look", { ids: [id] }).then((r) => Look.parse(r)).catch(() => undefined);
    return Promise.race([asked, late]).finally(() => clearTimeout(timer));
  }

  /** A piece of a file that was found. `session`: the one it is fetched for. */
  async piece(w: Extract<Where, { file: Kept }>, offset: number, max: number, session?: string, again = true): Promise<Uint8Array> {
    if ("here" in w && this.#store.get(w.file.id) !== undefined) return this.#store.read(w.file, offset, max);
    if ("here" in w) return this.#moved(w.file, offset, max, session);
    try { return Piece.parse(await this.o.ask(w.on, "read", { id: w.file.id, offset, max: Math.min(max, PIECE), ...(session === undefined ? {} : { session }) })).bytes; }
    catch (err) {
      this.#seen.delete(w.file.id);
      if (again && err instanceof ContractError && err.code === "not_found") return this.#moved(w.file, offset, max, session);
      if (offline(err)) throw awayError(w.on, { out: this.o.out, there: `${w.file.name} is there` });
      throw err;
    }
  }

  /** Whether so much more fits on this environment's disk. */
  room(size: number): Promise<boolean> { return this.#store.room(size); }

  async preview(w: Extract<Where, { file: Kept }>): Promise<string | undefined> {
    if ("here" in w) return this.o.preview?.(w.here, w.file.name);
    return z.object({ preview: z.string().max(400_000).optional() }).parse(await this.o.ask(w.on, "preview", { id: w.file.id })).preview;
  }

  /** It was handed on while it was read: the rest comes from where it is now. */
  async #moved(f: Kept, offset: number, max: number, session?: string): Promise<Uint8Array> {
    const now = await this.where(f.id, f.from);
    if ("file" in now) return this.piece(now, offset, max, session, false);
    if ("away" in now) throw awayError(now.away, { out: this.o.out, there: `${f.name} is there` });
    throw new ContractError("gone" in now ? "not_found" : "computer_offline", "gone" in now ? `${f.name} was deleted from the library.` : `${f.name} can't be reached now. Try again in a moment.`);
  }

  /** The person deletes files. This runs on the main environment (the one door brings the press there), which remembers it: one that still waits
   *  on another is let go when it is offered. While no main one is known it is remembered here, and told with the next offer. */
  async remove(ids: readonly string[]): Promise<void> {
    await this.#store.remove(ids);
    for (const id of ids) this.#seen.delete(id);
    if (this.isMain()) for (const c of this.o.others()) if (this.o.up(c)) void this.o.ask(c, "again", {}).catch(() => {});
  }

  /** What the library holds: the main environment's word, with what still waits here. */
  async list(): Promise<{ files: Kept[]; bytes: number; on: string; away?: true }> {
    await this.#store.ready;
    const mine = [...this.#store.list(), ...this.#store.damaged()], main = this.o.main() ?? this.o.self();
    if (same(main, this.o.self())) return { files: mine, bytes: this.#store.bytes(), on: main };
    const files = new Map(mine.map((f) => [f.id, f]));
    try {
      let after: string | undefined, bytes = 0;
      for (;;) {
        const got = Listed.parse(await this.#ask(main, "list", after === undefined ? {} : { after }));
        for (const f of got.files) files.set(f.id, f);
        bytes = got.bytes;
        after = got.files.at(-1)?.id;
        if (!got.more || after === undefined) return { files: [...files.values()], bytes, on: main };
      }
    } catch { return { files: [...files.values()], bytes: this.#store.bytes(), on: main, away: true }; }
  }

  /** The files that lie only on an environment that isn't the main one, and those damaged on any, by environment: of those that can be asked. */
  async waiting(): Promise<{ computer: string; files: number; bytes: number; noRoom?: true; damaged?: number }[]> {
    const asked = await Promise.all([this.o.self(), ...this.o.others()].map(async (computer) => {
      if (same(computer, this.o.self())) return { computer, ...this.#waitingHere() };
      if (!this.o.up(computer)) return undefined;
      return this.o.ask(computer, "waiting", {}).then((r) => ({ computer, ...Waiting.parse(r) })).catch(() => undefined);
    }));
    return asked.filter((w) => w !== undefined).filter((w) => w.files > 0 || w.damaged !== undefined);
  }
  #waitingHere(): z.infer<typeof Waiting> {
    const damaged = this.#store.damaged().length, d = damaged === 0 ? {} : { damaged };
    return this.isMain() ? { files: 0, bytes: 0, ...d } : { files: this.#store.list().length + this.#store.copying(), bytes: this.#store.bytes(), ...(this.#full === 0 ? {} : { noRoom: true }), ...d };
  }
  /** The main environment has no room for this many of the files that wait here. */
  get noRoom(): number { return this.#full; }

  /** Another of the person's environments asks (`link.library`). */
  async answer(from: string, call: LibraryLinkCall, params: unknown): Promise<unknown> {
    await this.#store.ready;
    switch (call) {
      case "offer": return this.#offered(from, Offer.parse(params));
      case "look": {
        const { ids } = Ids.parse(params), files: Kept[] = [];
        for (const id of ids) { const k = await this.#store.find(id); if (k !== undefined) files.push(k); }
        return { files, gone: ids.filter((id) => this.#store.isGone(id)) } satisfies z.infer<typeof Look>;
      }
      case "read": {
        const q = Read.parse(params), k = this.#store.get(q.id);
        if (k === undefined) throw new ContractError("not_found", "That file isn't kept here.");
        return { bytes: new Uint8Array(await this.#store.read(k, q.offset, q.max)) };
      }
      case "list": {
        const { after } = Page.parse(params), all = this.#store.list(), at = after === undefined ? 0 : all.findIndex((f) => f.id === after) + 1;
        return { files: all.slice(at, at + AT_ONCE), more: all.length > at + AT_ONCE, bytes: this.#store.bytes(), count: all.length } satisfies z.infer<typeof Listed>;
      }
      case "waiting": return this.#waitingHere();
      case "preview": {
        const k = this.#store.get(Read.shape.id.parse((params as { id?: unknown }).id)), preview = k === undefined ? undefined : await this.o.preview?.(this.#store.pathOf(k), k.name);
        return preview === undefined ? {} : { preview };
      }
      case "again": this.handOn(); return { ok: true };
    }
  }

  /** Offers what lies here to the main environment, when this isn't it: now, and again after what comes meanwhile. */
  handOn(): void {
    if (this.#closed) return;
    if (this.#handing !== undefined) { this.#again = true; return; }
    if (this.#timer !== undefined) { clearTimeout(this.#timer); this.#timer = undefined; }
    this.#handing = this.#hand().catch((err: unknown) => { this.o.log?.(`library files: not handed on: ${err instanceof Error ? err.message : String(err)}`); return this.o.waits?.laterMs ?? 60_000; }).then((wait) => {
      this.#handing = undefined;
      if (this.#again) { this.#again = false; this.handOn(); return; }
      if (wait === undefined || this.#closed) return;
      this.#timer = setTimeout(() => { this.#timer = undefined; this.handOn(); }, wait);
      (this.#timer as { unref?(): void }).unref?.();
    });
  }

  /** How long until the next offer; undefined: nothing waits, or whatever it waits for is told (a link, another main environment). */
  async #hand(): Promise<number | undefined> {
    await this.#store.ready;
    const main = this.o.main();
    if (main === undefined || this.isMain() || !this.o.up(main)) return undefined;
    let coming = false, retry: number | undefined;
    this.#full = 0;
    const all = this.#store.list(), gone = this.#store.gone(), spoiled = this.#store.damaged().slice(0, AT_ONCE);
    if (all.length === 0 && gone.length === 0 && spoiled.length === 0) return undefined;
    for (let i = 0; i === 0 || i < all.length; i += AT_ONCE) {
      const files = all.slice(i, i + AT_ONCE), told = i === 0 ? gone.slice(0, 2_000) : [], damaged = i === 0 ? spoiled : [];
      let raw: unknown;
      try { raw = await this.o.ask(main, "offer", { files, damaged, gone: told }); }
      catch (err) { if (older(err)) return undefined; throw err; }
      const r = Offered.parse(raw);
      if (!r.main) return this.o.waits?.laterMs ?? 60_000;
      const has = files.filter((f) => r.kept.includes(f.id)).map((f) => f.id);
      await this.#store.handedOn([...has, ...damaged.filter((f) => r.kept.includes(f.id) || r.gone.includes(f.id)).map((f) => f.id), ...files.filter((f) => r.gone.includes(f.id)).map((f) => f.id)], told.map((g) => g.id));
      this.#full += r.full.length;
      for (const f of files.filter((x) => r.failed.includes(x.id))) if (await this.#store.check(f)) retry = Math.min(retry ?? Infinity, r.wait ?? LONGEST_WAIT_MS);
      if (files.some((f) => ![r.kept, r.gone, r.full, r.failed].some((ids) => ids.includes(f.id)))) coming = true;
    }
    // What the main one fetches now it says (`again`); the time is for a word that got lost.
    const next = [coming ? this.o.waits?.soonMs ?? 30_000 : undefined, this.#full > 0 || gone.length > 2_000 ? this.o.waits?.laterMs ?? 60_000 : undefined, retry].filter((n) => n !== undefined);
    return next.length === 0 ? undefined : Math.min(...next);
  }

  async #offered(from: string, o: z.infer<typeof Offer>): Promise<z.input<typeof Offered>> {
    if (!this.isMain()) return { main: false };
    for (const g of o.gone) await this.#store.remove([g.id], g.at);
    const kept: string[] = [], gone: string[] = [], full: string[] = [], failed: string[] = [];
    let wait: number | undefined;
    for (const f of o.damaged) { if (this.#store.isGone(f.id)) gone.push(f.id); else if (await this.#store.add(f)) kept.push(f.id); }
    for (const f of o.files) {
      if (this.#store.isGone(f.id)) gone.push(f.id);
      else if (await this.#store.add(f)) kept.push(f.id);
      else if (!(await this.#store.room(f.size))) full.push(f.id);
      else {
        // That it didn't come is always said once before it is asked for again, however late this offer is.
        const miss = this.#failed.get(failure(from, f)), left = Math.max(0, (miss?.until ?? 0) - this.o.now());
        if (miss !== undefined && (left > 0 || miss.told !== true)) { miss.told = true; failed.push(f.id); wait = Math.min(wait ?? Infinity, left); } else this.#fetch(from, f);
      }
    }
    return { main: true, kept, gone, full, failed, ...(wait === undefined ? {} : { wait }) };
  }

  #fetch(from: string, f: Kept): void {
    const queue = this.#fetching.get(from);
    if (queue !== undefined) { queue.set(f.id, f); return; }
    const mine = new Map([[f.id, f]]);
    this.#fetching.set(from, mine);
    void (async () => {
      while (mine.size > 0 && !this.#closed && this.o.up(from)) {
        const next = [...mine.values()][0]!, key = failure(from, next);
        try {
          // (Two that were sent with the same content: the second isn't asked for right after the first failed.)
          if (!(await this.#store.add(next)) && (this.#failed.get(key)?.until ?? 0) <= this.o.now()) { await this.#bring(from, next); this.#failed.delete(key); }
        } catch (err) {
          if (this.o.up(from)) {
            const times = (this.#failed.get(key)?.times ?? 0) + 1, wait = Math.min((this.o.waits?.soonMs ?? 30_000) * 4 ** (times - 1), LONGEST_WAIT_MS);
            this.#failed.set(key, { times, until: this.o.now() + wait });
            this.o.log?.(`library files: ${next.id} didn't come from ${from} (${err instanceof Error ? err.message : String(err)}); tried again in ${Math.ceil(wait / 1000)} s`);
          }
        }
        mine.delete(next.id);
      }
      this.#fetching.delete(from);
      if (!this.#closed) await this.o.ask(from, "again", {}).catch(() => {});
    })();
  }

  /** One content from another environment; what came of it before a break isn't asked for twice. */
  async #bring(from: string, f: Kept): Promise<void> {
    const part = await this.#store.part(f.sha);
    let at = part.has > f.size ? 0 : part.has;
    const h = await open(part.path, at === 0 ? "w" : "r+", 0o600);
    try {
      while (at < f.size && !this.#closed) {
        const { bytes } = Piece.parse(await this.o.ask(from, "read", { id: f.id, offset: at, max: PIECE }));
        if (bytes.length === 0) throw new ContractError("failed", "a file ended early");
        await writeFilePiece(h, bytes, at);
        at += bytes.length;
      }
    } finally { await h.close(); }
    if (at >= f.size && !(await this.#store.receive(f, part.path)) && !this.#store.isGone(f.id)) throw new ContractError("failed", "it isn't what was sent, or couldn't be kept here");
  }

  async #ask(computer: string, call: LibraryLinkCall, params: Record<string, unknown>): Promise<unknown> {
    if (!this.o.up(computer)) throw awayError(computer, { out: this.o.out, there: "the library is there" });
    try { return await this.o.ask(computer, call, params); }
    catch (err) {
      if (offline(err)) throw awayError(computer, { out: this.o.out, there: "the library is there" });
      if (older(err)) throw new ContractError("refused", `${computer}'s MOSS is older and keeps no files yet. Update MOSS there.`);
      throw err;
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    await this.#handing?.catch(() => {});
    await this.#store.close();
  }
}

const failure = (from: string, f: Kept): string => `${from.toLowerCase()} ${f.sha}`;
const offline = (err: unknown): boolean => err instanceof ContractError && ["offline", "timeout", "closed", "computer_offline"].includes(err.code);
/** A MOSS that doesn't know the library's files. */
const older = (err: unknown): boolean => err instanceof ContractError && err.code === "not_found" && err.message.includes(`serves no \`${LIBRARY_LINK}\``);
