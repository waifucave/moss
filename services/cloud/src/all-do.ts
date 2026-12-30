// What everybody together used: the day's and the month's amounts, how many people came, and how the last answers were counted. No account is named here.
//
// A request begins only where its worst case as reckoned here still fits under the month's ceiling, so requests at the same moment never pass it together. The
// reckoning is by size (a token for three bytes, a picture at the most one can take), so a request can turn out dearer than what was set aside for it and the last ones of a
// month go a little over; the limit that no bill passes is the one at the upstream (README.md, step 1). The day's ceiling follows from what is left of the month (`dayCeiling`), so one busy day doesn't eat it.
import { DurableObject } from "cloudflare:workers";

import { keepDays, type Env } from "./env";
import { dayCeiling, dayOf, daysLeft, lengthOf, monthOf, nextDay, nextMonth, shareOf, type Usage } from "./money";

export interface AllLimits { month: number; /** The day of the calendar's month it begins on. */ monthStartsOn: number; daySpread: number; shareSpread: number; most: number; least: number; lostMs: number }
export interface Share { /** What one person may use today. */ share: number; /** Less than the whole allowance, because many are here. */ reduced: boolean }
export type Taken = ({ ok: true } & Share) | { ok: false; why: "month" | "day"; until: number } | { ok: false; why: "busy" };
/** One answer as it was counted: `measured` false where the upstream didn't say all of its usage. */
export interface Counted { usage: Usage; measured: boolean; whole: boolean }

export interface Overview {
  day: { spent: number; ceiling: number; people: number; requests: number };
  month: { spent: number; ceiling: number };
  held: number;
  share: Share;
  last: { at: number; input: number; cached: number; written: number; output: number; measured: boolean; whole: boolean }[];
  trouble?: Trouble;
}
/** What the upstream refused last. `why`: "amount" where its own amount for this service is used up. */
export interface Trouble { at: number; status: number; why?: "amount" }

const DAY = 86_400_000;
const LAST = 50;
/** The days a month can have, and one more for the hour the alarm runs at. */
const MONTH_AT_MOST = 32;

