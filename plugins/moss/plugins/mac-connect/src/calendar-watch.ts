// The trigger of a routine that runs before the appointments of the person's calendars on this Mac (moss/mac-calendar, spec §7): `{ type: calendar, before?, words?,
// calendar? }`. No model looks, and nothing here asks macOS for anything.
//
// * **What it knows it reads by the part's own tools** (`tools.read`: `find_events`, `calendars`, `watch_calendar`), so the person's setting for them holds here too.
// * **When to read is said by macOS.** MOSS Connect passes on that something changed in the calendars, that the Mac woke or that its clock was set
//   (`calendarNotices`), never what. Between two of those one timer waits for the next appointment. Only while MOSS Connect can't say it, MOSS looks every ten minutes.
// * **It reads again right before it tells,** so one that was moved or taken out counts as it is then.
// * **Each is told once,** by its id and when it begins: one that is moved is told again for its new time. One whose moment had passed when the routine was made isn't
//   told, nor one that has begun for more than five minutes. Whole-day ones have no hour, and ones that are cancelled or the person declined don't take place for them.
// * **On disk stand times and ids, never what an appointment says.**
import type { OwnToolAnswer } from "@waifucave/moss-plugin-sdk";
import { cutMessage, readWords, shapeOf, UNREACHED_MS, UNREAD_MS, WATCHES_MAX, when, type KeptWatch, type KeptWatches, type LookFailure, type ReadTool } from "@waifucave/moss-plugin-sdk/message-watch";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const BEFORE_MS = 10 * MINUTE;
const BEFORE_MOST_MS = 7 * DAY;
/** How long after it began one is still told: as long as a webhook may be late. */
export const LATE_MS = 5 * MINUTE;
/** How far ahead one look reads, and how soon it looks again: while macOS says what changes, and while nothing does. */
const AHEAD_MS = 6 * HOUR;
export const BLIND_MS = 10 * MINUTE;
/** A sync changes many appointments at once: they are read once it is quiet, and not more often than this. */
const QUIET_MS = 2_000, BREATH_MS = 10_000, MOST = 200, TOLD_KEPT = 500, KEPT_MS = 30 * DAY;

export interface CalendarFields { beforeMs: number; words?: string; calendar?: string }
export interface CalendarMark { since: number; told: string[] }
interface Appointment { id: string; title: string; start: number; end?: number; calendar?: string; where?: string; notes?: string; url?: string; people?: string[] }

const UNIT = { m: MINUTE, h: HOUR, d: DAY } as const;
function readBefore(v: unknown): number {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return BEFORE_MS;
  const m = typeof v === "string" ? /^(\d{1,4})\s*([mhd])$/.exec(v.trim()) : null, ms = m === null ? NaN : Number(m[1]) * UNIT[m[2] as keyof typeof UNIT];
  if (!(ms <= BEFORE_MOST_MS)) throw new Error("`before` is how long before it begins, such as 10m, 2h or 1d, a week at most; 0m is as it begins");
  return ms;
}
export function readFields(raw: Record<string, unknown>): CalendarFields {
  const words = readWords(raw, "words"), calendar = readWords(raw, "calendar");
  return { beforeMs: readBefore(raw["before"]), ...(words === undefined ? {} : { words }), ...(calendar === undefined ? {} : { calendar }) };
}
const keyOf = (f: CalendarFields): string => JSON.stringify([f.beforeMs, f.words, f.calendar]);

