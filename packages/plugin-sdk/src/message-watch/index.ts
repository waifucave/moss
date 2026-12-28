// The watch behind a trigger that waits for new messages in a service its plugin reaches (`@waifucave/moss-plugin-sdk/message-watch`): when to look, what was
// seen, one run for all that came together, and what is said, once, while it can't look. What is one service's alone (its fields, its tools, how its answers
// read) is a `MessageSource`.
//
// * **It looks without a model,** with the sign-in the person gave the plugin's own server (`tools.read`), one watch after another, never two at once, and with the
//   pause between two looks that the service's own limits ask for (`betweenMs`).
// * **Nothing old starts a run:** the first look only notes where the service is now.
// * **A message counts as seen once the engine took it for a run,** so one it refused is there again at the next look. (A run it took and that then can't happen, all
//   bots paused or the plan used up, is one of those the bot is told of; the messages aren't told a second time.)
// * **On disk stand times, ids and the names of a place, never what a message says.**
// It reads files with `node:fs`: host halves only.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OwnToolAnswer, TriggerCame } from "../api/plugin-api";

/** Why a look brought nothing. `now`: only the person can help, so it is said at once. `rate`: the service asks for rest. `connection`: it wasn't reached. */
export interface LookFailure { why: string; now?: true; rate?: true; /** With `rate`: how long it said it wants to be left alone. */ restMs?: number; connection?: true }
/** What a look found: the mark to go on from, and each new message in words. `more`: there were more than one look takes. */
export interface LookFound<M> { mark: M; messages: string[]; more?: true; /** More is known to be there: it looks again at once. */ again?: true; /** What the place is called, for the lists. */ label?: string }

/** Calls one of the plugin's own reading tools. */
export type ReadTool = (tool: string, input: Record<string, unknown>) => Promise<OwnToolAnswer>;

export interface MessageSource<F, M> {
  /** The trigger's type, and the service's name in sentences. */
  type: string;
  service: string;
  /** The fields as a routine's file has them; throws with what is wrong. */
  fields(raw: Record<string, unknown>): F;
  /** While a routine is made or changed: the fields with an id where a name was written (`names`: what each id is called); throws with why none is meant. */
  resolve?(raw: Record<string, unknown>, read: ReadTool): Promise<Record<string, unknown>>;
  /** What the ids in the fields are called, once a look said more. */
  named?(f: F, label: string | undefined): Record<string, string>;
  /** What makes two sets of fields the same watch: another one starts anew. */
  key(f: F): string;
  everyMs(f: F, watches: number): number;
  /** The pause between two looks, whichever watches they are for. */
  betweenMs: number;
  /** How long the service is left alone the first time it asks for rest; `REST_MS` where left out. */
  restMs?: number;
  summary(f: F, label: string | undefined, everyMs: number): string;
  /** One look. Without a mark it is the first: it answers none of the messages that are there. `making`: the person or their bot makes or changes a routine
   *  right now; false in every look a waiting one takes by itself. */
  look(f: F, mark: M | undefined, read: ReadTool, now: number, making: boolean): Promise<LookFound<M> | LookFailure>;
  /** What the bot should know when it makes one: what is watched, and what isn't seen. */
  says(f: F, label: string | undefined, everyMs: number): string;
}

/** The most routines that wait for one service's messages on one environment. */
export const WATCHES_MAX = 20;
/** From when on the bot hears that a service can't be read, and, where it is the connection, later. */
export const UNREAD_MS = 6 * 3_600_000;
export const UNREACHED_MS = 24 * 3_600_000;
/** How long a service that asks for rest is left alone: twice as long each time in a row. */
export const REST_MS = 15 * 60_000;
export const REST_MOST_MS = 4 * 3_600_000;
/** What a routine watched is kept so long after it stopped (paused, or its file moved for a moment). */
const KEPT_MS = 30 * 86_400_000;
/** What one run is told at most, of one message and in all, in characters. */
export const MESSAGE_CHARS = 4_000;
export const RUN_CHARS = 56_000;
/** What is kept of a watch, over restarts. */
export interface KeptWatch<M> {
  key: string;
  at: number;
  mark?: M;
  label?: string;
  failing?: { since: number; told?: "now" | "later" };
  rests?: number;
  restUntil?: number;
  gone?: number;
}
export interface KeptWatches<M> { read(): Record<string, KeptWatch<M>>; write(all: Record<string, KeptWatch<M>>): void }

