// The library: every file of the person's, over all their bots, sessions, agents, projects and environments (`library.*`).
//
// * Two things count: a file in a session's outputs folder, and one shown in its conversation (`send_file`, a reply's pictures).
//   A file that is both is listed once. A bot's conversation and its routines' runs count as a coding session, a chat, a nested session and an agent do.
// * A question is answered from memory. What is behind it is brought up to date beside it, and only where something changed: the new
//   end of a session's record file, an outputs folder that was written to, and the environments that keep sessions of ours. The
//   list is kept on the disk between starts (`<home>/library.json`); without the file it is made again.
// * Names, sizes and times only: no file is copied to make the list, and one on an environment that is off stays listed.
// * What was sent is kept on the main environment (`kept-files/`): such a file opens wherever it came from, and stays listed when its
//   conversation is deleted, until the person deletes it here.
import type { TellsMissing } from "../missing";
import { open, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { KeptFileId, ReplyFile, SessionId, type LibraryBy, type LibraryItem, type LibraryKind, type SessionView } from "@waifucave/moss-protocol";
import { plainWords, searchWords } from "@waifucave/moss-plugin-sdk/plain";
import { sessionLogPath } from "../ids";
import type { Kept } from "../kept-files";
import { KEPT, OWN, placesOf, type Moved, type Named } from "../named-files";
import { outdirPath } from "../outdir";
import { libraryKind } from "./kinds";
import { ownFiles } from "./own";

/** A file shown in the conversation, by its place there; `path` as it is written, `on` the computer a tree path names. */
const Shown = z.looseObject({ seq: z.number().int().nonnegative(), n: z.number().int().positive(), name: z.string().min(1).max(255), at: z.number().finite(), size: z.number().int().nonnegative().optional(), path: z.string().max(4_096), /** The library keeps it under this id. */ file: KeptFileId.optional(), on: z.string().max(200).optional() });
type Shown = z.infer<typeof Shown>;
const Made = z.looseObject({ name: z.string().min(1).max(255), at: z.number().finite(), size: z.number().int().nonnegative() });
export type Made = z.infer<typeof Made>;
const Known = z.looseObject({
  /** How far its record file was read, and the bytes before that place: a file written anew is read from its start. */
  read: z.looseObject({ to: z.number().int().nonnegative(), mark: z.string().max(128) }),
  shown: z.array(Shown), outputs: z.array(Made).optional(),
});
type Known = z.infer<typeof Known>;
const Saved = z.looseObject({ v: z.literal(1), sessions: z.record(z.string(), z.unknown()), own: z.record(z.string(), z.unknown()).optional() });

/** What a computer answers another about the outputs of sessions it keeps (the link's `session.made`). */
export const MadeAsk = z.object({ sessions: z.array(SessionId).max(200), /** And the person's own files there. */ own: z.literal(true).optional() });
export const MadeAnswer = z.object({ made: z.record(z.string(), z.array(Made).max(1_000)), own: z.array(Made).max(1_000).optional() });
const OUTPUTS_MAX = 1_000;
const ASK_AT_ONCE = 200;
const CHUNK = 256 * 1024;

export interface LibraryDeps {
  home: string;
  self(): string;
  host: { list(): SessionView[]; movedOf(id: string): readonly Moved[] | undefined; runsElsewhere(id: string): boolean } & TellsMissing;
  /** The folder of the person's own files here, and a file's tree path. */
  own?: { dir: string; said: string; pathOf(name: string): string | undefined };
  /** The files the library keeps. */
  kept?: { list(): Promise<{ files: Kept[]; on: string; away?: true }> };
  /** A bot's name. */
  botName?(id: string): string | undefined;
  /** The person's other environments. */
  others?(): string[];
  /** Whether an environment can be reached now. */
  up(computer: string): boolean;
  /** Asks `computer` for its outputs of these sessions (`MadeAsk`). */
  ask(computer: string, q: z.infer<typeof MadeAsk>): Promise<unknown>;
  now?(): number;
  log?(line: string): void;
  /** Tests shorten the waits. */
  waits?: { againMs?: number; askMs?: number; saveMs?: number; answerMs?: number };
}

interface Row { id: string; /** Absent: the person's own, on this environment. */ session?: string; on?: string; name: string; low: string; /** The name as a search compares it, once it was asked for. */ plain?: string; kind: LibraryKind; at: number; size?: number; shown?: Shown; kept?: { ids: string[]; attached: boolean }; /** The bot it is of, by its id and its name now. */ bot?: { id: string; name: string } }
type Sort = "newest" | "oldest" | "name";
export interface ListAsk { query?: string; kinds?: LibraryKind[]; from?: "sessions" | "own"; by?: LibraryBy; bot?: string; sort?: Sort; session?: string; project?: string; computer?: string; limit?: number; cursor?: string }

/** A session with a page of its own that a file leads to; the others are a bot's: its conversation, and its routines' runs. */
const hasPage = (v: SessionView): boolean => v.kind === "coding" || v.kind === "agent";
const whose = (r: Row, v: SessionView | undefined): LibraryBy => (r.kept?.attached === true || (r.session === undefined && r.kept === undefined) ? "person" : v !== undefined ? hasPage(v) ? "sessions" : "bots" : r.bot === undefined ? "sessions" : "bots");

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The outputs folder's own plain files, newest first. */
export async function outputsHere(home: string, id: string): Promise<Made[]> {
  let dir: string, names: string[];
  try { dir = outdirPath(home, id); names = await readdir(dir); } catch { return []; }
  const out: Made[] = [];
  for (let i = 0; i < names.length; i += 16) {
    await Promise.all(names.slice(i, i + 16).map(async name => {
      if (name.startsWith(".") || name.length > 255) return;
      const st = await stat(join(dir, name)).catch(() => undefined);
      if (st?.isFile()) out.push({ name, at: st.mtimeMs, size: st.size });
    }));
  }
  return out.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)).slice(0, OUTPUTS_MAX);
}