const long = (ms: number): string => { const m = Math.round(ms / MINUTE), [n, unit] = m % 1440 === 0 && m > 0 ? [m / 1440, "day"] : m % 60 === 0 && m > 0 ? [m / 60, "hour"] : [m, "minute"]; return `${n} ${unit}${n === 1 ? "" : "s"}`; };
const which = (f: CalendarFields, name: string | undefined): string => `each appointment${f.words === undefined ? "" : ` with “${f.words}” in it`} in ${name === undefined ? "Calendar" : `the calendar ${name}`}`;
const summaryOf = (f: CalendarFields, name: string | undefined): string => (f.beforeMs === 0 ? `As ${which(f, name)} begins` : `${long(f.beforeMs)} before ${which(f, name)}`);
const SAYS = "It goes by the calendars on this Mac as they are then: one that was moved or taken out counts so. Whole-day appointments have no hour and start nothing, nor do ones that are cancelled or that the person declined, nor any whose moment had passed when this was made. If this Mac sleeps then and wakes after one began, nothing comes.";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
/** The part's answer: a line about whose words they are may stand before it. */
function dataOf(text: string): Record<string, unknown> | undefined {
  try { const v: unknown = JSON.parse(text.slice(Math.max(0, text.indexOf("{")))); return isObject(v) ? v : undefined; } catch { return undefined; }
}
const failed = <T>(x: { got: T } | LookFailure): x is LookFailure => "why" in x;
async function asked<T>(read: ReadTool, tool: string, input: Record<string, unknown>, form: (d: Record<string, unknown>) => T | undefined): Promise<{ got: T } | LookFailure> {
  const a: OwnToolAnswer = await read(tool, input);
  if (!a.ok) return { why: a.says, ...(a.why === "later" ? { connection: true as const } : { now: true as const }) };
  if (a.failed === true) {
    const why = isObject(a.structured) ? a.structured["why"] : undefined;
    // (The words are MOSS Connect's own, which say where the person allows it.)
    if (why === "not-allowed" || why === "no-calendar") return { why: a.text.trim().replace(/\.$/, ""), now: true };
    return { why: `the calendars couldn't be read (the answer was ${shapeOf(a.text)})` };
  }
  const d = dataOf(a.text), got = d === undefined ? undefined : form(d);
  return got === undefined ? { why: `the answer has a form MOSS doesn't know (${shapeOf(a.text, a.structured)}). That is for MOSS's makers to put right` } : { got };
}

/** The appointments that take place for the person at an hour. */
function appointments(d: Record<string, unknown>): { all: Appointment[]; lastStart?: number; more: boolean } | undefined {
  if (!Array.isArray(d["events"])) return undefined;
  const all: Appointment[] = [];
  let lastStart: number | undefined;
  for (const e of d["events"]) {
    if (!isObject(e) || typeof e["start"] !== "string") return undefined;
    const start = Date.parse(e["start"]), end = Date.parse(str(e["end"]) ?? ""), id = str(e["id"]);
    if (Number.isNaN(start)) return undefined;
    lastStart = Math.max(lastStart ?? start, start);
    if (e["allDay"] === true || e["cancelled"] === true || e["declined"] === true || id === undefined) continue;
    const calendar = str(e["calendar"]), where = str(e["where"]), notes = str(e["notes"]), url = str(e["url"]);
    all.push({ id, title: str(e["title"]) ?? "(no title)", start, ...(Number.isNaN(end) ? {} : { end }), ...(calendar === undefined ? {} : { calendar }), ...(where === undefined ? {} : { where }), ...(notes === undefined ? {} : { notes }),
      ...(url === undefined ? {} : { url }), ...(Array.isArray(e["people"]) ? { people: e["people"].filter((p): p is string => typeof p === "string") } : {}) });
  }
  return { all, more: Number(d["more"]) > 0, ...(lastStart === undefined ? {} : { lastStart }) };
}