export interface MessageWatchOptions<F, M> {
  source: MessageSource<F, M>;
  read: ReadTool;
  now(): number;
  /** Calls `fn` after so long; the answer takes it back. */
  after(ms: number, fn: () => void): () => void;
  wait?(ms: number): Promise<void>;
  fire(routine: string, text: string, came?: TriggerCame): Promise<void>;
  kept: KeptWatches<M>;
  log?(line: string): void;
}

/** One file in the plugin's own folder, only the person's to read. */
export function keptInFile<M>(folder: string | undefined, name: string): KeptWatches<M> {
  if (folder === undefined) return { read: () => ({}), write: () => {} };
  const file = join(folder, name);
  return {
    read() { try { const v = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; watches?: Record<string, KeptWatch<M>> }; return v.v === 1 && v.watches !== null && typeof v.watches === "object" ? v.watches : {}; } catch { return {}; } },
    write(watches) { mkdirSync(folder, { recursive: true }); writeFileSync(`${file}.new`, JSON.stringify({ v: 1, watches }), { mode: 0o600 }); renameSync(`${file}.new`, file); },
  };
}

interface Watch<F> { fields: F; key: string; timer?: () => void; /** The service said that something is new for it (`soon`). */ soon?: true }
/** What the service says comes together is told together: so long is waited for more. */
export const GATHER_MS = 2_000;
/** The fields as a routine's file has them, with what their ids are called. */
const named = ({ names: _had, ...raw }: Record<string, unknown>, names: Record<string, string>): Record<string, unknown> => ({ ...raw, ...(Object.keys(names).length === 0 ? {} : { names }) });
const failed = (l: LookFound<unknown> | LookFailure): l is LookFailure => "why" in l;

export class MessageWatch<F, M> {
  readonly #o: MessageWatchOptions<F, M>;
  readonly #watches = new Map<string, Watch<F>>();
  readonly #kept: Record<string, KeptWatch<M>>;
  /** What a place was called when a routine for it was checked, for the arm that follows. */
  readonly #labels = new Map<string, string>();
  #turn: Promise<unknown> = Promise.resolve();
  /** The service asked for rest: no watch looks before. (They all look with the same sign-in.) */
  #rest = 0;
  /** The look that is going asked the service: only then a breath follows it. */
  #asked = false;
  readonly #read: ReadTool = (tool, input) => { this.#asked = true; return this.#o.read(tool, input); };
  #closed = false;

