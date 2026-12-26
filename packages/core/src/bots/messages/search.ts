// A bot looks up its own conversation with the person (spec §6.4 "A bot's own thread"): everything both ever wrote, also what a compaction took out of the
// bot's context, by words, by day and by who said it, and what stands around a message it found. Read off the log from its newest end, a page of records at a
// time, the engine's other work between them. Only the bot's own conversation: whoever calls names the one session.
import type { SessionRecord } from "../../contracts/session-host";
import { plainWords, wordsOf } from "../../sessions/said";
import { messageOf, type BotMessage, type Party } from "./ledger";

const PAGE = 200;

export interface MessageLog {
  length(): number;
  read(from: number, to: number): SessionRecord[];
  stands(m: BotMessage): BotMessage;
}

/** `from` and `to` in ms, both of them in; `before`: only what stands before that record (the next page). */
export interface MessageQuery { words?: string; by?: Party; from?: number; to?: number; before?: number; limit: number }
/** `loosely`: no message has all the words, so these have most of them. `more`: the `before` that goes on. */
export interface Found { messages: BotMessage[]; loosely?: true; more?: number }

const breathe = (): Promise<void> => new Promise((done) => { setImmediate(done); });
const messagesIn = (log: MessageLog, from: number, to: number): BotMessage[] =>
  log.read(from, to).flatMap((r) => { const m = messageOf(r); return m === undefined ? [] : [log.stands(m)]; }).filter((m) => m.takenBack !== true);

export async function searchMessages(log: MessageLog, q: MessageQuery): Promise<Found> {
  const words = wordsOf(q.words ?? ""), hits: BotMessage[] = [];
  let close: { m: BotMessage; n: number }[] = [];
  for (let end = Math.min(q.before ?? log.length(), log.length()); end > 0; end -= PAGE) {
    for (const m of messagesIn(log, Math.max(0, end - PAGE), end).reverse()) {
      if ((q.by !== undefined && m.by !== q.by) || (q.from !== undefined && m.at < q.from) || (q.to !== undefined && m.at > q.to)) continue;
      const low = words.length === 0 ? "" : plainWords([m.text, ...m.files].join("\n")), n = words.filter((w) => low.includes(w)).length;
      if (n < words.length) { if (n > 0 && hits.length === 0) close = [...close, { m, n }].sort((a, b) => b.n - a.n || b.m.seq - a.m.seq).slice(0, q.limit); continue; }
      if (hits.length === q.limit) return { messages: hits, more: hits.at(-1)!.seq };
      hits.push(m);
    }
    await breathe();
  }
  return hits.length > 0 || close.length === 0 ? { messages: hits } : { messages: close.map((c) => c.m), loosely: true };
}

/** The messages around the record at `seq`, itself among them, oldest first; `earlier`, `later`: more stands before and after. */
export async function messagesAround(log: MessageLog, seq: number, o: { before: number; after: number }): Promise<{ messages: BotMessage[]; earlier: boolean; later: boolean }> {
  const old: BotMessage[] = [], next: BotMessage[] = [];
  for (let end = seq + 1; end > 0 && old.length <= o.before + 1; end -= PAGE) { old.unshift(...messagesIn(log, Math.max(0, end - PAGE), end)); await breathe(); }
  for (let from = seq + 1; from < log.length() && next.length <= o.after; from += PAGE) { next.push(...messagesIn(log, from, Math.min(log.length(), from + PAGE))); await breathe(); }
  const own = old.at(-1)?.seq === seq ? 1 : 0;
  return { messages: [...old.slice(Math.max(0, old.length - o.before - own)), ...next.slice(0, o.after)], earlier: old.length > o.before + own, later: next.length > o.after };
}