function inWords(a: Appointment, now: number): string {
  const mins = Math.round((a.start - now) / MINUTE);
  return [a.title, `When: ${when(a.start)}${a.end === undefined ? "" : ` to ${when(a.end)}`} (${mins > 0 ? `in ${long(mins * MINUTE)}` : mins === 0 ? "now" : `it began ${long(-mins * MINUTE)} ago`})`,
    ...(a.calendar === undefined ? [] : [`Calendar: ${a.calendar}`]), ...(a.where === undefined ? [] : [`Where: ${a.where}`]), ...(a.people === undefined || a.people.length === 0 ? [] : [`With: ${a.people.join(", ").slice(0, 1_000)}`]),
    ...(a.url === undefined ? [] : [`Link: ${a.url}`]), `The event's id: ${a.id}`, ...(a.notes === undefined ? [] : ["", cutMessage(a.notes)])].join("\n");
}
const told = (a: Appointment): string => `${a.id}|${a.start}`;

/** That something changed in the calendars, passed on; `live`: whether it would be said now. */
export interface Notices { live(): boolean; close(): void }
export interface CalendarWatchOptions {
  read: ReadTool;
  notices(changed: () => void): Notices;
  now(): number;
  after(ms: number, fn: () => void): () => void;
  fire(routine: string, text: string): Promise<void>;
  kept: KeptWatches<CalendarMark>;
  log?(line: string): void;
}
interface Watch { fields: CalendarFields; key: string; timer?: () => void; due?: number; looked: number }

