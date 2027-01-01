// Counting MOSS's own turns (spec §12, §5.8): the counter reads every session's log and writes a usage row per
// model per turn into the ledger, with the session's bot, so usage adds up per bot and per session. Owner: lane D.
//
// Where the numbers come from, in order:
// 1. A `turn_usage` event the runtime records in the turn (lane A's embedded runtime, one per model per turn):
//    `{ type: "turn_usage", model, provider?, inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?,
//    costUsd?, reportedUsd? }`. `inputTokens` leaves out cache reads and writes, which have their own counts, as the inherited usage
//    database counts them. It never reaches clients (sessions/wire.ts).
// 2. Otherwise the turn's own `TurnEnd.usage` (what ACP agents report, spike S5 §8), under the session's model.
//
// The counter reads live through the host's tap, and on start catches up each session's log from its cursor, so a
// turn that ended while the daemon was going down is still counted, once (the ledger's dedupe keys).
//
// The catch-up runs in pieces: each reads a bounded number of records, of as many sessions as they come from, writes what
// they add in ONE transaction and lets the loop run before the next. (A transaction per turn held the app for 38 s at start
// over 5,000 turns on a slow disk.) A session still behind is counted by the catch-up alone: a live record of it is already
// in its log and is read there, so its cursor never passes a turn that isn't counted.
import { randomUUID } from "node:crypto";
import { PRIVATE_CHATS_USAGE } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../contracts/session-host";
import type { Unsubscribe } from "../contracts/common";
import { isCopiedRecord, type DurableSessionHost } from "../sessions/durable-host";
import { isOwnWork } from "../bots/own-work";
import type { LedgerCursor, LedgerRowInput, UsageLedger } from "./ledger";

export interface TurnUsageEvent {
  type: "turn_usage";
  model?: string;
  provider?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  /** The part of it the provider itself reported. */
  reportedUsd?: number;
}