/** The keeper's side of `session.made`: only of the sessions it keeps. */
export async function answerMade(o: { home: string; own?: string; keeps(id: string): boolean }, raw: unknown): Promise<z.infer<typeof MadeAnswer>> {
  const made: Record<string, Made[]> = {}, q = MadeAsk.parse(raw);
  for (const id of q.sessions) if (o.keeps(id)) made[id] = await outputsHere(o.home, id);
  return { made, ...(q.own === true && o.own !== undefined ? { own: await ownFiles(o.own) } : {}) };
}

export const ownId = (computer: string, name: string): string => `p.${computer}/${name}`;
export const outputId = (session: string, name: string): string => `o.${session}.${name}`;
/** A listed file's session and its name there, from its id; undefined for no such id. */
export function namedBy(id: string): { session: string; name: Named } | undefined {
  const shown = /^s\.([A-Za-z0-9_-]+)\.(\d{1,15})\.(\d{1,2})$/.exec(id);
  if (shown !== null) return { session: shown[1]!, name: { seq: Number(shown[2]), n: Number(shown[3]) } };
  const own = /^p\.([^/\\]{1,200})\/([^/\\]+)$/s.exec(id);
  if (own !== null) return { session: OWN, name: { own: own[2]!, on: own[1]! } };
  if (/^k\.file_[0-9a-f]{32}$/.test(id)) return { session: KEPT, name: { kept: id.slice(2) } };
  const made = /^o\.([A-Za-z0-9_-]+)\.([^/\\]+)$/s.exec(id);
  return made === null ? undefined : { session: made[1]!, name: { output: made[2]! } };
}

export class Library {
  #extra: Record<string, unknown> = {};
  readonly #apart = new Map<string, unknown>();
  readonly #otherOwn = new Map<string, unknown>();
  #newer = false;
  readonly #known = new Map<string, Known>();
  readonly #loaded: Promise<void>;
  /** The outputs that lie here of a session another environment keeps: from before it moved. */
  readonly #stayed = new Map<string, Made[]>();
  /** Each session's own outputs folder, as it was when it was last read. */
  readonly #folders = new Map<string, string>();
  readonly #asked = new Map<string, number>();
  /** The routine runs that were read, and when each last changed. */
  readonly #over = new Map<string, number>();
  /** The person's own files, by environment. */
  readonly #own = new Map<string, Made[]>();
  /** What the library keeps, and the environment it lies on. */
  #kept: { files: Kept[]; on: string; away?: true } | undefined;
  #keptAt = -Infinity;
  /** The names answers ended with: such a file may be gone when the next page is asked for. */
  readonly #ends = new Map<string, string>();
  #rows: Row[] | undefined;
  #busy: Promise<void> | undefined;
  #at = -Infinity;
  #saving: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: LibraryDeps) { this.#loaded = this.#load(); }