  constructor(o: MessageWatchOptions<F, M>) {
    this.#o = o;
    this.#kept = o.kept.read();
    for (const [id, k] of Object.entries(this.#kept)) if (k.gone !== undefined && o.now() - k.gone > KEPT_MS) delete this.#kept[id];
  }

  /** Whether it can be watched, asked while a routine is made; throws with why not. */
  async check(typed: Record<string, unknown>): Promise<{ summary: string; says: string; fields?: Record<string, unknown> }> {
    const { source } = this.#o;
    this.#room();
    const raw = await source.resolve?.(typed, this.#o.read) ?? typed, f = source.fields(raw);
    // (Somebody waits for it: it doesn't stand in the line of the looks.)
    const look = await source.look(f, undefined, this.#o.read, this.#o.now(), true);
    if (failed(look)) throw new Error(`${source.service} can't be watched: ${look.why}.`);
    if (look.label !== undefined) this.#labels.set(source.key(f), look.label);
    const every = source.everyMs(f, this.#watches.size + 1);
    return { summary: source.summary(f, look.label, every), says: source.says(f, look.label, every), ...(source.resolve === undefined ? {} : { fields: named(raw, source.named?.(f, look.label) ?? {}) }) };
  }

  arm(routine: string, raw: Record<string, unknown>): { summary: string } {
    const { source } = this.#o, f = source.fields(raw), key = source.key(f);
    this.#watches.get(routine)?.timer?.();
    this.#watches.delete(routine);
    this.#room();
    const had = this.#kept[routine];
    if (had !== undefined && had.key !== key) delete this.#kept[routine];
    else if (had?.gone !== undefined) { delete had.gone; this.#save(); }
    const w: Watch<F> = { fields: f, key };
    this.#watches.set(routine, w);
    this.#next(routine, w);
    return { summary: source.summary(f, this.#kept[routine]?.label ?? this.#labels.get(key), source.everyMs(f, this.#watches.size)) };
  }

  /** (Where it stood stays for a while: a paused one that goes on tells what came meanwhile.) */
  disarm(routine: string): void {
    this.#watches.get(routine)?.timer?.();
    this.#watches.delete(routine);
    const k = this.#kept[routine];
    if (k !== undefined) { k.gone = this.#o.now(); this.#save(); }
  }

  /** How many routines wait here. */
  get size(): number { return this.#watches.size; }

  /** The service itself said that something is new: those it is for look at once, and not only when their time comes. */
  soon(which: (f: F) => boolean): void {
    for (const [routine, w] of this.#watches) {
      if (w.soon === true || !which(w.fields)) continue;
      w.soon = true;
      // (One that looks right now looks once more after it.)
      if (w.timer !== undefined) { w.timer(); this.#next(routine, w); }
    }
  }

  /** How often it looks is another now (`everyMs`): the waiting ones wait anew. */
  again(): void {
    for (const [routine, w] of this.#watches) if (w.timer !== undefined) { w.timer(); this.#next(routine, w); }
  }

  /** What each routine's line says now. */
  summaries(): { routine: string; fields: F; summary: string }[] {
    const { source } = this.#o;
    return [...this.#watches].map(([routine, w]) => ({ routine, fields: w.fields, summary: source.summary(w.fields, this.#kept[routine]?.label ?? this.#labels.get(w.key), source.everyMs(w.fields, this.#watches.size)) }));
  }

  close(): void {
    this.#closed = true;
    for (const w of this.#watches.values()) w.timer?.();
    this.#watches.clear();
  }

  #room(): void { if (this.#watches.size >= WATCHES_MAX) throw new Error(`${WATCHES_MAX} routines wait for messages from ${this.#o.source.service} here already, which is the most`); }
  #save(): void { try { this.#o.kept.write(this.#kept); } catch (err) { this.#o.log?.(`where the watches stand couldn't be kept: ${err instanceof Error ? err.message : String(err)}`); } }

  /** One after another, with a breath between where the service was asked. */
  #one<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(() => { this.#asked = false; return fn(); });
    this.#turn = run.catch(() => undefined).then(() => {
      if (this.#asked) return (this.#o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(this.#o.source.betweenMs);
      return undefined;
    });
    return run;
  }

  #next(routine: string, w: Watch<F>): void {
    const k = this.#kept[routine], now = this.#o.now(), every = this.#o.source.everyMs(w.fields, this.#watches.size);
    const due = Math.max(k === undefined ? now : w.soon === true ? now + GATHER_MS : k.at + every, k?.restUntil ?? 0, this.#rest);
    w.timer = this.#o.after(Math.max(0, due - now), () => {
      delete w.timer;
      void this.#one(async () => { if (this.#watches.get(routine) !== w || this.#o.now() < this.#rest) return; delete w.soon; await this.#look(routine, w); })
        .catch((err: unknown) => this.#o.log?.(`${routine}: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => { if (this.#watches.get(routine) === w && !this.#closed) this.#next(routine, w); });
    });
  }

  async #look(routine: string, w: Watch<F>): Promise<void> {
    const { source } = this.#o, had = this.#kept[routine];
    // (An answer nobody foresaw is one that can't be read: the watch goes on.)
    const look = await source.look(w.fields, had?.mark, this.#read, this.#o.now(), false).catch((err: unknown): LookFailure => ({ why: `its answer couldn't be read (${err instanceof Error ? err.name : "an error"})` }));
    if (this.#watches.get(routine) !== w) return;
    const now = this.#o.now(), label = this.#labels.get(w.key), base: KeptWatch<M> = { ...(had ?? { key: w.key, ...(label === undefined ? {} : { label }) }), at: now };
    if (failed(look)) {
      const failing = had?.failing ?? { since: now }, { restUntil: _until, ...rest } = base;
      const rests = look.rate === true ? (had?.rests ?? 0) + 1 : 0, pause = rests === 0 ? 0 : Math.min(Math.max((source.restMs ?? REST_MS) * 2 ** (rests - 1), look.restMs ?? 0), REST_MOST_MS);
      if (pause > 0) this.#rest = Math.max(this.#rest, now + pause);
      const k: KeptWatch<M> = this.#kept[routine] = { ...rest, failing, rests, ...(rests === 0 ? {} : { restUntil: now + pause }) };
      this.#save();
      const say = look.now === true ? "now" : now - failing.since >= (look.connection === true ? UNREACHED_MS : UNREAD_MS) ? "later" : undefined;
      // Once: again only where it was said for another reason first, and now the person is needed.
      if (say === undefined || failing.told === "now" || failing.told === say) return;
      await this.#o.fire(routine, `${source.service} can't be watched${failing.since === now ? "" : ` since ${when(failing.since)}`}: ${look.why}. MOSS goes on trying by itself${had?.mark === undefined ? "" : " and then takes up from where it stopped"}, and says this once.`);
      k.failing = { ...failing, told: say };
      this.#save();
      return;
    }
    const { failing: _f, rests: _r, restUntil: _u, mark: _m, ...k } = base;
    if (look.messages.length > 0) {
      const name = look.label ?? k.label;
      // Told before it is kept: what the bot didn't hear of is still new at the next look.
      try { await this.#o.fire(routine, runText(source.service, look), { messages: look.messages.length, in: [source.service, ...(name === undefined ? [] : [name])].join(", ") }); }
      catch (err) { if (had !== undefined) { this.#kept[routine] = { ...had, at: now }; this.#save(); } throw err; }
    }
    if (look.again === true) w.soon = true;
    this.#kept[routine] = { ...k, mark: look.mark, ...(look.label === undefined ? {} : { label: look.label }) };
    this.#save();
  }
}

/** All that came together, for one run. */
function runText(service: string, l: LookFound<unknown>): string {
  const out: string[] = [];
  let size = 0;
  for (const m of l.messages) {
    if (size + m.length > RUN_CHARS) break;
    size += m.length;
    out.push(m);
  }
  const left = l.messages.length - out.length;
  return [`${l.messages.length === 1 ? "A new message" : `${l.messages.length} new messages, the earliest first,`} in ${service}.`, ...out,
    ...(left > 0 ? [`(${left} more of them didn't fit here.)`] : []), ...(l.more === true ? ["(There were more than MOSS reads at once: look for yourself if the rest matters.)"] : [])].join("\n\n");
}

const two = (n: number): string => String(n).padStart(2, "0");
/** A moment in this environment's own time. */
export const when = (at: number): string => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
export const cutMessage = (s: string): string => (s.length <= MESSAGE_CHARS ? s : `${s.slice(0, MESSAGE_CHARS).toWellFormed()} [cut]`);

const UNIT = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
/** `every`, read: `<N>m`, `<N>h` or `<N>d`. */
export function readEvery(v: unknown, o: { usual: number; least: number }): number {
  if (v === undefined) return o.usual;
  const m = typeof v === "string" ? /^(?:every\s+)?(\d{1,4})\s*([mhd])$/.exec(v.trim()) : null;
  if (m === null) throw new Error(`\`every\` is how often to look, such as ${o.usual / UNIT.m}m, 2h or 1d`);
  const ms = Number(m[1]) * UNIT[m[2] as keyof typeof UNIT];
  if (ms < o.least || ms > UNIT.d) throw new Error(`MOSS looks ${often(o.least)} at the closest, and once a day at least`);
  return ms;
}
export const often = (ms: number): string => {
  const mins = Math.round(ms / UNIT.m), [n, unit] = mins % 1440 === 0 ? [mins / 1440, "day"] : mins % 60 === 0 ? [mins / 60, "hour"] : [mins, "minute"];
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
};
/** A text field: undefined where it was left out or empty. */
export function readWords(raw: Record<string, unknown>, key: string): string | undefined {
  const v = raw[key];
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return undefined;
  if (typeof v !== "string" || v.length > 200) throw new Error(`\`${key}\` is text of at most 200 characters`);
  return v.replace(/\s+/g, " ").trim();
}
/** Whether every word of `words` stands in the text, small and capital letters alike. */
export const holdsWords = (text: string, words: string): boolean => { const t = text.toLocaleLowerCase(); return words.toLocaleLowerCase().split(" ").every((w) => t.includes(w)); };

/** What a service's own words for a refusal mean, by codes and status numbers alone. */
export const asksForRest = (said: string): boolean => /\b429\b|rate.?limit|too many requests|resource.?exhausted|quota/i.test(said);
/** How long it asks for, where it says so: in its answer's words, or as the core passed on its Retry-After. */
export function restAsked(said: string): { restMs?: number } {
  const s = /(?:asks to wait|retry[ _-]?after\W{0,4})\s*(\d{1,6})/i.exec(said)?.[1];
  return s === undefined ? {} : { restMs: Number(s) * 1000 };
}

/** What came, said by its shape alone, for a "can't be read": never a word of it. */
export function shapeOf(text: string, structured?: unknown): string {
  const fields = (v: unknown): string => {
    if (Array.isArray(v)) return `a list of ${v.length}${v.length === 0 ? "" : ` (each ${kind(v[0])})`}`;
    const all = Object.entries(v as Record<string, unknown>), named = all.filter(([k]) => /^[A-Za-z_]{1,40}$/.test(k)).slice(0, 12);
    return all.length === 0 ? "an empty object" : `an object with ${named.map(([k, x]) => `${k} (${kind(x)})`).join(", ")}${all.length > named.length ? ` and ${all.length - named.length} more` : ""}`;
  };
  const kind = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? `list of ${v.length}` : typeof v === "string" ? `text of ${v.length} characters` : typeof v);
  let json: unknown;
  try { json = JSON.parse(text); } catch { json = undefined; }
  const of = (v: unknown): string => (v !== null && typeof v === "object" ? fields(v) : kind(v));
  const lines = (s: string): string => {
    const all = s.split("\n").filter((l) => l.trim() !== "");
    return `${all.length} lines, ${all.filter((l) => /^\s*(?:===|---|#)/.test(l)).length} of them headings, ${all.filter((l) => /\b\d{9,11}\.\d{4,6}\b/.test(l)).length} with a message time`;
  };
  const inner = json !== null && typeof json === "object" ? Object.values(json as Record<string, unknown>).find((v): v is string => typeof v === "string" && v.includes("\n")) : undefined;
  return [structured === undefined ? undefined : `structured: ${of(structured)}`, json === undefined ? `text of ${text.length} characters in ${lines(text)}` : `JSON: ${of(json)}${inner === undefined ? "" : `, its text in ${lines(inner)}`}`].filter((x) => x !== undefined).join("; ");
}