/** A list price for tokens the runtime didn't price (the inherited `UsagePricer`, over the model catalogs). */
export type Pricer = (row: { provider?: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) => number | undefined;

/** Whether nobody bills this use, since it comes with a plan the person has: by its model's provider, or by the agent program that ran it. */
export type InPlan = (of: { provider?: string; backend?: string }) => boolean;

/** How many records one piece of the catch-up reads at most, and how many of them at a time from one log. */
export const CATCH_UP_PIECE = 2_000;
const CATCH_UP_PAGE = 200;
/** How long one piece reads before it writes what it has. */
const CATCH_UP_MS = 15;

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function isTurnUsage(event: { type: string; [key: string]: unknown }): event is TurnUsageEvent & { [key: string]: unknown } {
  return event.type === "turn_usage" && isCount(event.inputTokens) && isCount(event.outputTokens)
    && (event.cacheReadTokens === undefined || isCount(event.cacheReadTokens))
    && (event.cacheWriteTokens === undefined || isCount(event.cacheWriteTokens))
    && (event.costUsd === undefined || (typeof event.costUsd === "number" && Number.isFinite(event.costUsd) && event.costUsd >= 0))
    && (event.reportedUsd === undefined || (typeof event.reportedUsd === "number" && event.reportedUsd >= 0 && typeof event.costUsd === "number" && event.reportedUsd <= event.costUsd))
    && (event.model === undefined || typeof event.model === "string")
    && (event.provider === undefined || typeof event.provider === "string");
}

function providerOf(model: string | undefined): string | undefined {
  if (model === undefined) return undefined;
  const slash = model.indexOf("/");
  return slash > 0 ? model.slice(0, slash) : undefined;
}

interface SessionInfo {
  /** A private chat: only its amount is kept. */
  private?: true;
  bot?: string;
  model?: string;
  /** The agent program of a session here, where another program than MOSS's runs it. */
  backend?: string;
  /** A side thread of one of the looks a bot had until 2026-12-29 (bots/own-work.ts): all of it is counted as what the bot did by itself. */
  own?: true;
}
/** `here`: this computer, for the agent program of a session of its own; left out where only whose the session is counts. */
const infoOf = (view: { bot?: string; model?: string; backend?: string; computer?: string; routine?: string; private?: boolean }, here?: string): SessionInfo => ({
  ...(view.backend === undefined || here === undefined || view.computer !== undefined && view.computer !== here ? {} : { backend: view.backend }),
  ...(view.private === true ? { private: true as const } : {}),
  ...(view.bot === undefined ? {} : { bot: view.bot }), ...(view.model === undefined ? {} : { model: view.model }), ...(isOwnWork(view.routine) ? { own: true as const } : {}),
});

/** The row for what one call of a plugin's tool cost, as the plugin estimates it (`moss/spend`): money with no tokens, and no sum where it couldn't say one. A
 *  bot's and a private chat's are counted as their turns are. It is a service, as what a plugin reports itself is (`plugin-host/api/reports.ts`), so one with no
 *  sum stands apart from the priced ones of its bot or session, whose line says that something isn't known. */
export function toolSpendRow(view: Parameters<typeof infoOf>[0] | undefined, session: string, callId: string, spend: { provider: string; model: string; usd?: number }, at: number): LedgerRowInput {
  const info = view === undefined ? {} : infoOf(view);
  const row: LedgerRowInput = {
    source: "moss", dedupe: `${session}:tool:${callId}`, at, session, ...(info.bot === undefined ? {} : { bot: info.bot }), ...(info.own === true ? { kind: "own" as const } : {}),
    provider: `plugin:${spend.provider}`, model: spend.model, inputTokens: 0, outputTokens: 0, ...(spend.usd === undefined ? {} : { costUsd: spend.usd }),
  };
  return info.private === true ? { ...row, dedupe: `${PRIVATE_CHATS_USAGE}:tool:${callId}`, session: PRIVATE_CHATS_USAGE, at: new Date(at).setHours(0, 0, 0, 0) } : row;
}

/** What calls of plugins' tools cost, from the estimate written before the money is asked for to the sum of the answer. */
export function toolSpends(ledger: Pick<UsageLedger, "add" | "settle" | "unspend" | "flushed">, viewOf: (session: string) => Parameters<typeof infoOf>[0] | undefined, now: () => number = Date.now) {
  // Whose it is, as the call began: a chat that is private or was closed since is counted as it was then.
  const open = new Map<string, LedgerRowInput>();
  return async (session: string, callId: string, spend: { provider: string; model: string; usd?: number } | null, estimate: boolean): Promise<void> => {
    const before = open.get(callId);
    if (estimate) {
      if (spend === null) return;
      const row = toolSpendRow(viewOf(session), session, callId, spend, now());
      ledger.add([{ ...row, estimate: true }]);
      open.set(callId, row);
      while (open.size > OPEN_SPENDS_MAX) open.delete(open.keys().next().value!);
      await ledger.flushed();
      return;
    }
    open.delete(callId);
    if (spend === null) { if (before !== undefined) ledger.unspend(before); return; }
    if (before === undefined) { ledger.add([toolSpendRow(viewOf(session), session, callId, spend, now())]); return; }
    const { costUsd: _c, ...whose } = before;
    ledger.settle({ ...whose, provider: `plugin:${spend.provider}`, model: spend.model, ...(spend.usd === undefined ? {} : { costUsd: spend.usd }) });
  };
}
/** The most calls whose answer is still waited for; an older one keeps its estimate. */
const OPEN_SPENDS_MAX = 1_000;

/** A session the catch-up hasn't finished. */
interface Behind {
  info: SessionInfo;
  /** It had ended when the catch-up began, and nothing was recorded in it since. */
  ended: boolean;
  /** The last record read; absent until its cursor was looked at. */
  after?: number;
}

type Cursor = LedgerCursor & { session: string };

/** What one record adds to the ledger: its rows, and its session's cursor at a turn's end. */
interface Found {
  record: SessionRecord;
  rows: LedgerRowInput[];
  cursor?: Cursor;
}

export class MossUsageCounter {
  readonly #ledger: UsageLedger;
  readonly #host: DurableSessionHost;
  readonly #price: Pricer | undefined;
  readonly #inPlan: InPlan | undefined;
  readonly #onChange: ((since: number) => void) | undefined;
  readonly #warn: (message: string) => void;
  /** Sessions whose current turn has its own `turn_usage` events. */
  readonly #turnHasUsage = new Set<string>();
  /** What a bot gave itself to do, by session and place in the log, and the sessions whose current turn is one of those. */
  readonly #ownInputs = new Set<string>();
  readonly #ownTurn = new Set<string>();
  /** The sessions the catch-up has still to finish, in its order. */
  readonly #behind = new Map<string, Behind>();
  #off: Unsubscribe | undefined;

  constructor(opts: { ledger: UsageLedger; host: DurableSessionHost; price?: Pricer; inPlan?: InPlan; onChange?: (since: number) => void; warn?: (message: string) => void }) {
    this.#ledger = opts.ledger;
    this.#host = opts.host;
    this.#price = opts.price;
    this.#inPlan = opts.inPlan;
    this.#onChange = opts.onChange;
    this.#warn = opts.warn ?? (() => {});
  }

  /** Counts live from now on, and catches up every session's log. The first piece is done on return (all of it, for a short
   *  history); the promise settles once every log is caught up, or at `stop`. */
  start(): Promise<void> {
    if (this.#off) return Promise.resolve();
    for (const view of this.#host.list()) {
      this.#behind.set(view.id, {
        info: infoOf(view, this.#ledger.computer),
        ended: view.status === "stopped" || view.status === "failed",
      });
    }
    const off = this.#host.tap(({ record, view }) => {
      const behind = this.#behind.get(record.sessionId);
      if (behind !== undefined) { behind.ended = false; return; }
      this.#count(record, infoOf(view, this.#ledger.computer));
    }, { private: true });
    this.#off = off;
    this.#piece();
    return this.#behind.size === 0 ? Promise.resolve() : this.#catchUp(off);
  }

  stop(): void {
    this.#off?.();
    this.#off = undefined;
    this.#behind.clear();
  }

  /** The pieces after the first, the loop running between them; over when `stop` ended this start. */
  async #catchUp(off: Unsubscribe): Promise<void> {
    while (this.#behind.size > 0) {
      await new Promise<void>((next) => setImmediate(next));
      if (this.#off !== off) return;
      this.#piece();
    }
  }

  /** One piece: reads from the logs that are behind, writes what they add at once, and takes off the list the sessions read to
   *  their end. Nothing else runs in between, so no record falls between the catch-up and the live count. */
  #piece(): void {
    const began = performance.now();
    const found: Found[] = [];
    const done: string[] = [];
    let read = 0;
    for (const [id, behind] of this.#behind) {
      try {
        behind.after ??= this.#readFrom(id, behind);
        while (behind.after < this.#host.length(id) - 1 && read < CATCH_UP_PIECE && performance.now() - began < CATCH_UP_MS) {
          const page = this.#host.history(id, { afterSeq: behind.after, limit: CATCH_UP_PAGE });
          if (page.length === 0) throw new Error("its log ends before its length");
          for (const record of page) {
            const adds = this.#read(record, behind.info);
            if (adds.rows.length > 0 || adds.cursor !== undefined) found.push(adds);
          }
          behind.after += page.length;
          read += page.length;
        }
        if (behind.after >= this.#host.length(id) - 1) done.push(id);
      } catch (err) {
        this.#warn(`usage for session ${id} wasn't caught up: ${err instanceof Error ? err.message : String(err)}`);
        done.push(id);
      }
      if (read >= CATCH_UP_PIECE || performance.now() - began >= CATCH_UP_MS) break;
    }
    if (found.length > 0) this.#write(found);
    for (const id of done) this.#behind.delete(id);
  }

  /** The record a session's catch-up starts after. */
  #readFrom(id: string, behind: Behind): number {
    const cursor = this.#ledger.cursor(id);
    const length = this.#host.length(id);
    if (cursor === undefined) return -1;
    // An ended session counted up to a turn's end has nothing left to count, and its log needn't be read.
    if (behind.ended) return length - 1;
    // The cursor rests on a turn's end, by its seq and its time. Anything else there means the log was cut back
    // (a repair) and written again: it is counted again from the start, and the dedupe keys, which hold each
    // record's time, keep what was counted already from counting twice.
    const at = cursor.seq < length ? this.#host.history(id, { afterSeq: cursor.seq - 1, limit: 1 })[0] : undefined;
    return at?.type === "turn_ended" && at.ts === cursor.ts ? cursor.seq : -1;
  }

  /** What a piece found, in one transaction; if the ledger refuses it, a record at a time, so one bad record costs only itself. */
  #write(found: readonly Found[]): void {
    try {
      const cursors = new Map(found.flatMap(({ cursor }) => (cursor === undefined ? [] : [[cursor.session, cursor] as const])));
      this.#changed(this.#ledger.add(found.flatMap((f) => f.rows), ...cursors.values()));
    } catch {
      for (const adds of found) this.#add(adds);
    }
  }

  #add({ record, rows, cursor }: Found): void {
    try {
      if (rows.length === 0 && cursor === undefined) return;
      this.#changed(this.#ledger.add(rows, ...(cursor === undefined ? [] : [cursor])));
    } catch (err) {
      this.#warn(`usage for session ${record.sessionId} (record ${record.seq}) wasn't counted: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  #changed(added: { at: number }[]): void {
    if (added.length > 0) this.#onChange?.(added.reduce((min, r) => Math.min(min, r.at), Infinity));
  }

  /** What a record adds to the ledger. */
  #read(record: SessionRecord, info: SessionInfo): Found {
    // A copy from the computer that ran the turn (sessions' `ingest`) is counted there; only the cursor moves here.
    const rows = isCopiedRecord(record) ? [] : this.#rowsFor(record, info);
    // Of a private chat neither its session nor the time of day is written, and no cursor: it isn't there to be caught up.
    if (info.private === true) return { record, rows: rows.map((r) => ({ ...r, dedupe: `${PRIVATE_CHATS_USAGE}:${randomUUID()}`, session: PRIVATE_CHATS_USAGE, at: new Date(r.at).setHours(0, 0, 0, 0) })) };
    // The cursor moves at a turn's end, so a catch-up never starts inside a turn.
    return record.type === "turn_ended" ? { record, rows, cursor: { session: record.sessionId, seq: record.seq, ts: record.ts } } : { record, rows };
  }

  #count(record: SessionRecord, info: SessionInfo): void {
    this.#add(this.#read(record, info));
  }

  #rowsFor(record: SessionRecord, info: SessionInfo): LedgerRowInput[] {
    const base = { source: "moss" as const, at: record.ts, session: record.sessionId, ...(info.bot === undefined ? {} : { bot: info.bot }), ...(info.own === true || this.#ownTurn.has(record.sessionId) ? { kind: "own" as const } : {}) };
    if (record.type === "input") {
      if (record.input.from === "routine" && record.input.own !== undefined) this.#ownInputs.add(`${record.sessionId}:${record.requeues ?? record.seq}`);
      return [];
    }
    if (record.type === "turn_started") {
      this.#turnHasUsage.delete(record.sessionId);
      const { takes, inputSeq } = record as { takes?: unknown; inputSeq?: unknown };
      const mine = (Array.isArray(takes) && takes.length > 0 ? takes : [inputSeq]).every((s) => this.#ownInputs.delete(`${record.sessionId}:${String(s)}`));
      if (mine) this.#ownTurn.add(record.sessionId); else this.#ownTurn.delete(record.sessionId);
      return [];
    }
    if (record.type === "driver" && isTurnUsage(record.event)) {
      this.#turnHasUsage.add(record.sessionId);
      const e = record.event;
      const model = e.model ?? info.model;
      return [this.#priced({
        ...base, dedupe: `${record.sessionId}:${record.seq}:${record.ts}`,
        ...(model === undefined ? {} : { model }),
        ...((e.provider ?? providerOf(model)) === undefined ? {} : { provider: e.provider ?? providerOf(model)! }),
        inputTokens: e.inputTokens, outputTokens: e.outputTokens,
        ...(e.cacheReadTokens === undefined ? {} : { cacheReadTokens: e.cacheReadTokens }),
        ...(e.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: e.cacheWriteTokens }),
        ...(e.costUsd === undefined ? {} : { costUsd: e.costUsd }),
        ...(e.reportedUsd === undefined ? {} : { reportedUsd: e.reportedUsd }),
      }, info)];
    }
    if (record.type === "turn_ended") {
      const had = this.#turnHasUsage.has(record.sessionId);
      this.#turnHasUsage.delete(record.sessionId);
      const usage = record.end.usage;
      if (had || usage === undefined || (usage.inputTokens === 0 && usage.outputTokens === 0)) return [];
      if (!isCount(usage.inputTokens) || !isCount(usage.outputTokens)) return [];
      return [this.#priced({
        ...base, dedupe: `${record.sessionId}:${record.seq}:${record.ts}`,
        ...(info.model === undefined ? {} : { model: info.model }),
        ...(providerOf(info.model) === undefined ? {} : { provider: providerOf(info.model)! }),
        inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
      }, info)];
    }
    return [];
  }

  #priced(row: LedgerRowInput, info: SessionInfo): LedgerRowInput {
    if (row.costUsd !== undefined) return row;
    const cost = row.model === undefined ? undefined : this.#price?.({
      ...(row.provider === undefined ? {} : { provider: row.provider }),
      model: row.model, inputTokens: row.inputTokens, outputTokens: row.outputTokens,
      cacheReadTokens: row.cacheReadTokens ?? 0, cacheWriteTokens: row.cacheWriteTokens ?? 0,
    });
    if (cost !== undefined) return { ...row, costUsd: cost };
    return this.#inPlan?.({ ...(row.provider === undefined ? {} : { provider: row.provider }), ...(info.backend === undefined ? {} : { backend: info.backend }) }) === true ? { ...row, inPlan: true } : row;
  }
}
