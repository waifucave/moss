// MOSS's own usage rows (spec §12 "Usage tracking", §5.8 "the usage counting of MOSS's own turns"): one row per
// model per turn, append-only, tagged with the bot and the session, so usage counts per bot and per session. Owner:
// lane D.
//
// `<home>/usage/moss.db`, beside the inherited `usage.db` (whose readers of Codex, Claude Code, OpenCode and
// Antigravity carry over, §12), with a schema of its own (`PRAGMA user_version`). A row's wire id is
// `<computer>:<database>:<n>`, where `<database>` is minted when the file is made, so rows synced from several
// computers never clash, nor do a computer's rows from before and after its ledger was made again (protocol
// `UsageRow`). Each row has a dedupe key (`<session>:<seq>…`), so counting the same turn twice, after a crash or a
// catch-up, adds nothing. `cursors` holds how far the counter has read each session's log. Days are the user's: a
// `day` summary groups by the date in the ledger's time zone (this computer's, unless given).
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PRIVATE_CHATS_USAGE, type UsageRow, type UsageSource } from "@waifucave/moss-protocol";
import { ownDay } from "@waifucave/moss-protocol/own-day";
import { ContractError } from "../contracts/common";
import { median, type AnswerSpeed } from "./answer-speed";
import { toolName, type CountTool } from "./tool-calls";

export const LEDGER_SCHEMA_VERSION = 1;
export const ROWS_PAGE_DEFAULT = 1_000;
export const ROWS_PAGE_MAX = 10_000;
/** How fast a model answers is told from the last weeks, and from its latest answers where there were very many. Older ones are deleted. */
const DAY_MS = 86_400_000;
export const SPEED_DAYS = 28;
export const SPEED_ANSWERS = 1_000;

export function mossUsageDbPath(home: string): string {
  return join(home, "usage", "moss.db");
}

/** Local metadata only. Never a usage row, watch event or RPC. Doctor also works with no daemon. */
export function toolCallsDoctorLine(home: string): string {
  const label = "Local tool calls (calls/invalid input)";
  let db: Database | undefined;
  try {
    db = new Database(mossUsageDbPath(home), { readonly: true });
    const counts = db.query(`SELECT substr(c.key, 12) AS name, CAST(c.value AS INTEGER) AS calls,
      CAST(COALESCE(i.value, 0) AS INTEGER) AS invalid FROM meta c
      LEFT JOIN meta i ON i.key = 'tool.invalid.' || substr(c.key, 12)
      WHERE c.key GLOB 'tool.calls.*' ORDER BY invalid DESC, calls DESC, name`).all() as { name: string; calls: number; invalid: number }[];
    const words = counts.filter(r => toolName(r.name) === r.name && isCount(r.calls) && isCount(r.invalid))
      .map(r => `${r.name} ${r.calls}/${r.invalid}`);
    return `${label}: ${words.join(", ") || "none recorded"}`;
  } catch {
    return `${label}: unavailable`;
  } finally { db?.close(); }
}

export interface LedgerRowInput {
  /** Never counted twice: the session and the log record (and the model's place in the turn). */
  dedupe: string;
  source: UsageSource;
  at: number;
  provider?: string;
  model?: string;
  bot?: string;
  session?: string;
  /** `own`: a bot's turn nobody asked for (bots/own-work.ts). */
  kind?: "own";
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  /** The sum is what a plugin expected before it spent, with no answer yet (`settle`). */
  estimate?: true;
  /** The part of `costUsd` that the provider itself reported; the rest was reckoned here. */
  reportedUsd?: number;
  /** It has no cost, because it comes with a plan the person has. */
  inPlan?: true;
}

/** The last record the counter read in a session's log: a turn's end, by its seq and its time. */
export interface LedgerCursor {
  seq: number;
  ts: number;
}

export type UsageGroupBy = "source" | "model" | "bot" | "computer" | "day" | "session" | "kind";

export interface UsageTotals {
  rows: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The sum of the rows that carry a price; absent when none does. */
  costUsd?: number;
}

