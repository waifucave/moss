// The words said in the person's coding sessions, found as they type (`session.search`, MOSS Code's search window).
//
// What is searched is what the conversation shows as said: the person's messages, the agent's answers and what other sessions
// and agents wrote into it. Never what a step was given or printed, and never an agent's thinking.
//
// * **Read off the logs, never on the engine's time.** A search starts one reading of every session's log, the lately used ones
//   first, in pieces of `PIECE` bytes with the file calls off the main thread; between pieces the engine does its other work. A
//   log's lines are told apart by their bytes, so only the few that hold something said are parsed. Another environment's
//   session is here too: its record is copied to this one.
// * **An answer comes with what is read so far** (`reading: true` while there is more): the window asks again.
// * **Nothing is written.** The words stay in memory while the person searches and `KEEP_MS` after; a log that grew is read on
//   from where it stood; a deleted session's words go with the next search. Over `HELD_MAX` characters the older sessions' words
//   are not held, and a search says so (`cut`).
import { MESSAGE_CHANGED_EVENT, MESSAGE_TAKEN_BACK_EVENT } from "../bots/messages/ledger";
import { open, stat } from "node:fs/promises";
import type { SessionKind } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../contracts/session-host";
import { MAX_RECORD_BYTES } from "./event-log";
import { projectRecords } from "./wire";

const PIECE = 256 * 1024;
/** A handful of short logs normally fits in one answer, even as the person types. */
const FIRST_BATCH = 8;
/** No line of a log is longer (event-log.ts), so every message fits, one of a million characters of any script too. A longer one is damage: passed over unparsed. */
const LINE_MAX = MAX_RECORD_BYTES;
/** The engine's other work comes round at least this often. */
const SLICE_MS = 4;
/** How long one answer waits for the reading before it says what it has. */
const WAIT_MS = 200;
const KEEP_MS = 5 * 60_000;
const HELD_MAX = 48_000_000;
const SNIPPET = 200;
/** How much stands before the found word. */
const LEAD = 40;

/** `under`: the session its finds are shown as (a side chat's main session). `after`: what stands before that place is another version's of
 *  the same chat, and found there. */
export interface SaidSession { id: string; kind: SessionKind; path: string; updatedAt: number; under?: string; after?: number }
/** `seq`: the message's event in the session named; none for one of its side chat's. */
export interface SaidHit { session: string; seq?: number; at: number; by: "person" | "agent"; text: string }

interface Said { seq: number; at: number; by: SaidHit["by"]; text: string; low: string }
interface Held { path: string; ino: number; size: number; offset: number; said: Said[]; chars: number; /** Its words were let go for room. */ over?: true }

const SPOKEN: Readonly<Record<string, SaidHit["by"]>> = { user_message: "person", assistant_message: "agent", agent_message: "agent", session_message: "agent", bot_message: "agent" };
const MARKS = ['"type":"input"', `"${MESSAGE_CHANGED_EVENT}"`, `"${MESSAGE_TAKEN_BACK_EVENT}"`, '"assistant_message"', '"agent_text"', '"agent_text_end"'].map((m) => Buffer.from(m));

/** Words as they are compared: small letters, accents off, so "Cafe" finds "café". */
export const plainWords = (text: string): string => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
export const wordsOf = (query: string): string[] => plainWords(query).split(/\s+/).filter((w) => w !== "").slice(0, 12);