export class AllUseDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID");
    if (this.sql.exec("SELECT 1 AS x FROM meta WHERE k = 'schema'").toArray().length > 0) return;
    // Frozen at the first deploy: any later change needs a new schema version and a step that migrates to it.
    this.sql.exec(`
      CREATE TABLE days (day TEXT PRIMARY KEY, spent INTEGER NOT NULL, people INTEGER NOT NULL, requests INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE holds (id TEXT PRIMARY KEY, day TEXT NOT NULL, amount INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE last (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, input INTEGER NOT NULL, cached INTEGER NOT NULL, written INTEGER NOT NULL, output INTEGER NOT NULL, measured INTEGER NOT NULL, whole INTEGER NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '1');
    `);
  }

  private day(day: string): { spent: number; people: number; requests: number } {
    return this.sql.exec<{ spent: number; people: number; requests: number }>("SELECT spent, people, requests FROM days WHERE day = ?", day).toArray()[0] ?? { spent: 0, people: 0, requests: 0 };
  }
  private add(day: string, amount: number, person: boolean): void {
    this.sql.exec("INSERT INTO days (day, spent, people, requests) VALUES (?, ?, ?, 1) ON CONFLICT (day) DO UPDATE SET spent = spent + excluded.spent, people = people + excluded.people, requests = requests + 1", day, amount, person ? 1 : 0);
  }
  private now(l: AllLimits, now: number): { day: string; today: ReturnType<AllUseDO["day"]>; month: number; ceiling: number; held: number; share: Share } {
    for (const h of this.sql.exec<{ id: string; day: string; amount: number }>("SELECT id, day, amount FROM holds WHERE at <= ?", now - l.lostMs).toArray()) {
      this.sql.exec("DELETE FROM holds WHERE id = ?", h.id);
      this.add(h.day, h.amount, false);
    }
    const day = dayOf(now), today = this.day(day);
    const month = this.sql.exec<{ sum: number | null }>("SELECT SUM(spent) AS sum FROM days WHERE day >= ?", monthOf(now, l.monthStartsOn)).one().sum ?? 0;
    const held = this.sql.exec<{ sum: number | null }>("SELECT SUM(amount) AS sum FROM holds").one().sum ?? 0;
    const ceiling = dayCeiling(l.month - (month - today.spent), daysLeft(now, l.monthStartsOn), l.daySpread);
    // Yesterday's people too: the first of a day don't take what those who come later will want.
    const people = Math.max(today.people, this.day(dayOf(now - DAY)).people);
    const share = shareOf({ ceiling, people, spread: l.shareSpread, most: l.most, least: l.least });
    return { day, today, month, ceiling, held, share: { share, reduced: share < l.most } };
  }

  async take(id: string, amount: number, l: AllLimits, now: number): Promise<Taken> {
    const n = this.now(l, now);
    for (const [why, spent, ceiling, until] of [["month", n.month, l.month, nextMonth(now, l.monthStartsOn)], ["day", n.today.spent, n.ceiling, nextDay(now)]] as const) {
      if (spent + amount > ceiling) return { ok: false, why, until };
      // What is set aside for others may turn out less: worth asking again in a moment.
      if (spent + n.held + amount > ceiling) return { ok: false, why: "busy" };
    }
    this.sql.exec("INSERT INTO holds (id, day, amount, at) VALUES (?, ?, ?, ?)", id, n.day, amount, now);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + DAY);
    return { ok: true, ...n.share };
  }

  /** Nothing was used: refused here or at the upstream (`trouble`, its status). */
  async release(id: string, trouble?: Trouble): Promise<void> {
    this.sql.exec("DELETE FROM holds WHERE id = ?", id);
    if (trouble !== undefined) this.sql.exec("INSERT INTO meta (k, v) VALUES ('trouble', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", JSON.stringify(trouble));
  }

  async settle(id: string, amount: number, person: boolean, c: Counted, now: number): Promise<void> {
    const hold = this.sql.exec<{ day: string }>("SELECT day FROM holds WHERE id = ?", id).toArray()[0];
    if (hold === undefined) return;
    this.sql.exec("DELETE FROM holds WHERE id = ?", id);
    this.add(hold.day, amount, person);
    this.sql.exec("INSERT INTO last (at, input, cached, written, output, measured, whole) VALUES (?, ?, ?, ?, ?, ?, ?)", now, lengthOf(c.usage), c.usage.cached, c.usage.write + c.usage.writeHour, c.usage.output, c.measured ? 1 : 0, c.whole ? 1 : 0);
    this.sql.exec("DELETE FROM last WHERE n <= (SELECT MAX(n) FROM last) - ?", LAST);
  }

  async share(l: AllLimits, now: number): Promise<Share & { month: number }> {
    const n = this.now(l, now);
    return { ...n.share, month: n.month };
  }

  async overview(l: AllLimits, now: number): Promise<Overview> {
    const n = this.now(l, now);
    const trouble = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'trouble'").toArray()[0]?.v;
    return {
      day: { ...n.today, ceiling: n.ceiling }, month: { spent: n.month, ceiling: l.month }, held: n.held, share: n.share,
      last: this.sql.exec<{ at: number; input: number; cached: number; written: number; output: number; measured: number; whole: number }>("SELECT at, input, cached, written, output, measured, whole FROM last ORDER BY n DESC").toArray().map((r) => ({ ...r, measured: r.measured === 1, whole: r.whole === 1 })),
      ...(trouble === undefined ? {} : { trouble: JSON.parse(trouble) as Trouble }),
    };
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    // Never a day of the month that still runs, whatever KEEP_DAYS says: the month's ceiling is the sum of them.
    this.sql.exec("DELETE FROM days WHERE day <= ?", dayOf(now - Math.max(keepDays(this.env), MONTH_AT_MOST) * DAY));
    if (this.sql.exec("SELECT 1 AS x FROM days UNION ALL SELECT 1 FROM holds LIMIT 1").toArray().length > 0) await this.ctx.storage.setAlarm(now + DAY);
  }
}