/** How fast a model usually answers the bots here: the medians of the last weeks, and how many answers they rest on. */
export interface UsualSpeed {
  tokensPerSecond?: number;
  firstWordMs?: number;
  answers: number;
}

export interface RowsQuery {
  since: number;
  until?: number;
  computer?: string;
  source?: UsageSource;
  bot?: string;
  session?: string;
  cursor?: string;
  limit?: number;
}

interface DbRow {
  n: number;
  id: string;
  computer: string;
  source: string;
  at: number;
  provider: string | null;
  model: string | null;
  bot: string | null;
  session: string | null;
  kind: string | null;
  input: number;
  output: number;
  cache_read: number | null;
  cache_write: number | null;
  cost_usd: number | null;
  estimate: number | null;
  reported_usd: number | null;
  in_plan: number | null;
}

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function encodeCursor(at: number, n: number): string {
  return Buffer.from(JSON.stringify([at, n])).toString("base64url");
}

function decodeCursor(cursor: string): { at: number; n: number } {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(v) && v.length === 2 && isCount(v[0]) && isCount(v[1])) return { at: v[0], n: v[1] };
  } catch {
    // falls through
  }
  throw new ContractError("invalid", "not a usage cursor");
}

// Free calls beside an unpriced one do not mean the whole period was free.
const KNOWN_COST = "CASE WHEN SUM(cost_usd) = 0 AND COUNT(cost_usd) < COUNT(*) THEN NULL ELSE SUM(cost_usd) END";
const READ_ANEW = "SUM(input) + COALESCE(SUM(cache_write), 0)";

export class UsageLedger {
  readonly computer: string;
  /** This file's own id, part of every row's id. */
  readonly database: string;
  readonly #db: Database;
  readonly #wal: string;
  #flushing: Promise<void> | undefined;
  #again = false;
  readonly #timeZone: string | undefined;
  readonly #now: () => number;
  /** Who hears that rows were added (`watch`), with the earliest `at` among them. */
  readonly #watchers = new Set<(since: number) => void>();