/** A message as a line reads: a heading's, list's and quote's marks, the stars and the backticks off. */
const unmarked = (text: string): string => text.replace(/^[ \t]*(?:#{1,6}|[-*+]|>|\d+[.)])[ \t]+/gm, "").replace(/\*\*|`+/g, "");

/** Where in `line` what stands at `at` of its compared form begins: taking accents off makes a text shorter, and a Korean syllable is compared as its letters. */
function placeIn(line: string, low: string, at: number): number {
  if (at === 0 || low.length === line.length) return at;
  let i = 0, seen = 0;
  for (const char of line) {
    const next = seen + plainWords(char).length;
    if (next > at) break;
    seen = next;
    i += char.length;
  }
  return i;
}

/** The part of a message a row shows: from a little before the words where they stand together, else before the first found one, on one line. */
export function snippetOf(text: string, words: readonly string[]): string {
  const line = unmarked(text).replace(/\s+/g, " ").trim();
  const low = plainWords(line);
  const found = words.map((w) => low.indexOf(w)).filter((i) => i >= 0);
  const together = low.indexOf(words.join(" "));
  const at = placeIn(line, low, together >= 0 ? together : found.length === 0 ? 0 : Math.min(...found));
  let from = at <= LEAD ? 0 : line.lastIndexOf(" ", at - LEAD / 2) + 1;
  if (at - from > LEAD * 2) from = at;
  // Never half of a pair (an emoji).
  if (from > 0 && /[\uDC00-\uDFFF]/.test(line[from] ?? "")) from++;
  return line.slice(from, from + SNIPPET).replace(/[\uD800-\uDBFF]$/, "");
}

export class SaidWords {
  readonly #held = new Map<string, Held>();
  #reading: Promise<void> | undefined;
  #chars = 0;
  #cut = false;
  #forget: ReturnType<typeof setTimeout> | undefined;
  #asked = 0;
  /** One short-lived listener per outstanding search. Only a matching message wakes it. */
  readonly #found = new Set<(low: string) => void>();
  #large = false;
  /** Only the logs checked in this pass can wake a search that joined it halfway. */
  readonly #checked = new Set<Held>();
  #closed = false;

  constructor(private readonly o: { sessions(): SaidSession[]; waitMs?: number; keepMs?: number; heldMax?: number; log?(line: string): void }) {}

  /** The newest message of each session that holds every word, the lately used sessions first. */
  async search(query: string, limit: number, progressive = false): Promise<{ hits: SaidHit[]; reading: boolean; cut: boolean }> {
    const words = wordsOf(query);
    const mine = ++this.#asked;
    if (words.length === 0) return { hits: [], reading: false, cut: false };
    this.#keep();
    const joining = this.#reading !== undefined;
    this.#reading ??= this.#read().catch((err: unknown) => this.o.log?.(`search: a reading ended early: ${err instanceof Error ? err.message : String(err)}`)).finally(() => { this.#reading = undefined; this.#checked.clear(); });
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let found: ((low: string) => void) | undefined;
    const first = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.o.waitMs ?? WAIT_MS);
      if (progressive) {
        found = low => { if (words.every(w => low.includes(w))) resolve(); };
        this.#found.add(found);
        // The next key may match a message we just passed. Don't wait for the same
        // words to turn up again. Bound this extra look to a single slice.
        if (joining && this.#large) {
          const end = performance.now() + SLICE_MS;
          let n = 0;
          checked: for (const h of this.#checked) for (const m of h.said) {
            if (words.every(w => m.low.includes(w))) return resolve();
            if (++n % 64 === 0 && performance.now() >= end) break checked;
          }
        }
      }
    });
    try { await Promise.race([this.#reading.then(() => { done = true; }), first]); }
    finally { clearTimeout(timer); if (found) this.#found.delete(found); }
    const hits: SaidHit[] = [];
    const named = new Set<string>();
    let since = performance.now();
    for (const s of this.#inOrder()) {
      const session = s.under ?? s.id;
      const said = named.has(session) ? [] : this.#held.get(s.id)?.said ?? [];
      for (let i = said.length - 1; i >= 0; i--) {
        const m = said[i]!;
        if (s.after !== undefined && m.seq < s.after) break;
        if (!words.every((w) => m.low.includes(w))) continue;
        named.add(session);
        hits.push({ session, ...(s.under === undefined ? { seq: m.seq } : {}), at: m.at, by: m.by, text: snippetOf(m.text, words) });
        break;
      }
      if (hits.length >= limit) break;
      if (performance.now() - since > SLICE_MS) {
        await new Promise<void>((r) => { setImmediate(r); });
        // The person typed on: this answer is for nobody.
        if (mine !== this.#asked) return { hits: [], reading: true, cut: false };
        since = performance.now();
      }
    }
    return { hits, reading: !done, cut: this.#cut };
  }

  close(): void { this.#closed = true; clearTimeout(this.#forget); this.#drop(); }

  #drop(): void { this.#held.clear(); this.#chars = 0; this.#cut = false; }

  #keep(): void {
    clearTimeout(this.#forget);
    this.#forget = setTimeout(() => this.#drop(), this.o.keepMs ?? KEEP_MS);
    (this.#forget as { unref?: () => void }).unref?.();
  }

  #inOrder(): SaidSession[] { return this.o.sessions().sort((a, b) => b.updatedAt - a.updatedAt); }

  async #read(): Promise<void> {
    const all = this.#inOrder();
    this.#large = all.length > FIRST_BATCH;
    const here = new Set(all.map((s) => s.id));
    for (const [id, h] of this.#held) if (!here.has(id)) { this.#held.delete(id); this.#chars -= h.chars; }
    // The files are read in order (the character budget belongs to the newest sessions
    // first). Only the tail that crosses a read is kept, so one buffer serves the whole pass.
    const buf = Buffer.allocUnsafe(PIECE);
    for (const s of all) {
      if (this.#closed) return;
      await this.#one(s, buf).catch(() => { /* a log that is gone, or can't be read now, has nothing to find */ });
    }
  }

  async #one(s: SaidSession, buf: Buffer): Promise<void> {
    const st = await stat(s.path);
    if (st.size > PIECE) this.#large = true;
    let h = this.#held.get(s.id);
    // Another file, or a shorter one: a copy that was cut back is read anew.
    if (h !== undefined && (h.path !== s.path || h.ino !== st.ino || st.size < h.offset)) { this.#chars -= h.chars; h = undefined; }
    if (h !== undefined && (h.size === st.size || h.over === true)) { this.#checked.add(h); return; }
    h ??= { path: s.path, ino: st.ino, size: 0, offset: 0, said: [], chars: 0 };
    this.#checked.add(h);
    this.#held.set(s.id, h);
    if (this.#chars >= (this.o.heldMax ?? HELD_MAX)) { h.over = true; this.#cut = true; return; }
    const file = await open(s.path, "r");
    try {
      let rest: Buffer[] = [];
      let kept = 0;
      let skip = false;
      let at = h.offset;
      let since = performance.now();
      for (;;) {
        const { bytesRead } = await file.read(buf, 0, PIECE, at);
        if (bytesRead === 0 || this.#closed) break;
        let from = 0;
        const part = buf.subarray(0, bytesRead);
        for (let nl = part.indexOf(10); nl >= 0; nl = part.indexOf(10, from)) {
          const tail = buf.subarray(from, nl);
          if (!skip && kept + tail.length <= LINE_MAX) this.#line(h, s, kept === 0 ? tail : Buffer.concat([...rest, tail]));
          rest = []; kept = 0; skip = false;
          from = nl + 1;
          h.offset = at + from;
          if (performance.now() - since > SLICE_MS) { await new Promise<void>((r) => { setImmediate(r); }); since = performance.now(); }
        }
        // The start of a line that goes on in the next piece.
        if (!skip && from < bytesRead) {
          kept += bytesRead - from;
          if (kept > LINE_MAX) { skip = true; rest = []; } else rest.push(Buffer.from(buf.subarray(from, bytesRead)));
        }
        at += bytesRead;
        since = performance.now();
      }
      h.size = at;
    } finally {
      await file.close();
    }
  }

  #line(h: Held, s: SaidSession, line: Buffer): void {
    if (!MARKS.some((m) => line.includes(m))) return;
    let record: SessionRecord;
    try { record = JSON.parse(line.toString("utf8")) as SessionRecord; } catch { return; }
    if (record === null || typeof record !== "object" || typeof record.ts !== "number") return;
    // A message a bot corrected or took back is found by its new words, or not at all.
    const e = record.type === "driver" ? record.event : undefined;
    if (e?.type === MESSAGE_CHANGED_EVENT || e?.type === MESSAGE_TAKEN_BACK_EVENT) {
      const text = e.type === MESSAGE_CHANGED_EVENT && typeof e["text"] === "string" ? e["text"] : undefined;
      const at = h.said.findIndex((x) => x.seq === e["of"]);
      if (at < 0) return;
      const more = (text?.length ?? 0) - h.said[at]!.text.length;
      if (text === undefined) h.said.splice(at, 1); else h.said[at] = { ...h.said[at]!, text, low: plainWords(text) };
      h.chars += more;
      this.#chars += more;
      return;
    }
    for (const e of projectRecords([record], { kind: s.kind, sealed: true })) {
      const by = Object.hasOwn(SPOKEN, e.type) ? SPOKEN[e.type]! : undefined;
      const text = e["text"];
      if (by === undefined || typeof text !== "string" || text.trim() === "") continue;
      const low = plainWords(text);
      h.said.push({ seq: e.seq, at: record.ts, by, text, low });
      h.chars += text.length;
      this.#chars += text.length;
      if (this.#large && (s.after === undefined || e.seq >= s.after)) for (const notify of this.#found) notify(low);
    }
  }
}