  async list(q: ListAsk = {}): Promise<{ items: LibraryItem[]; more: boolean; cursor?: string; asking: boolean }> {
    await this.#loaded;
    void this.refresh();
    const views = new Map(this.o.host.list().map((v) => [v.id, v]));
    const words = searchWords(q.query ?? ""), fits = (r: Row): boolean => {
      if (words.length === 0) return true;
      const name = r.plain ??= plainWords(r.name), bot = r.bot === undefined ? "" : plainWords(r.bot.name);
      return words.every((w) => name.includes(w) || bot.includes(w));
    };
    const kinds = q.kinds === undefined || q.kinds.length === 0 ? undefined : new Set(q.kinds);
    const after = q.cursor === undefined ? undefined : /^(-?[\d.e+]+) (.+)$/s.exec(q.cursor);
    const by = ORDERS[q.sort ?? "newest"], rows = q.sort === undefined || q.sort === "newest" ? this.#sorted(views) : [...this.#sorted(views)].sort(by);
    // Where the last answer ended; by name, that file's name as it is listed now, or as it was when it is listed no more.
    const from = after == null ? undefined : { at: Number(after[1]), id: after[2]!, low: q.sort === "name" ? rows.find((r) => r.id === after[2])?.low ?? this.#ends.get(after[2]!) ?? "" : "" };
    const limit = q.limit ?? 60, items: LibraryItem[] = [];
    let more = false, last: Row | undefined;
    for (const r of rows) {
      const v = r.session === undefined ? undefined : views.get(r.session);
      // (Of one session: what it made, not what the person sent it.)
      if (r.kept?.attached === true && q.session !== undefined) continue;
      if (r.session === undefined ? q.session !== undefined || q.project !== undefined : v === undefined) continue;
      if (q.from !== undefined && (q.from === "own") !== (r.session === undefined && r.kept === undefined)) continue;
      if ((kinds !== undefined && !kinds.has(r.kind)) || (q.session !== undefined && r.session !== q.session) || (q.project !== undefined && v?.project?.id !== q.project)) continue;
      if (!fits(r) || (from !== undefined && by(r, from) <= 0)) continue;
      if ((q.by !== undefined && whose(r, v) !== q.by) || (q.bot !== undefined && r.bot?.id !== q.bot)) continue;
      const places = [...(r.kept === undefined || this.#kept === undefined ? [] : [this.#kept.on]), ...(v === undefined ? (r.on === undefined ? [] : [r.on]) : r.kept?.attached === true ? [] : this.#places(v, r))];
      const reached = places.find((c) => same(c, this.o.self()) || this.o.up(c)), computer = reached ?? places[0]!;
      if (q.computer !== undefined && !same(q.computer, computer)) continue;
      if (items.length === limit) { more = true; break; }
      const off = reached === undefined;
      last = r;
      items.push({
        id: r.id, name: r.name, kind: r.kind, at: Math.max(0, Math.round(r.at)), ...(r.size === undefined ? {} : { size: r.size }), computer, ...(v === undefined || !hasPage(v) ? {} : { session: v.id }), ...(r.bot === undefined ? {} : { bot: r.bot }), ...this.#ownOf(r),
        ...(r.kept === undefined ? {} : { kept: { files: r.kept.ids, ...(r.kept.attached ? { attached: true as const } : {}), ...(r.bot === undefined || (v !== undefined && hasPage(v)) ? {} : { bot: r.bot.name }) } }),
        ...(v !== undefined && !hasPage(v) ? (r.bot === undefined ? {} : { title: r.bot.name }) : v?.title?.trim() ? { title: v.title.trim().slice(0, 400) } : {}), ...(v?.chat === undefined ? {} : { chat: true as const }), ...(v?.project === undefined ? {} : { project: { id: v.project.id, name: v.project.name } }), ...(off ? { off: true as const } : {}),
      });
    }
    if (more && last !== undefined) {
      this.#ends.delete(last.id);
      this.#ends.set(last.id, last.low);
      if (this.#ends.size > 200) this.#ends.delete(this.#ends.keys().next().value!);
    }
    return { items, more, ...(more && last !== undefined ? { cursor: `${last.at} ${last.id}` } : {}), asking: this.#busy !== undefined };
  }

  #ownOf(r: Row): Pick<LibraryItem, "own"> {
    const { own } = this.o;
    if (r.on === undefined || r.kept !== undefined || own === undefined) return {};
    const path = same(r.on, this.o.self()) ? own.pathOf(r.name) : undefined;
    return { own: { folder: own.said, ...(path === undefined ? {} : { path }) } };
  }

  /** One session's outputs as they are now: here, or on the environment that keeps it; `away` when that one can't be reached. */
  async outputsOf(v: SessionView): Promise<{ made: Made[]; away?: string }> {
    await this.#loaded;
    if (!this.o.host.runsElsewhere(v.id)) return { made: await outputsHere(this.o.home, v.id) };
    if (this.o.up(v.computer)) try {
      // A slow answer isn't waited for: the column that shows this shows more than this.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("late")), this.o.waits?.answerMs ?? 4_000); });
      const asked = this.#askFor(v.computer, [v.id]);
      asked.catch(() => {});
      await Promise.race([asked, late]).finally(() => clearTimeout(timer));
      return { made: this.#known.get(v.id)?.outputs ?? [] };
    } catch { /* as last known */ }
    return { made: this.#known.get(v.id)?.outputs ?? await outputsHere(this.o.home, v.id), away: v.computer };
  }

  /** A listed file's name, from its id. */
  nameOf(id: string): string | undefined { return this.#sorted().find((r) => r.id === id)?.name; }

  /** What the library keeps changed here: read again with the next look. */
  keptChanged(): void { this.#keptAt = -Infinity; this.#at = -Infinity; }

  /** The person deleted a session: of it stays only what the library keeps. */
  forget(id: string): void { if (this.#known.delete(id)) this.#changed(); }

  /** Brings the list up to date; two asks at a time are one. */
  refresh(): Promise<void> {
    if (this.#busy !== undefined) return this.#busy;
    if (this.#closed || this.#now() - this.#at < (this.o.waits?.againMs ?? 2_000)) return Promise.resolve();
    return this.#busy = this.#refresh().catch((err: unknown) => { this.o.log?.(`library: the list wasn't brought up to date: ${err instanceof Error ? err.message : String(err)}`); })
      .finally(() => { this.#at = this.#now(); this.#busy = undefined; });
  }

  close(): void { this.#closed = true; if (this.#saving !== undefined) { clearTimeout(this.#saving); this.#saving = undefined; } }

  #now(): number { return (this.o.now ?? Date.now)(); }

  async #refresh(): Promise<void> {
    await this.#loaded;
    const views = this.o.host.list();
    const there = new Set(views.map((v) => v.id));
    for (const id of [...this.#known.keys()]) if (!there.has(id) && this.o.host.unsure?.(id) !== true) this.forget(id);
    // The main environment may be away. Publish the local folders as they arrive,
    // and keep asking true until every source has had its say.
    const reads = await Promise.allSettled([this.#sessionFiles(views), this.#keptFiles(),
      this.o.own === undefined ? undefined : ownFiles(this.o.own.dir).then(files => this.#ownAt(this.o.self(), files))]);
    for (const result of reads) if (result.status === "rejected") throw result.reason;
  }

  async #keptFiles(): Promise<void> {
    if (this.o.kept !== undefined && this.#now() - this.#keptAt >= (this.o.waits?.askMs ?? 30_000)) {
      this.#keptAt = this.#now();
      const got = await this.o.kept.list();
      // While the main environment is off, what it last said stands.
      this.#kept = got.away === true && this.#kept !== undefined ? { ...this.#kept, files: [...new Map([...this.#kept.files, ...got.files].map((f) => [f.id, f])).values()] } : got;
      this.#rows = undefined;
    }
  }

  async #sessionFiles(views: SessionView[]): Promise<void> {
    const away = new Map<string, string[]>();
    const others = this.o.others?.() ?? [];
    // An environment that isn't the person's any more.
    for (const c of [...this.#own.keys()]) if (!same(c, this.o.self()) && !others.some((x) => same(x, c))) { this.#own.delete(c); this.#changed(); }
    for (const c of others) away.set(c, []);
    // Let other sessions' files appear even while a long transcript is being read.
    // Keep at most four log readers and a bounded number of file stats in flight.
    const recent = [...views].sort((a, b) => b.updatedAt - a.updatedAt);
    let next = 0;
    const scan = async () => {
      while (next < recent.length) {
        if (this.#closed) return;
        const v = recent[next++]!;
        // A finished routine read since it ended has no new files.
        if (v.kind === "side-thread" && (v.status === "idle" || v.status === "stopped" || v.status === "failed") && this.#over.get(v.id) === v.updatedAt) continue;
        const grew = await this.#record(v);
        if (v.kind === "side-thread") this.#over.set(v.id, v.updatedAt);
        if (!hasPage(v)) continue;
        if (this.o.host.runsElsewhere(v.id)) {
          if (grew) this.#asked.delete(v.id);
          await this.#leftHere(v.id);
          away.set(v.computer, [...(away.get(v.computer) ?? []), v.id]);
        } else await this.#folder(v.id, grew);
      }
    };
    const scans = await Promise.allSettled(Array.from({ length: Math.min(4, recent.length) }, scan));
    for (const result of scans) if (result.status === "rejected") throw result.reason;
    await Promise.all([...away].map(async ([computer, ids]) => {
      const isDue = (id: string) => this.#now() - (this.#asked.get(id) ?? -Infinity) >= (this.o.waits?.askMs ?? 60_000);
      const due = ids.filter(isDue), own = this.o.own !== undefined && others.includes(computer) && isDue(ownId(computer, ""));
      if (!this.o.up(computer)) return;
      try { if (own) await this.#askFor(computer, due.splice(0, ASK_AT_ONCE), true); for (let i = 0; i < due.length && !this.#closed; i += ASK_AT_ONCE) await this.#askFor(computer, due.slice(i, i + ASK_AT_ONCE)); }
      catch (err) { this.o.log?.(`library: ${computer} wasn't asked: ${err instanceof Error ? err.message : String(err)}`); }
    }));
  }

  async #askFor(computer: string, sessions: string[], own = false): Promise<void> {
    if (own) this.#asked.set(ownId(computer, ""), this.#now());
    const { made, own: files } = MadeAnswer.parse(await this.o.ask(computer, { sessions, ...(own ? { own: true as const } : {}) }));
    if (files !== undefined) this.#ownAt(computer, files);
    for (const id of sessions) {
      this.#asked.set(id, this.#now());
      if (made[id] !== undefined) this.#outputs(id, made[id]);
    }
  }

  #ownAt(computer: string, files: Made[]): void {
    if (JSON.stringify(this.#own.get(computer) ?? []) === JSON.stringify(files)) return;
    this.#own.set(computer, files);
    this.#changed();
  }

  #outputs(id: string, made: Made[]): void {
    const k = this.#of(id);
    if (JSON.stringify(k.outputs ?? []) === JSON.stringify(made)) { k.outputs = made; return; }
    k.outputs = made;
    this.#changed();
  }

  /** The outputs folder of a session kept here, when it was written to or its session went on. */
  async #folder(id: string, grew: boolean): Promise<void> {
    let at = "none";
    try { at = String((await stat(outdirPath(this.o.home, id))).mtimeMs); } catch { /* it delivered nothing */ }
    if (!grew && this.#folders.get(id) === at) return;
    this.#outputs(id, at === "none" ? [] : await outputsHere(this.o.home, id));
    this.#folders.set(id, at);
  }

  /** What an outputs folder here still holds of a session that moved away. */
  async #leftHere(id: string): Promise<void> {
    let at = "none";
    try { at = String((await stat(outdirPath(this.o.home, id))).mtimeMs); } catch { /* none */ }
    if (this.#folders.get(id) === at) return;
    this.#folders.set(id, at);
    if (at === "none") this.#stayed.delete(id); else this.#stayed.set(id, await outputsHere(this.o.home, id));
    this.#rows = undefined;
  }

  #of(id: string): Known {
    let k = this.#known.get(id);
    if (k === undefined) this.#known.set(id, (k = { read: { to: 0, mark: "" }, shown: [] }));
    return k;
  }

  /** What its record file has new; true when there was something. */
  async #record(v: SessionView): Promise<boolean> {
    const path = sessionLogPath(this.o.home, v.bot, v.id);
    const size = (await stat(path).catch(() => undefined))?.size;
    if (size === undefined) return false;
    let k = this.#of(v.id);
    if (size === k.read.to) return false;
    const h = await open(path, "r").catch(() => undefined);
    if (h === undefined) return false;
    try {
      const mark = Buffer.alloc(Math.min(32, k.read.to));
      if (size < k.read.to || (mark.length > 0 && ((await h.read(mark, 0, mark.length, k.read.to - mark.length)).bytesRead < mark.length || mark.toString("hex") !== k.read.mark))) {
        this.#known.set(v.id, (k = { ...k, read: { ...k.read, to: 0, mark: "" }, shown: [] }));
        this.#changed();
      }
      let at = k.read.to, rest: Buffer[] = [], found = false;
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - at));
      while (at < size && !this.#closed) {
        const { bytesRead } = await h.read(buf, 0, Math.min(CHUNK, size - at), at);
        if (bytesRead === 0) break;
        const part = buf.subarray(0, bytesRead);
        let from = 0;
        for (let nl = part.indexOf(10); nl >= 0; nl = part.indexOf(10, from)) {
          const line = rest.length === 0 ? part.subarray(from, nl) : Buffer.concat([...rest, part.subarray(from, nl)]);
          rest = [];
          if (line.includes('"files":[') && this.#shownIn(k, line)) found = true;
          from = nl + 1;
          k.read.to = at + from;
          k.read.mark = "";
        }
        // (A record whose end isn't here yet is read again from its start.)
        if (from < bytesRead) rest.push(Buffer.from(part.subarray(from)));
        at += bytesRead;
      }
      const tail = Buffer.alloc(Math.min(32, k.read.to));
      if (tail.length > 0) await h.read(tail, 0, tail.length, k.read.to - tail.length);
      k.read.mark = tail.toString("hex");
      if (found) this.#changed(); else this.#save();
      return true;
    } finally { await h.close(); }
  }

  #shownIn(k: Known, line: Buffer): boolean {
    let r: { seq?: unknown; ts?: unknown; type?: unknown; event?: { type?: unknown; files?: unknown } };
    try { r = JSON.parse(line.toString("utf8")) as typeof r; } catch { return false; }
    if (r.type !== "driver" || (r.event?.type !== "reply_files" && r.event?.type !== "assistant_message") || !Array.isArray(r.event.files)) return false;
    let any = false;
    for (const raw of r.event.files) {
      const f = ReplyFile.safeParse(raw);
      const path = f.data?.written ?? f.data?.treePath;
      if (!f.success || path === undefined || f.data.state === "missing" || f.data.state === "refused") continue;
      const on = f.data.treePath === undefined ? undefined : /^(?:home|disk)\/([^/]+)/.exec(f.data.treePath)?.[1];
      const s = Shown.safeParse({ seq: r.seq, n: f.data.n, name: f.data.name, at: r.ts, path, ...(f.data.size === undefined ? {} : { size: f.data.size }), ...(f.data.file === undefined ? {} : { file: f.data.file }), ...(on === undefined ? {} : { on }) });
      if (!s.success) continue;
      // Shown again: the last time counts.
      const was = k.shown.findIndex((x) => x.path === s.data.path);
      if (was >= 0) k.shown.splice(was, 1);
      k.shown.push(s.data);
      any = true;
    }
    return any;
  }

  /** The environments it may lie on, the likeliest first. */
  #places(v: SessionView, r: Row): string[] {
    const moved = this.o.host.movedOf(v.id);
    const s = { computer: v.computer, ...(moved === undefined ? {} : { moved }) };
    if (r.shown === undefined) return [v.computer, ...(this.#stayed.get(v.id)?.some((m) => m.name === r.name) === true && !same(v.computer, this.o.self()) ? [this.o.self()] : [])];
    return placesOf(s, r.shown.seq, r.shown.path, r.shown.on).map((p) => p.computer);
  }

  #sorted(snapshot?: ReadonlyMap<string, SessionView>): Row[] {
    if (this.#rows !== undefined) return this.#rows;
    const rows: Row[] = [];
    const views = snapshot ?? new Map(this.o.host.list().map((v) => [v.id, v]));
    const row = (id: string, session: string, f: { name: string; at: number; size?: number }, shown?: Shown): void => {
      const bot = this.#bot(views.get(session)?.bot);
      rows.push({ id, session, ...(bot === undefined ? {} : { bot }), name: f.name, low: f.name.toLowerCase(), kind: libraryKind(f.name), at: f.at, ...(f.size === undefined ? {} : { size: f.size }), ...(shown === undefined ? {} : { shown }) });
    };
    // What a chat's other version shares with the one it was made from is that one's (`SessionView.chat.version`).
    for (const [id, k] of this.#known) {
      const v = views.get(id), from = v?.chat?.version?.at ?? 0;
      const outputs = k.outputs ?? this.#stayed.get(id) ?? [], made = new Set(outputs.map((m) => `/outputs/${id}/${m.name}`));
      for (const m of outputs) row(outputId(id, m.name), id, m);
      // (What a bot sent since the library keeps files is there as the kept one: deleted, it is gone.)
      const bots = v !== undefined && !hasPage(v);
      for (const s of k.shown) if ((!bots || s.file === undefined) && s.seq >= from && !made.has(s.path.replace(/\\/g, "/").split("/").slice(-3).map((p) => `/${p}`).join(""))) row(`s.${id}.${s.seq}.${s.n}`, id, s, s);
    }
    this.#withKept(rows, views);
    for (const [on, files] of this.#own) for (const f of files) rows.push({ id: ownId(on, f.name), on, name: f.name, low: f.name.toLowerCase(), kind: libraryKind(f.name), at: f.at, size: f.size });
    return this.#rows = rows.sort(order);
  }

  /** What the library keeps: with the row it is shown as, or a row of its own (a bot's, the person's, one whose conversation is gone). */
  #withKept(rows: Row[], views: ReadonlyMap<string, SessionView>): void {
    if (this.#kept === undefined) return;
    const shown = new Map(rows.flatMap((r) => (r.shown?.file === undefined ? [] : [[r.shown.file, r] as const])));
    const groups = new Map<string, Row>();
    for (const k of [...this.#kept.files].sort((a, b) => b.at - a.at)) {
      // Earlier senders used "agent". Only an explicit "person" marks a personal attachment.
      const key = `${k.session ?? ""} ${k.sha} ${k.by} ${k.name}`, one = groups.get(key);
      if (one !== undefined) { if (one.kept!.ids.length < 200) one.kept!.ids.push(k.id); continue; }
      const bot = this.#bot(k.bot), kept = { ids: [k.id], attached: k.by === "person" };
      let r = shown.get(k.id);
      if (r !== undefined) { r.kept = kept; if (bot !== undefined) r.bot = bot; }
      else rows.push(r = { id: `k.${k.id}`, on: this.#kept.on, ...(k.session !== undefined && views.has(k.session) ? { session: k.session } : {}), ...(bot === undefined ? {} : { bot }), name: k.name, low: k.name.toLowerCase(), kind: libraryKind(k.name), at: k.at, size: k.size, kept });
      groups.set(key, r);
    }
  }

  #bot(id: string | undefined): Row["bot"] { const name = id === undefined ? undefined : this.o.botName?.(id); return name === undefined ? undefined : { id: id!, name: name.slice(0, 200) }; }

  #changed(): void { this.#rows = undefined; this.#save(); }

  #save(): void {
    if (this.#closed || this.#saving !== undefined || this.#newer) return;
    this.#saving = setTimeout(() => {
      this.#saving = undefined;
      const sessions = Object.fromEntries([...this.#known, ...this.#apart]);
      const own = Object.fromEntries([...this.#own, ...this.#otherOwn]);
      const text = JSON.stringify({ ...this.#extra, v: 1, sessions, ...(Object.keys(own).length === 0 ? {} : { own }) });
      const path = join(this.o.home, "library.json");
      void writeFile(`${path}.new`, text, { mode: 0o600 }).then(() => rename(`${path}.new`, path)).catch((err: unknown) => { this.o.log?.(`library: the list wasn't kept: ${err instanceof Error ? err.message : String(err)}`); });
    }, this.o.waits?.saveMs ?? 5_000);
    (this.#saving as { unref?(): void }).unref?.();
  }

  async #load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(join(this.o.home, "library.json"), "utf8"));
      if (raw?.v > 1) { this.#newer = true; return; }
      const { v, sessions, own, ...extra } = Saved.parse(raw);
      this.#extra = extra;
      for (const [id, k] of Object.entries(sessions)) {
        const known = Known.safeParse(k);
        if (known.success) this.#known.set(id, known.data);
        else this.#apart.set(id, k);
      }
      for (const [c, files] of Object.entries(own ?? {})) {
        const made = z.array(Made).safeParse(files);
        if (made.success) this.#own.set(c, made.data);
        else this.#otherOwn.set(c, files);
      }
    } catch { /* none, or not one of ours: made again */ }
  }
}

const order = (a: { at: number; id: string }, b: { at: number; id: string }): number => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
type Placed = { at: number; id: string; low: string };
const ORDERS: Record<Sort, (a: Placed, b: Placed) => number> = {
  newest: order,
  oldest: (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  name: (a, b) => (a.low < b.low ? -1 : a.low > b.low ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
};