export class CalendarWatch {
  readonly #o: CalendarWatchOptions;
  readonly #watches = new Map<string, Watch>();
  readonly #kept: Record<string, KeptWatch<CalendarMark>>;
  /** What a calendar given by its id is called, from the check, for the arm that follows. */
  readonly #names = new Map<string, string>();
  #notices: Notices | undefined;
  #turn: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(o: CalendarWatchOptions) {
    this.#o = o;
    this.#kept = o.kept.read();
    for (const [id, k] of Object.entries(this.#kept)) if (k.gone !== undefined && o.now() - k.gone > KEPT_MS) delete this.#kept[id];
  }

  /** Whether it can be watched, asked while a routine is made; throws with why not. */
  async check(typed: Record<string, unknown>): Promise<{ summary: string; says: string; fields: Record<string, unknown> }> {
    this.#room();
    const f = readFields(typed), { names: _had, ...raw } = typed;
    const no = (l: LookFailure): Error => new Error(`Calendar can't be watched: ${l.why}.`);
    let name: string | undefined, names: Record<string, string> | undefined;
    if (f.calendar !== undefined) {
      const l = await asked(this.#o.read, "calendars", {}, (d) => (Array.isArray(d["calendars"]) ? d["calendars"].filter(isObject).flatMap((c) => { const id = str(c["id"]), called = str(c["name"]); return id === undefined || called === undefined ? [] : [{ id, name: called, account: str(c["account"]) }]; }) : undefined));
      if (failed(l)) throw no(l);
      const full = (c: { name: string; account: string | undefined }): string => (c.account === undefined ? c.name : `${c.name} (${c.account})`), mine = f.calendar.toLocaleLowerCase();
      const byId = l.got.find((c) => c.id === f.calendar), called = l.got.filter((c) => c.name.toLocaleLowerCase() === mine);
      if (byId !== undefined) { name = full(byId); names = { [byId.id]: name }; }
      else if (called.length === 1) { name = called[0]!.name; raw["calendar"] = name; }
      else if (called.length > 1) throw no({ why: `several calendars are called "${f.calendar}": ${called.map((c) => `${full(c)}, id ${c.id}`).join("; ").slice(0, 900)}. Give the id of the one that is meant` });
      else throw no({ why: `there is no calendar "${f.calendar}" on this Mac. There are: ${l.got.slice(0, 30).map(full).join(", ").slice(0, 600) || "none"}` });
      if (names !== undefined) this.#names.set(f.calendar, name);
    }
    const now = this.#o.now(), first = await this.#events(f, now, now + HOUR);
    if (failed(first)) throw no(first);
    return { summary: summaryOf(f, name), says: SAYS, fields: { ...raw, ...(names === undefined ? {} : { names }) } };
  }

  arm(routine: string, raw: Record<string, unknown>): { summary: string } {
    const f = readFields(raw), key = keyOf(f), names = isObject(raw["names"]) ? raw["names"] : {};
    this.#watches.get(routine)?.timer?.();
    this.#watches.delete(routine);
    this.#room();
    const had = this.#kept[routine];
    if (had === undefined || had.key !== key) { this.#kept[routine] = { key, at: this.#o.now(), mark: { since: this.#o.now(), told: [] } }; this.#save(); }
    else if (had.gone !== undefined) { delete had.gone; this.#save(); }
    const w: Watch = { fields: f, key, looked: 0 };
    this.#watches.set(routine, w);
    this.#notices ??= this.#o.notices(() => this.#changed());
    this.#at(routine, w, this.#o.now());
    return { summary: summaryOf(f, f.calendar === undefined ? undefined : str(names[f.calendar]) ?? this.#names.get(f.calendar) ?? f.calendar) };
  }

  /** (What was told stays for a while: a paused one that goes on doesn't tell it again.) */
  disarm(routine: string): void {
    this.#watches.get(routine)?.timer?.();
    this.#watches.delete(routine);
    const k = this.#kept[routine];
    if (k !== undefined) { k.gone = this.#o.now(); this.#save(); }
    if (this.#watches.size === 0) { this.#notices?.close(); this.#notices = undefined; }
  }

  close(): void {
    this.#closed = true;
    for (const w of this.#watches.values()) w.timer?.();
    this.#watches.clear();
    this.#notices?.close();
    this.#notices = undefined;
  }

  #room(): void { if (this.#watches.size >= WATCHES_MAX) throw new Error(`${WATCHES_MAX} routines wait for appointments here already, which is the most`); }
  #save(): void { try { this.#o.kept.write(this.#kept); } catch (err) { this.#o.log?.(`where the watches stand couldn't be kept: ${err instanceof Error ? err.message : String(err)}`); } }

  #changed(): void {
    for (const [routine, w] of this.#watches) {
      const at = Math.max(this.#o.now() + QUIET_MS, w.looked + BREATH_MS);
      // (One that is past still waits: this Mac slept, and a timer sleeps with it.)
      if (w.due === undefined || w.due > at || w.due < this.#o.now()) this.#at(routine, w, at);
    }
  }

  /** Looks at `at`, in place of any later time it waited for. */
  #at(routine: string, w: Watch, at: number): void {
    w.timer?.();
    w.due = at;
    w.timer = this.#o.after(Math.max(0, at - this.#o.now()), () => {
      delete w.timer;
      const run = this.#turn.then(async () => {
        if (this.#watches.get(routine) !== w) return;
        // (A notice while it reads makes it read once more.)
        delete w.due;
        w.looked = this.#o.now();
        let next = this.#o.now() + MINUTE;
        try { next = await this.#look(routine, w); }
        catch (err) { this.#o.log?.(`${routine}: ${err instanceof Error ? err.message : String(err)}`); }
        if (this.#watches.get(routine) === w && !this.#closed && (w.due === undefined || w.due > next)) this.#at(routine, w, next);
      });
      this.#turn = run.catch(() => undefined);
    });
  }

  #events(f: CalendarFields, from: number, to: number) {
    return asked(this.#o.read, "find_events", { from: new Date(from).toISOString(), to: new Date(to).toISOString(), most: MOST, ...(f.words === undefined ? {} : { words: f.words }), ...(f.calendar === undefined ? {} : { calendar: f.calendar }) }, appointments);
  }

  /** Reads what comes, tells what is due, and answers when to look next. */
  async #look(routine: string, w: Watch): Promise<number> {
    const f = w.fields, began = this.#o.now();
    const l = await this.#events(f, began - LATE_MS, began + f.beforeMs + AHEAD_MS).catch((err: unknown): LookFailure => ({ why: `the answer couldn't be read (${err instanceof Error ? err.name : "an error"})` }));
    const k = this.#kept[routine];
    if (this.#watches.get(routine) !== w || k === undefined) return began + BLIND_MS;
    const now = this.#o.now(), mark = k.mark ?? { since: now, told: [] };
    if (failed(l)) {
      const failing = k.failing ?? { since: now }, say = l.now === true ? "now" as const : now - failing.since >= (l.connection === true ? UNREACHED_MS : UNREAD_MS) ? "later" as const : undefined;
      k.failing = failing;
      if (say !== undefined && failing.told !== "now" && failing.told !== say) {
        await this.#o.fire(routine, `Calendar can't be watched${failing.since === now ? "" : ` since ${when(failing.since)}`}: ${l.why}. MOSS goes on trying by itself, and says this once.`);
        k.failing = { ...failing, told: say };
      }
      k.at = now;
      this.#save();
      return now + BLIND_MS;
    }
    const had = new Set(mark.told), due = l.got.all.filter((a) => a.start - f.beforeMs <= now && a.start - f.beforeMs > mark.since && now < a.start + LATE_MS && !had.has(told(a))).sort((a, b) => a.start - b.start);
    // Told before it is kept: what the bot didn't hear of is tried again.
    if (due.length > 0) await this.#o.fire(routine, [due.length === 1 ? "An appointment in Calendar." : `${due.length} appointments in Calendar, the earliest first.`, ...due.slice(0, 20).map((a) => inWords(a, now)), ...(due.length > 20 ? [`(${due.length - 20} more of them didn't fit here.)`] : [])].join("\n\n"));
    const { failing: _f, ...rest } = k;
    this.#kept[routine] = { ...rest, at: now, mark: { since: mark.since, told: [...mark.told.filter((t) => Number(t.slice(t.lastIndexOf("|") + 1)) > now - DAY), ...due.map(told)].slice(-TOLD_KEPT) } };
    if (due.length > 0 || k.failing !== undefined || mark.told.length > 0) this.#save();
    const soon = l.got.all.map((a) => a.start - f.beforeMs).filter((at) => at > now), read = l.got.more && l.got.lastStart !== undefined ? l.got.lastStart - f.beforeMs : Infinity;
    return Math.max(now + 1_000, Math.min(now + (this.#notices?.live() === true ? AHEAD_MS : BLIND_MS), read > now ? read : Infinity, ...soon));
  }
}

const AGAIN_MS = [5_000, 30_000, 2 * MINUTE, BLIND_MS] as const;
/** MOSS Connect's word that something changed: one call after another, each of which waits there until something did (40 seconds at most). One that is refused or
 *  fails is tried again after a while, and until then nothing is `live`. */
export function calendarNotices(o: { read: ReadTool; now(): number; after(ms: number, fn: () => void): () => void }, changed: () => void): Notices {
  let live = false, closed = false, tries = 0, since: string | undefined, undo: (() => void) | undefined;
  const wait = async (): Promise<void> => {
    undo = undefined;
    const began = o.now();
    const l = await asked(o.read, "watch_calendar", since === undefined ? {} : { since }, (d) => (typeof d["at"] === "string" ? { at: d["at"] } : undefined)).catch((): LookFailure => ({ why: "no answer" }));
    if (closed) return;
    if (failed(l)) {
      const was = live;
      live = false;
      undo = o.after(AGAIN_MS[Math.min(tries++, AGAIN_MS.length - 1)]!, () => void wait());
      // (Whoever counted on being told looks by themselves from now on.)
      if (was) changed();
      return;
    }
    // (What changed before the first word of it isn't known, so it is read once.)
    const news = l.got.at !== since;
    live = true; tries = 0; since = l.got.at;
    if (news) changed();
    // One that doesn't wait isn't asked in a circle.
    undo = o.after(news || o.now() - began > MINUTE / 4 ? QUIET_MS : BLIND_MS, () => void wait());
  };
  void wait();
  return { live: () => live, close: () => { closed = true; live = false; undo?.(); } };
}