  constructor(opts: { path: string; computer: string; timeZone?: string; now?: () => number }) {
    this.computer = opts.computer;
    this.#timeZone = opts.timeZone;
    this.#now = opts.now ?? Date.now;
    mkdirSync(dirname(opts.path), { recursive: true });
    this.#db = new Database(opts.path, { create: true });
    this.#db.exec("PRAGMA journal_mode = WAL");
    this.#db.exec("PRAGMA busy_timeout = 5000");
    // A commit waits for no drive (a slow one held the engine for seconds at a turn's end): what it wrote is flushed right after, beside the
    // main thread (`#flushSoon`). A power cut between the two takes a turn's rows and its cursor together, and it is counted again from its log.
    this.#db.exec("PRAGMA synchronous = NORMAL");
    this.#wal = `${opts.path}-wal`;
    const version = (this.#db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > LEDGER_SCHEMA_VERSION) throw new Error(`the usage ledger at ${opts.path} is from a newer MOSS (schema ${version})`);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS rows (
        n INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        dedupe TEXT NOT NULL UNIQUE,
        computer TEXT NOT NULL,
        source TEXT NOT NULL,
        at INTEGER NOT NULL,
        provider TEXT, model TEXT, bot TEXT, session TEXT,
        input INTEGER NOT NULL, output INTEGER NOT NULL,
        cache_read INTEGER, cache_write INTEGER,
        cost_usd REAL
      );
      CREATE INDEX IF NOT EXISTS rows_at ON rows(at, n);
      CREATE INDEX IF NOT EXISTS rows_bot ON rows(bot, at);
      CREATE INDEX IF NOT EXISTS rows_session ON rows(session, at);
      CREATE TABLE IF NOT EXISTS cursors (session TEXT PRIMARY KEY, seq INTEGER NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS answers (n INTEGER PRIMARY KEY AUTOINCREMENT, day INTEGER NOT NULL, model TEXT NOT NULL, speed REAL, wait INTEGER);
      CREATE INDEX IF NOT EXISTS answers_day ON answers(day);
      CREATE INDEX IF NOT EXISTS answers_model ON answers(model, n);
      PRAGMA user_version = ${LEDGER_SCHEMA_VERSION};
    `);
    // (Added later, and by name: a MOSS from before it goes on reading and writing the file.)
    const columns = new Set((this.#db.query("PRAGMA table_info(rows)").all() as { name: string }[]).map((c) => c.name));
    if (!columns.has("kind")) this.#db.exec("ALTER TABLE rows ADD COLUMN kind TEXT");
    if (!columns.has("estimate")) this.#db.exec("ALTER TABLE rows ADD COLUMN estimate INTEGER");
    if (!columns.has("reported_usd")) this.#db.exec("ALTER TABLE rows ADD COLUMN reported_usd REAL");
    if (!columns.has("in_plan")) this.#db.exec("ALTER TABLE rows ADD COLUMN in_plan INTEGER");
    this.#db.query("INSERT OR IGNORE INTO meta (key, value) VALUES ('database', $v)").run({ $v: randomBytes(6).toString("hex") });
    this.database = (this.#db.query("SELECT value FROM meta WHERE key = 'database'").get() as { value: string }).value;
    this.#dropOldAnswers();
  }

  close(): void {
    this.#flushTools();
    this.#db.close();
  }

  // Batch bursts of calls into one WAL transaction. Diagnostic writes never stop a turn.
  readonly #toolDeltas = new Map<string, number>();
  readonly #answers: (AnswerSpeed & { day: number })[] = [];
  #toolTimer: ReturnType<typeof setTimeout> | undefined;
  readonly countTool: CountTool = (raw, field) => {
    const name = toolName(raw);
    if (!name) return;
    const key = `tool.${field}.${name}`;
    this.#toolDeltas.set(key, (this.#toolDeltas.get(key) ?? 0) + 1);
    this.#toolTimer ??= setTimeout(() => this.#flushTools(), 250).unref();
  };

  #flushTools(): void {
    clearTimeout(this.#toolTimer);
    this.#toolTimer = undefined;
    const answers = this.#answers.splice(0);
    if (!this.#toolDeltas.size && !answers.length) return;
    try {
      const add = this.#db.query("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = value + excluded.value");
      this.#db.transaction(() => {
        for (const [key, n] of this.#toolDeltas) add.run(key, n);
        const answer = this.#db.query("INSERT INTO answers (day, model, speed, wait) VALUES (?, ?, ?, ?)");
        for (const a of answers) answer.run(a.day, a.model, a.tokensPerSecond ?? null, a.firstWordMs ?? null);
        if (answers.length > 0) this.#dropOldAnswers(new Set(answers.map((a) => a.model)));
      })();
      this.#flushSoon();
    } catch { /* best effort, independent of the usage rows */ }
    this.#toolDeltas.clear();
  }

  /** What a turn's answers told of their models' speed, written with the next batch of tool counts. Kept with the day alone: no session, no bot, no time. */
  readonly answered = (answers: readonly AnswerSpeed[]): void => {
    const day = Math.floor(this.#now() / DAY_MS);
    this.#answers.push(...answers.map((a) => ({ ...a, day })));
    this.#toolTimer ??= setTimeout(() => this.#flushTools(), 250).unref();
  };

  /** Those older than the weeks that are told of; of each of `models` also those beyond the most that are kept. */
  #dropOldAnswers(models: Iterable<string> = []): void {
    this.#db.query("DELETE FROM answers WHERE day <= ?").run(Math.floor(this.#now() / DAY_MS) - SPEED_DAYS);
    for (const m of models) this.#db.query("DELETE FROM answers WHERE model = ?1 AND n <= (SELECT n FROM answers WHERE model = ?1 ORDER BY n DESC LIMIT 1 OFFSET ?2)").run(m, SPEED_ANSWERS);
  }

  /** Each model's usual speed and wait. */
  speeds(): Map<string, UsualSpeed> {
    this.#flushTools();
    const byModel = new Map<string, { speeds: number[]; waits: number[] }>();
    for (const r of this.#db.query("SELECT model, speed, wait FROM answers WHERE day > ?").all(Math.floor(this.#now() / DAY_MS) - SPEED_DAYS) as { model: string; speed: number | null; wait: number | null }[]) {
      const of = byModel.get(r.model) ?? { speeds: [], waits: [] };
      if (r.speed !== null) of.speeds.push(r.speed);
      if (r.wait !== null) of.waits.push(r.wait);
      byModel.set(r.model, of);
    }
    return new Map([...byModel].map(([model, { speeds, waits }]) => {
      const speed = median(speeds), wait = median(waits);
      // (An answer without a speed can still have a wait. The speed is the first thing told, so the count is its own where there is one.)
      return [model, { ...(speed === undefined ? {} : { tokensPerSecond: Math.max(0.1, Math.round(speed * 10) / 10) }), ...(wait === undefined ? {} : { firstWordMs: Math.round(wait) }), answers: speeds.length || waits.length }];
    }));
  }

  /** Resolves once the drive holds all that was added so far (or can't be asked). */
  async flushed(): Promise<void> {
    this.#flushTools();
    while (this.#flushing !== undefined) await this.#flushing;
  }

  /** The write-ahead file flushed to the drive. (Never the database's own: closing a second handle of that one would let go of SQLite's locks.) */
  #flushSoon(): void {
    if (this.#flushing !== undefined) { this.#again = true; return; }
    this.#flushing = (async () => {
      do {
        this.#again = false;
        try {
          const f = await open(this.#wal, "r+");
          try { await f.sync(); } finally { await f.close(); }
        } catch { /* closed meanwhile, or the drive refuses: the next start counts from the log what isn't here */ }
      } while (this.#again);
    })().finally(() => { this.#flushing = undefined; });
  }

  /** Adds rows, skipping any already counted, and moves the cursor of each session given, in one transaction. Returns the
   *  rows it added. */
  add(rows: readonly LedgerRowInput[], ...cursors: readonly (LedgerCursor & { session: string })[]): UsageRow[] {
    const insert = this.#db.query(`INSERT OR IGNORE INTO rows (id, dedupe, computer, source, at, provider, model, bot, session, kind, input, output, cache_read, cache_write, cost_usd, estimate, reported_usd, in_plan)
      VALUES ($id, $dedupe, $computer, $source, $at, $provider, $model, $bot, $session, $kind, $input, $output, $cacheRead, $cacheWrite, $cost, $estimate, $reported, $inPlan)`);
    const rename = this.#db.query("UPDATE rows SET id = $id WHERE n = $n");
    const added: UsageRow[] = [];
    this.#db.transaction(() => {
      for (const r of rows) {
        if (![r.inputTokens, r.outputTokens, r.cacheReadTokens ?? 0, r.cacheWriteTokens ?? 0].every(isCount)) throw new ContractError("invalid", `usage row ${r.dedupe}: token counts are whole numbers`);
        if (r.costUsd !== undefined && !(Number.isFinite(r.costUsd) && r.costUsd >= 0)) throw new ContractError("invalid", `usage row ${r.dedupe}: a cost is a non-negative number`);
        if (r.reportedUsd !== undefined && !(r.reportedUsd >= 0 && r.reportedUsd <= (r.costUsd ?? -1))) throw new ContractError("invalid", `usage row ${r.dedupe}: what was reported is a part of the cost`);
        const res = insert.run({
          $id: `pending:${r.dedupe}`, $dedupe: r.dedupe, $computer: this.computer, $source: r.source, $at: r.at,
          $provider: r.provider ?? null, $model: r.model ?? null, $bot: r.bot ?? null, $session: r.session ?? null, $kind: r.kind ?? null,
          $input: r.inputTokens, $output: r.outputTokens, $cacheRead: r.cacheReadTokens ?? null, $cacheWrite: r.cacheWriteTokens ?? null,
          $cost: r.costUsd ?? null, $estimate: r.estimate === true ? 1 : null, $reported: r.reportedUsd ?? null, $inPlan: r.inPlan === true && r.costUsd === undefined ? 1 : null,
        });
        if (res.changes === 0) continue;
        const n = Number(res.lastInsertRowid);
        const id = `${this.computer}:${this.database}:${n}`;
        rename.run({ $id: id, $n: n });
        added.push(toWire({
          n, id, computer: this.computer, source: r.source, at: r.at, provider: r.provider ?? null, model: r.model ?? null,
          bot: r.bot ?? null, session: r.session ?? null, kind: r.kind ?? null, input: r.inputTokens, output: r.outputTokens,
          cache_read: r.cacheReadTokens ?? null, cache_write: r.cacheWriteTokens ?? null, cost_usd: r.costUsd ?? null, estimate: r.estimate === true ? 1 : null, reported_usd: r.reportedUsd ?? null, in_plan: r.inPlan === true && r.costUsd === undefined ? 1 : null,
        }));
      }
      for (const cursor of cursors) {
        this.#db.query("INSERT INTO cursors (session, seq, ts) VALUES ($s, $q, $t) ON CONFLICT(session) DO UPDATE SET seq = excluded.seq, ts = excluded.ts").run({ $s: cursor.session, $q: cursor.seq, $t: cursor.ts });
      }
    })();
    this.#flushSoon();
    if (added.length > 0) this.#tell(added.reduce((min, r) => Math.min(min, r.at), Infinity));
    return added;
  }

  #tell(since: number): void {
    for (const fn of [...this.#watchers]) {
      try { fn(since); } catch { /* a watcher's failure is its own */ }
    }
  }

  /** Puts what a charge came to in the place of its estimate; one that wasn't there is added. */
  settle(row: LedgerRowInput): void {
    if (row.costUsd !== undefined && !(Number.isFinite(row.costUsd) && row.costUsd >= 0)) throw new ContractError("invalid", `usage row ${row.dedupe}: a cost is a non-negative number`);
    const { estimate: _e, ...sure } = row;
    const res = this.#db.query("UPDATE rows SET provider = $provider, model = $model, cost_usd = $cost, reported_usd = $reported, estimate = NULL WHERE dedupe = $dedupe AND estimate = 1")
      .run({ $provider: row.provider ?? null, $model: row.model ?? null, $cost: row.costUsd ?? null, $reported: row.reportedUsd ?? null, $dedupe: row.dedupe });
    if (res.changes === 0) return void this.add([sure]);
    this.#flushSoon();
    this.#tell(row.at);
  }

  /** Takes an estimate out again: nothing was billed. */
  unspend(row: Pick<LedgerRowInput, "dedupe" | "at">): void {
    if (this.#db.query("DELETE FROM rows WHERE dedupe = $dedupe AND estimate = 1").run({ $dedupe: row.dedupe }).changes === 0) return;
    this.#flushSoon();
    this.#tell(row.at);
  }

  /** Hears each time rows are added: the earliest time among them (a reader reads again from there). */
  watch(fn: (since: number) => void): () => void {
    this.#watchers.add(fn);
    return () => { this.#watchers.delete(fn); };
  }

  /** How far the counter has read a session's log: the turn's end it counted last (its seq and time), if any. */
  cursor(session: string): LedgerCursor | undefined {
    const row = this.#db.query("SELECT seq, ts FROM cursors WHERE session = $s").get({ $s: session }) as LedgerCursor | null;
    return row ?? undefined;
  }

  /** Rows from `since`, oldest first, a page at a time (`usage.rows`). */
  rows(q: RowsQuery): { rows: UsageRow[]; next?: string } {
    const limit = Math.min(Math.max(1, q.limit ?? ROWS_PAGE_DEFAULT), ROWS_PAGE_MAX);
    const where = ["at >= $since"];
    const params: Record<string, string | number> = { $since: q.since, $limit: limit + 1 };
    if (q.until !== undefined) (where.push("at < $until"), (params.$until = q.until));
    if (q.computer !== undefined) (where.push("computer = $computer"), (params.$computer = q.computer));
    if (q.source !== undefined) (where.push("source = $source"), (params.$source = q.source));
    if (q.bot !== undefined) (where.push("bot = $bot"), (params.$bot = q.bot));
    if (q.session !== undefined) (where.push("session = $session"), (params.$session = q.session));
    if (q.cursor !== undefined) {
      const c = decodeCursor(q.cursor);
      where.push("(at > $cAt OR (at = $cAt AND n > $cN))");
      params.$cAt = c.at;
      params.$cN = c.n;
    }
    const found = this.#db.query(`SELECT * FROM rows WHERE ${where.join(" AND ")} ORDER BY at, n LIMIT $limit`).all(params) as DbRow[];
    const page = found.slice(0, limit);
    const last = page.at(-1);
    return { rows: page.map(toWire), ...(found.length > limit && last ? { next: encodeCursor(last.at, last.n) } : {}) };
  }

  /** Totals over `[from, to)`, grouped (`usage.summary`). A group's input is what a model read for the first time, kept in its cache or not:
   *  a written token is paid for as input is, and dearer. What it read again from the cache is not counted (`rows` has each apart). `day` is the date in `timeZone`, else in the ledger's own zone.
   *  By model, each also has its usual speed, which is of the last weeks and of every bot, whatever the period. */
  summary(q: { from: number; to: number; groupBy: UsageGroupBy; bot?: string; session?: string; timeZone?: string }): { key: string; inputTokens: number; outputTokens: number; costUsd?: number; reportedUsd?: number; inPlan?: true; speed?: UsualSpeed }[] {
    const where = ["at >= $from", "at < $to"];
    const params: Record<string, string | number> = { $from: q.from, $to: q.to };
    if (q.bot !== undefined) (where.push("bot = $bot"), (params.$bot = q.bot));
    if (q.session !== undefined) (where.push("session = $session"), (params.$session = q.session));
    const out = (rows: { k: string; i: number; o: number; c: number | null; r: number | null; u: number; p: number | null }[]) =>
      rows.map((r) => ({ key: r.k, inputTokens: r.i, outputTokens: r.o, ...(r.c === null ? {} : { costUsd: r.c, ...(r.r === null ? {} : { reportedUsd: Math.min(r.r, r.c) }) }), ...(r.c === null && r.u > 0 && r.p === r.u ? { inPlan: true as const } : {}) }));
    if (q.groupBy === "day") {
      // A day's bounds move with daylight saving, so dates are worked out here, per quarter hour of rows (every time
      // zone's offset is a whole number of quarter hours).
      const quarters = this.#db.query(`SELECT (at / 900000) AS h, ${READ_ANEW} AS i, SUM(output) AS o, SUM(cost_usd) AS c, SUM(reported_usd) AS r, COUNT(*) - COUNT(cost_usd) AS u, SUM(in_plan) AS p FROM rows WHERE ${where.join(" AND ")} GROUP BY h`).all(params) as { h: number; i: number; o: number; c: number | null; r: number | null; u: number; p: number | null }[];
      const zone = q.timeZone ?? this.#timeZone;
      try { ownDay(q.from, zone); } catch { throw new ContractError("invalid", "timeZone is no time zone's name"); }
      const days = new Map<string, { k: string; i: number; o: number; c: number | null; r: number | null; u: number; p: number }>();
      for (const h of quarters) {
        const k = ownDay(h.h * 900_000, zone);
        const d = days.get(k) ?? { k, i: 0, o: 0, c: null, r: null, u: 0, p: 0 };
        d.i += h.i;
        d.o += h.o;
        d.u += h.u;
        d.p += h.p ?? 0;
        if (h.c !== null) d.c = (d.c ?? 0) + h.c;
        if (h.r !== null) d.r = (d.r ?? 0) + h.r;
        days.set(k, d);
      }
      // (The same rule over the whole day: a free morning doesn't make its unpriced evening free.)
      for (const d of days.values()) if (d.c === 0 && d.u > 0) d.c = null;
      return out([...days.values()].sort((a, b) => (a.k < b.k ? -1 : 1)));
    }
    // Split unpriced service use from paid use so that a single paid call never prices a whole group.
    const service = (otherwise: string) => `CASE WHEN provider LIKE 'plugin:%' THEN
      (CASE WHEN cost_usd IS NULL THEN 'unpriced:' ELSE 'service:' END) || model ELSE ${otherwise} END`;
    const key = {
      source: `CASE WHEN session = '${PRIVATE_CHATS_USAGE}' THEN session ELSE source END`,
      model: service("COALESCE(model, 'unknown')"),
      bot: "COALESCE(bot, '-')",
      computer: "computer",
      session: "COALESCE(session, '-')",
      kind: service("COALESCE(kind, '-')"),
    }[q.groupBy];
    const groups = out(this.#db.query(`SELECT ${key} AS k, ${READ_ANEW} AS i, SUM(output) AS o, ${KNOWN_COST} AS c, SUM(reported_usd) AS r, COUNT(*) - COUNT(cost_usd) AS u, SUM(in_plan) AS p FROM rows WHERE ${where.join(" AND ")} GROUP BY k ORDER BY k`).all(params) as { k: string; i: number; o: number; c: number | null; r: number | null; u: number; p: number | null }[]);
    if (q.groupBy !== "model" || q.bot !== undefined || q.session !== undefined || groups.length === 0) return groups;
    const speeds = this.speeds();
    return groups.map((g) => ((speed) => (speed === undefined ? g : { ...g, speed }))(speeds.get(g.key)));
  }

  /** Everything a bot or a session has used, over all time or a period. */
  totals(q: { bot?: string; session?: string; from?: number; to?: number } = {}): UsageTotals {
    const where = ["1 = 1"];
    const params: Record<string, string | number> = {};
    if (q.bot !== undefined) (where.push("bot = $bot"), (params.$bot = q.bot));
    if (q.session !== undefined) (where.push("session = $session"), (params.$session = q.session));
    if (q.from !== undefined) (where.push("at >= $from"), (params.$from = q.from));
    if (q.to !== undefined) (where.push("at < $to"), (params.$to = q.to));
    const r = this.#db.query(`SELECT COUNT(*) AS n, COALESCE(SUM(input), 0) AS i, COALESCE(SUM(output), 0) AS o, COALESCE(SUM(cache_read), 0) AS cr,
      COALESCE(SUM(cache_write), 0) AS cw, ${KNOWN_COST} AS c FROM rows WHERE ${where.join(" AND ")}`).get(params) as { n: number; i: number; o: number; cr: number; cw: number; c: number | null };
    return { rows: r.n, inputTokens: r.i, outputTokens: r.o, cacheReadTokens: r.cr, cacheWriteTokens: r.cw, ...(r.c === null ? {} : { costUsd: r.c }) };
  }
}

function toWire(r: DbRow): UsageRow {
  return {
    id: r.id,
    computer: r.computer,
    source: r.source as UsageSource,
    at: r.at,
    ...(r.provider === null ? {} : { provider: r.provider }),
    ...(r.model === null ? {} : { model: r.model }),
    ...(r.bot === null ? {} : { bot: r.bot }),
    ...(r.session === null ? {} : { session: r.session }),
    ...(r.kind === "own" ? { kind: "own" as const } : {}),
    inputTokens: r.input,
    outputTokens: r.output,
    ...(r.cache_read === null ? {} : { cacheReadTokens: r.cache_read }),
    ...(r.cache_write === null ? {} : { cacheWriteTokens: r.cache_write }),
    ...(r.cost_usd === null ? {} : { costUsd: r.cost_usd }),
    ...(r.estimate === 1 ? { estimate: true as const } : {}),
    ...(r.reported_usd === null ? {} : { reportedUsd: r.reported_usd }),
    ...(r.in_plan === 1 ? { inPlan: true as const } : {}),
  };
}
