// What one account used, by day: amounts only. The object is found by a hash of the account's id and doesn't hold the id itself; nothing here says what
// was asked or answered.
//
// Everything between a check and its write runs without a pause, so requests at the same moment are counted one after the other. A request sets its worst
// case aside when it begins and is settled with what it used. One that is never settled (a Worker that ended) counts as what was set aside once it can't
// be running any more.
import { DurableObject } from "cloudflare:workers";

import { keepDays, type Env } from "./env";
import { dayOf } from "./money";

export interface AccountLimits {
  /** What this account may use today, and how much more a turn that is in the middle of its tools may. */
  share: number;
  grace: number;
  perMinute: number;
  atOnce: number;
  /** After this long a request can't be running any more. */
  lostMs: number;
}
export type Begun =
  | { ok: true }
  | { ok: false; why: "used" }
  | { ok: false; why: "busy"; retrySeconds: number }
  | { ok: false; why: "deleted" };

/** What one answer cost. `measured`: the upstream said what it read. Otherwise the input is reckoned at full price, and an account whose earlier answers show how much of
 *  its input is usually read already is counted at that. */
export interface Spent { measured: boolean; inputTokens: number; inputCost: number; outputCost: number }

/** After the account is deleted, how long the mark that refuses its last tokens is kept (as the push service's). */
export const ERASED_KEEP_MS = 24 * 3600_000 + 10 * 60_000;
const DAY = 86_400_000;

export class AccountUseDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.migrate();
  }

  private migrate(): void {
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID");
    if (this.sql.exec("SELECT 1 AS x FROM meta WHERE k = 'schema'").toArray().length > 0) return;
    // Frozen at the first deploy: any later change needs a new schema version and a step that migrates to it.
    this.sql.exec(`
      CREATE TABLE days (day TEXT PRIMARY KEY, spent INTEGER NOT NULL, requests INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE holds (id TEXT PRIMARY KEY, day TEXT NOT NULL, amount INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE starts (at INTEGER NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '1');
    `);
  }

  private meta(k: string): string | undefined {
    return this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v;
  }
  private spent(day: string): number | undefined {
    return this.sql.exec<{ spent: number }>("SELECT spent FROM days WHERE day = ?", day).toArray()[0]?.spent;
  }
  /** `answered`: 1 for an answer, 0 for a request nobody heard the end of, whose person everybody's count doesn't know of either. */
  private add(day: string, amount: number, answered: 0 | 1): void {
    this.sql.exec("INSERT INTO days (day, spent, requests) VALUES (?, ?, ?) ON CONFLICT (day) DO UPDATE SET spent = spent + excluded.spent, requests = requests + excluded.requests", day, amount, answered);
  }
  private endLost(now: number, lostMs: number): void {
    for (const h of this.sql.exec<{ id: string; day: string; amount: number }>("SELECT id, day, amount FROM holds WHERE at <= ?", now - lostMs).toArray()) {
      this.sql.exec("DELETE FROM holds WHERE id = ?", h.id);
      this.add(h.day, h.amount, 0);
    }
  }

  async begin(id: string, amount: number, midTurn: boolean, l: AccountLimits, now: number): Promise<Begun> {
    if (this.meta("erased") !== undefined) return { ok: false, why: "deleted" };
    this.endLost(now, l.lostMs);
    const day = dayOf(now), used = this.spent(day);
    const limit = l.share + (midTurn ? l.grace : 0);
    if ((used ?? 0) >= limit) return { ok: false, why: "used" };
    const held = this.sql.exec<{ n: number; sum: number | null }>("SELECT COUNT(*) AS n, SUM(amount) AS sum FROM holds").one();
    if (held.n >= l.atOnce) return { ok: false, why: "busy", retrySeconds: 2 };
    // What runs now may use up the day: whether anything is left is known when it is done.
    if (held.n > 0 && (used ?? 0) + (held.sum ?? 0) >= limit) return { ok: false, why: "busy", retrySeconds: 3 };
    this.sql.exec("DELETE FROM starts WHERE at <= ?", now - 60_000);
    const starts = this.sql.exec<{ n: number; oldest: number | null }>("SELECT COUNT(*) AS n, MIN(at) AS oldest FROM starts").one();
    if (starts.n >= l.perMinute) return { ok: false, why: "busy", retrySeconds: Math.max(1, Math.ceil(((starts.oldest ?? now) + 60_000 - now) / 1000)) };
    this.sql.exec("INSERT INTO starts (at) VALUES (?)", now);
    this.sql.exec("INSERT INTO holds (id, day, amount, at) VALUES (?, ?, ?, ?)", id, day, amount, now);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + DAY);
    return { ok: true };
  }

  /** What a request used, once; null where it cost nothing (the upstream refused it). One already ended, or of an account that was deleted meanwhile, writes nothing.
   *  True for the account's first answer of the day, by which everybody's count knows how many people came. */
  async settle(id: string, spent: Spent | null): Promise<boolean> {
    const hold = this.sql.exec<{ day: string }>("SELECT day FROM holds WHERE id = ?", id).toArray()[0];
    if (hold === undefined) return false;
    this.sql.exec("DELETE FROM holds WHERE id = ?", id);
    if (spent === null) return false;
    let input = spent.inputCost;
    if (spent.measured) {
      if (spent.inputTokens > 0) this.sql.exec("INSERT INTO meta (k, v) VALUES ('rate', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", String(spent.inputCost / spent.inputTokens));
    } else {
      const rate = Number(this.meta("rate"));
      if (Number.isFinite(rate) && rate >= 0) input = Math.min(input, Math.ceil(spent.inputTokens * rate));
    }
    const first = (this.sql.exec<{ requests: number }>("SELECT requests FROM days WHERE day = ?", hold.day).toArray()[0]?.requests ?? 0) === 0;
    this.add(hold.day, input + spent.outputCost, 1);
    return first;
  }

  /** What was used today; null for an account that was deleted. */
  async today(now: number, lostMs: number): Promise<number | null> {
    if (this.meta("erased") !== undefined) return null;
    this.endLost(now, lostMs);
    return this.spent(dayOf(now)) ?? 0;
  }

  /** The account's deletion (the account service's erase token alone): every amount goes, and a mark refuses the account's last tokens until they have ended. */
  async erase(now: number): Promise<void> {
    if (this.meta("erased") !== undefined) return;
    for (const table of ["days", "holds", "starts"]) this.sql.exec(`DELETE FROM ${table}`);
    this.sql.exec("DELETE FROM meta WHERE k = 'rate'");
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('erased', ?)", String(now));
    await this.ctx.storage.setAlarm(now + ERASED_KEEP_MS);
  }

  /** Once a day: days older than they are kept go, and an account with nothing left is forgotten whole. */
  override async alarm(): Promise<void> {
    const now = Date.now(), erased = this.meta("erased");
    if (erased !== undefined && now < Number(erased) + ERASED_KEEP_MS) return void (await this.ctx.storage.setAlarm(Number(erased) + ERASED_KEEP_MS));
    if (erased === undefined) {
      this.endLost(now, DAY);
      this.sql.exec("DELETE FROM days WHERE day <= ?", dayOf(now - keepDays(this.env) * DAY));
      if (this.sql.exec("SELECT 1 AS x FROM days UNION ALL SELECT 1 FROM holds LIMIT 1").toArray().length > 0) return void (await this.ctx.storage.setAlarm(now + DAY));
    }
    await this.ctx.storage.deleteAll();
    this.migrate();
  }
}
