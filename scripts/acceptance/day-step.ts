// The `day` unit: a measurement of "a person's other computer feels like this one". It is not a pass/fail bar. Two engines
// (Alpha and Beta, each on its own throwaway home, each with its own link sidecar on loopback: the `computers` unit's setup,
// computers-step.ts) are paired as a person pairs them, then a list of ordinary steps runs for R rounds through the live folder and the
// shell route, a bot on Alpha working in Beta's folder; between rounds one real-life event happens to the pair. What it prints
// (and writes into the kept logs as day-report.txt and day-report.json):
//   * a per-step table: how many times each step went ok, failed or was not run, and its longest time;
//   * files lost or changed: every file the run wrote is hashed where it was made, and compared on the owner's disk at the end;
//   * messages lost or duplicated: each message an agent sends is counted where it arrives, once is right;
//   * waits over 5 s, split into those with a line in an engine's log that says why and those without;
//   * for each event, the time until the first step after it succeeds with no manual action (or "did not come back").
// A row that shows a fault is recorded and the run goes on; the job gates nothing. This file holds the book, the steps and the
// driver; run.ts (computersRun) gives it the engines' doors (`DayDeps`), because those live in that function.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

// ── the rows of the unit's table (one per step and event, over all rounds, then the three totals) ──────────────────────────
export const DAY_PAIR_STEP = "day: two engines on throwaway homes, each with its own link sidecar on loopback, paired as a person pairs them, Beta given the run's fake model";
export const DAY_BROWSE_STEP = "day: browse the other computer's folder: list it and read a file through home/<Other>/…";
export const DAY_EDIT_STEP = "day: open, edit and save a file on the other computer (Read, then Edit), the new text on its disk";
export const DAY_RENAME_STEP = "day: rename a file on the other computer, the old name gone and the new one holding the same bytes";
export const DAY_COPY_STEP = "day: copy and move files between the two computers, both ways";
export const DAY_BIG_STEP = "day: one big file crosses (about 200 MiB; 30 MiB on Windows), the same bytes at the other end";
export const DAY_SMALL_STEP = "day: 2,000 small files of 1 KiB cross, every one the same bytes at the other end";
export const DAY_GIT_STEP = "day: git init, add, commit and status in a folder on the other computer";
export const DAY_BUILD_STEP = "day: a small build (bun build of two files) in a folder on the other computer, its output there";
export const DAY_CD_STEP = "day: a shell command started with `cd home/<Other>/…` runs there and writes there";
export const DAY_MESSAGE_STEP = "day: an agent on each computer messages the other, each message arriving";
export const DAY_STEPS_OF_ROUND = [DAY_BROWSE_STEP, DAY_EDIT_STEP, DAY_RENAME_STEP, DAY_COPY_STEP, DAY_BIG_STEP, DAY_SMALL_STEP, DAY_GIT_STEP, DAY_BUILD_STEP, DAY_CD_STEP, DAY_MESSAGE_STEP] as const;

export const DAY_RESTART_BETA_STEP = "day: event: the other computer's engine restarts, and the next step succeeds with no manual action";
export const DAY_RESTART_ALPHA_STEP = "day: event: this computer's engine restarts, and the next step succeeds with no manual action";
export const DAY_OFFLINE_STEP = "day: event: the other computer is off past the offline window and comes back, and the next step succeeds with no manual action";
export const DAY_LINK_STEP = "day: event: the link is cut and comes back (the link's own process ended), and the next step succeeds with no manual action";
export const DAY_SLEEP_STEP = "day: event: the other computer sleeps and wakes (its engine suspended, then resumed: an approximation), and the next step succeeds with no manual action";
export const DAY_DISK_STEP = "day: event: the other computer's disk fills and has room again (Linux, a small loop volume), and the next step succeeds with no manual action";
export const DAY_EVENT_STEPS = [DAY_RESTART_BETA_STEP, DAY_RESTART_ALPHA_STEP, DAY_OFFLINE_STEP, DAY_LINK_STEP, DAY_SLEEP_STEP, DAY_DISK_STEP] as const;

export const DAY_FILES_STEP = "day: no file the run wrote was lost or changed (each hashed where it was made, compared on the owner's disk at the end)";
export const DAY_MESSAGES_STEP = "day: no message was lost or duplicated (each counted where it arrived)";
export const DAY_WAITS_STEP = "day: waits over 5 s, with a line in an engine's log that says why and without";
export const DAY_STEPS = [DAY_PAIR_STEP, ...DAY_STEPS_OF_ROUND, ...DAY_EVENT_STEPS, DAY_FILES_STEP, DAY_MESSAGES_STEP, DAY_WAITS_STEP] as const;

/** A step or event that took no part, and why. Kept as the table's detail: a row that was not run is never counted as a pass of the step. */
export const NOT_RUN = "not run";

/** A call that took longer than this is a wait the report lists. */
export const WAIT_MS = 5_000;

// ── what a run is given ────────────────────────────────────────────────────────────────────────────────────────────────────
/** The rounds (`MOSS_DAY_ROUNDS`; ci.yml's `day_rounds` input): a whole number from 1 to 30, 7 when unset or anything else (one round per event, plus the first without one). */
export function dayRounds(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const n = Number(env.MOSS_DAY_ROUNDS ?? "");
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : 7;
}

/** The big file's size in MiB (`MOSS_DAY_BIG_MIB`, else 200; 30 on Windows, where the mount moves a file in small pieces). */
export function bigMiB(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>> = process.env): number {
  const n = Number(env.MOSS_DAY_BIG_MIB ?? "");
  return Number.isInteger(n) && n >= 1 && n <= 1024 ? n : platform === "win32" ? 30 : 200;
}

/** Which rounds run the two heavy steps (the big file and the 2,000 small ones): the first and the last (the default, to keep a job short), or every one (`MOSS_DAY_HEAVY=every`). */
export function heavyRound(round: number, rounds: number, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.MOSS_DAY_HEAVY === "every" || round === 1 || round === rounds;
}

/** The event that follows round `round` (1-based), cycling through the six when there are more rounds than events. */
export function eventAfter(round: number): (typeof DAY_EVENT_STEPS)[number] {
  return DAY_EVENT_STEPS[(round - 1) % DAY_EVENT_STEPS.length]!;
}

// ── the book ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Owner = "Alpha" | "Beta";
export interface StepRun { step: string; round: number; ok: boolean; ms: number; detail: string; notRun?: string }
export interface WaitNote { step: string; round: number; what: string; ms: number; why: string[] }
export interface EventRun { event: string; round: number; notRun?: string; back: boolean; backMs?: number; manual?: string; detail: string; restored?: string }
export interface LedgerEntry { owner: Owner; path: string; sha256: string; size: number }
export interface Delivery { id: string; from: string; to: string; got: number | undefined }

export class DayBook {
  readonly steps: StepRun[] = [];
  readonly waits: WaitNote[] = [];
  readonly events: EventRun[] = [];
  /** Rounds that began from a pair put back to a known good state after an event that did not come back. */
  readonly restoredRounds: number[] = [];
  readonly deliveries = new Map<string, Delivery>();
  /** Every file the run wrote that still exists by this name, by its real path on its owner's disk. */
  private readonly files = new Map<string, LedgerEntry>();
  /** Files checked at the moment they landed (the big ones, removed from the ledger after): how many, and which were lost or changed. */
  readonly landed = { checked: 0, lost: [] as string[], changed: [] as string[] };

  recordStep(r: StepRun): void { this.steps.push(r); }
  recordWait(w: WaitNote): void { this.waits.push(w); }
  recordEvent(e: EventRun): void { this.events.push(e); }
  /** A file written: expected to stay as it is. */
  wrote(e: LedgerEntry): void { this.files.set(key(e.owner, e.path), e); }
  /** A file renamed or moved to another real path (on the same or the other disk). */
  moved(from: { owner: Owner; path: string }, to: { owner: Owner; path: string }): void {
    const old = this.files.get(key(from.owner, from.path));
    this.files.delete(key(from.owner, from.path));
    if (old !== undefined) this.files.set(key(to.owner, to.path), { ...old, owner: to.owner, path: to.path });
  }
  /** A file taken off the ledger (the person's own cleanup of it, or a file already judged where it landed). */
  forget(owner: Owner, path: string): void { this.files.delete(key(owner, path)); }
  ledger(): LedgerEntry[] { return [...this.files.values()]; }

  /** One delivery counted: `got` is how many times its text arrived where it was sent. */
  expectDelivery(d: Delivery): void { this.deliveries.set(d.id, d); }

  /** The per-step table's data: one line per step, over all rounds. */
  perStep(): { step: string; ok: number; failed: number; notRun: number; maxMs: number; totalMs: number }[] {
    return DAY_STEPS_OF_ROUND.map((step) => {
      const mine = this.steps.filter((s) => s.step === step);
      const ran = mine.filter((s) => s.notRun === undefined);
      return {
        step,
        ok: ran.filter((s) => s.ok).length,
        failed: ran.filter((s) => !s.ok).length,
        notRun: mine.length - ran.length,
        maxMs: ran.reduce((m, s) => Math.max(m, s.ms), 0),
        totalMs: ran.reduce((n, s) => n + s.ms, 0),
      };
    });
  }
}

const key = (owner: Owner, path: string): string => `${owner}\u0000${path}`;

// ── hashing and files ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** The SHA-256 of a file, read in pieces (never the whole file in memory), or undefined when it cannot be read. */
export function sha256OfFile(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const h = createHash("sha256");
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
    return h.digest("hex");
  } catch { return undefined; } finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* closed */ } } }
}

/** Writes `bytes` random bytes to `path` (in pieces) and returns what was written: its size and SHA-256. The folder is made. */
export function writeRandomFile(path: string, bytes: number): { sha256: string; size: number } {
  mkdirSync(join(path, ".."), { recursive: true });
  const fd = openSync(path, "w");
  const h = createHash("sha256");
  try {
    for (let left = bytes; left > 0;) {
      const n = Math.min(left, 1024 * 1024);
      const chunk = randomBytes(n);
      writeSync(fd, chunk);
      h.update(chunk);
      left -= n;
    }
  } finally { closeSync(fd); }
  return { sha256: h.digest("hex"), size: bytes };
}

/** One entry of the ledger compared with the disk now: "ok", "lost" (not there) or "changed" (other bytes). */
export function judgeFile(e: LedgerEntry): "ok" | "lost" | "changed" {
  if (!existsSync(e.path)) return "lost";
  let size = -1;
  try { size = statSync(e.path).size; } catch { return "lost"; }
  if (size !== e.size) return "changed";
  return sha256OfFile(e.path) === e.sha256 ? "ok" : "changed";
}

/** The whole ledger compared with the owners' disks: how many files, which are lost, which changed. */
export function checkLedger(book: DayBook): { checked: number; lost: string[]; changed: string[] } {
  const lost: string[] = [...book.landed.lost];
  const changed: string[] = [...book.landed.changed];
  let checked = book.landed.checked;
  for (const e of book.ledger()) {
    checked++;
    const v = judgeFile(e);
    if (v === "lost") lost.push(`${e.owner}: ${e.path}`);
    else if (v === "changed") changed.push(`${e.owner}: ${e.path}`);
  }
  return { checked, lost, changed };
}

// ── the engines' logs: a line that says why ──────────────────────────────────────────────────────────────────────────────────
/** An engine log line that gives a reason for a wait: the loop held, a link that went quiet or came back, a computer off, the app's heartbeat, a slow answer or a time-out. */
export const WHY_LINE = /\[loop\]|loop ran \d+ ms late|links: |heard nothing|app\.ping|mount: (?:ended|restored|failed)|\bis off\b|offline|answered after \d{4,} ms|timed out|time-out|not answered|retry|reconnect|waiting for/i;

/** A place in an engine's log: the file and how long it was. */
export interface LogMark { file: string; at: number }

export function markOf(file: string | undefined): LogMark | undefined {
  if (file === undefined) return undefined;
  try { return { file, at: statSync(file).size }; } catch { return { file, at: 0 }; }
}

/** The log's text after `mark` (a file that is another one now, an engine started again, is read from its start), at most 2 MiB. */
export function textSince(mark: LogMark | undefined, nowFile: string | undefined): string {
  if (nowFile === undefined) return "";
  const from = mark !== undefined && mark.file === nowFile ? mark.at : 0;
  let fd: number | undefined;
  try {
    const size = statSync(nowFile).size;
    const start = Math.max(from, size - 2 * 1024 * 1024);
    if (size <= start) return "";
    fd = openSync(nowFile, "r");
    const buf = Buffer.allocUnsafe(size - start);
    const n = readSync(fd, buf, 0, buf.length, start);
    return buf.subarray(0, n).toString("utf8");
  } catch { return ""; } finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* closed */ } } }
}

/** The lines of `text` that give a reason, each cut at 240 characters, at most `max`. */
export function whyLines(text: string, max = 3): string[] {
  return text.split(/\r?\n/).filter((l) => WHY_LINE.test(l)).slice(0, max).map((l) => l.trim().slice(0, 240));
}

// ── messages ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What the fake model was sent, as far as a message count needs it. */
export interface SeenRequest { lastUserText: string; toolResult?: unknown }

/** How many times a message's text started a turn: a request that carried no tool result (a turn's first one) whose last user text holds `id` and that is not the sender's own directive. */
export function timesArrived(id: string, requests: readonly SeenRequest[]): number {
  return requests.filter((r) => r.toolResult === undefined && r.lastUserText.includes(id) && !r.lastUserText.includes("ACCEPTANCE-CALL")).length;
}

/** The messages judged: each must have arrived exactly once. */
export function judgeDeliveries(book: DayBook): { sent: number; lost: string[]; duplicated: string[] } {
  const lost: string[] = [];
  const duplicated: string[] = [];
  for (const d of book.deliveries.values()) {
    if ((d.got ?? 0) === 0) lost.push(`${d.id} (${d.from} to ${d.to})`);
    else if ((d.got ?? 0) > 1) duplicated.push(`${d.id} (${d.from} to ${d.to}) x${d.got}`);
  }
  return { sent: book.deliveries.size, lost, duplicated };
}

// ── the report ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const sec = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** The report: the per-step table, the events' table, the three totals. Plain lines, the same in the job's log and in the kept file. */
export function renderReport(book: DayBook, meta: { os: string; rounds: number; bigMiB: number; checked?: { checked: number; lost: string[]; changed: string[] } }): string[] {
  const out: string[] = [];
  out.push(`MOSS day measure (${meta.os}; ${meta.rounds} round(s); big file ${meta.bigMiB} MiB)`);
  out.push("");
  out.push("| step | ok | failed | not run | max s | total s |");
  out.push("|---|---|---|---|---|---|");
  for (const s of book.perStep()) out.push(`| ${short(s.step)} | ${s.ok} | ${s.failed} | ${s.notRun} | ${sec(s.maxMs)} | ${sec(s.totalMs)} |`);
  out.push("");
  out.push("| event (after round) | came back | time to the first step that worked | note |");
  out.push("|---|---|---|---|");
  for (const e of book.events) {
    const back = e.notRun !== undefined ? NOT_RUN : e.back ? "yes" : "did not come back";
    out.push(`| ${short(e.event)} (${e.round}) | ${back} | ${e.notRun !== undefined || e.backMs === undefined ? "-" : sec(e.backMs)} | ${(e.notRun ?? [e.manual, e.restored].filter((x) => x !== undefined).join("; ") ?? e.detail).slice(0, 260) || e.detail.slice(0, 200)} |`);
  }
  if (book.restoredRounds.length > 0) out.push(`rounds that began from a restored pair (an earlier event did not come back): ${book.restoredRounds.join(", ")}`);
  out.push("");
  const files = meta.checked ?? checkLedger(book);
  out.push(`files: ${files.checked} checked on their owners' disks; lost ${files.lost.length}; changed ${files.changed.length}`);
  for (const f of [...files.lost.map((x) => `lost: ${x}`), ...files.changed.map((x) => `changed: ${x}`)].slice(0, 20)) out.push(`  ${f}`);
  const msgs = judgeDeliveries(book);
  out.push(`messages: ${msgs.sent} sent; lost ${msgs.lost.length}; duplicated ${msgs.duplicated.length}`);
  for (const m of [...msgs.lost.map((x) => `lost: ${x}`), ...msgs.duplicated.map((x) => `duplicated: ${x}`)].slice(0, 20)) out.push(`  ${m}`);
  const withWhy = book.waits.filter((w) => w.why.length > 0);
  const without = book.waits.filter((w) => w.why.length === 0);
  out.push(`waits over ${WAIT_MS / 1000} s: ${book.waits.length}; with a line saying why ${withWhy.length}; without ${without.length}`);
  for (const w of [...without, ...withWhy].slice(0, 30)) out.push(`  ${w.why.length === 0 ? "no reason" : "reason"}: round ${w.round}, ${short(w.step)}: ${w.what}: ${sec(w.ms)}${w.why.length > 0 ? ` (${w.why[0]})` : ""}`);
  return out;
}

/** A step's name without its "day: " lead, cut for a table cell. */
function short(name: string): string {
  return name.replace(/^day: /, "").replace(/^event: /, "").slice(0, 90);
}

/** The report as a file in the kept-logs folder: day-report.txt (the lines) and day-report.json (the book's data). */
export function writeReport(dir: string, book: DayBook, lines: readonly string[], meta: Record<string, unknown>): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "day-report.txt"), `${lines.join("\n")}\n`);
  writeFileSync(join(dir, "day-report.json"), JSON.stringify({ ...meta, restoredRounds: book.restoredRounds, steps: book.steps, perStep: book.perStep(), events: book.events, waits: book.waits, deliveries: [...book.deliveries.values()] }, null, 1));
}

// ── the steps ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What one tool call or command of the bot on Alpha gave back. */
export interface Called { ok: boolean; text: string; ms: number; cards?: number; /** The command was ended by the Bash tool's own time limit (its result says "[timed out after Nms, killed]" and is not an error). */ killed?: boolean }

/** Whether a Bash result says the tool ended the command at its time limit. */
export const KILLED = /\[timed out after (\d+)ms, killed\]/;

/** The doors run.ts gives the day: all of them are the same ones the computers unit's rows use. */
export interface DayDeps {
  platform: NodeJS.Platform;
  rounds: number;
  /** The path of this runner's Bun, for the build step's command. */
  bunPath: string;
  /** Beta's folder on its own disk (what its `project` folder is), and the bot's own folder on Alpha's disk. */
  betaProject: string;
  alphaOwn: () => string;
  /** A command of the bot on Alpha at the default levels, any card naming Beta answered yes as MOSS signs it. */
  bash(command: string, description: string, timeoutMs?: number): Promise<Called>;
  /** The bot's shell back in its own folder on Alpha (a command that started with `cd home/<Other>` leaves it on the other computer). */
  toOwn(): Promise<void>;
  /** A file tool of the bot (Read, Edit, Write, Glob) on a path. */
  tool(tool: string, input: Record<string, unknown>, timeoutMs?: number): Promise<Called>;
  /** Starts a coding agent on a computer (`agent.start`) and returns its session id. */
  startAgent(computer: Owner, prompt: string): Promise<string>;
  /** What the fake model has been sent so far (both engines use it). */
  requests(): readonly SeenRequest[];
  /** The engines' current log files (Beta's changes when it is started again). */
  logs(): { alpha: string | undefined; beta: string | undefined };
  sleep(ms: number): Promise<void>;
  say(line: string): void;
  /** One event, by its row's name: its work and what it saw, or why it did not run. It returns when the engines are as the event leaves them (an engine started again, a process resumed). */
  event(name: (typeof DAY_EVENT_STEPS)[number], round: number): Promise<{ notRun: string } | { detail: string; from?: number }>;
  /** Answers the cards the given sessions raise (an agent's call to SendMessage may ask), then waits a second. */
  pump(sessions: readonly string[]): Promise<void>;
  /** What an event leaves to be done by a person if the pair does not recover alone; true when it did something. */
  rescue(name: (typeof DAY_EVENT_STEPS)[number]): Promise<string | undefined>;
  /** Both engines stopped and started again as the setup starts them, the app and MOSS connected, the pair online: the known good state a round starts from after an event that did not come back. Returns what it did. */
  restore(): Promise<string>;
  /** Tidies after the run (a volume mounted, a process suspended). */
  finish(): Promise<void>;
  /** The kept-logs folder, where the report goes. */
  keepLogs: string | undefined;
  /** How long the first step after an event is tried (and again after a rescue), and the pause between tries; tests shorten them. */
  limits?: { probeMs?: number; rescueMs?: number; pollMs?: number; messageMs?: number };
}

export interface DayCtx extends DayDeps {
  book: DayBook;
  round: number;
  /** This round's folder on Beta's disk and in the live folder, and on Alpha's disk and in the bot's own folder. */
  betaDir: string;
  betaLive: string;
  alphaDir: string;
  alphaRel: string;
}

/** A command with its timing and any wait over WAIT_MS noted with the lines (of either engine's log) that came during it. */
export async function timed(ctx: DayCtx, step: string, what: string, f: () => Promise<Called>, because?: (ms: number) => string): Promise<Called> {
  const logs = ctx.logs();
  const a = markOf(logs.alpha);
  const b = markOf(logs.beta);
  const got = await f();
  if (got.ms > WAIT_MS) {
    const now = ctx.logs();
    ctx.book.recordWait({ step, round: ctx.round, what, ms: got.ms, why: [...whyLines(textSince(a, now.alpha)), ...whyLines(textSince(b, now.beta)), ...(because !== undefined ? [because(got.ms)] : [])].slice(0, 3) });
  }
  return got;
}

class StepFailed extends Error {}
const fail = (text: string): never => { throw new StepFailed(text); };

/** The bot's command output, cut for a failure line. */
const said = (c: Called): string => { const t = c.text.replace(/\s+/g, " ").trim(); return t.length <= 500 ? t : `${t.slice(0, 200)} … ${t.slice(-300)}`; };

/** The command through the shell the router leaves alone: a leading `true &&` keeps a plain `cp` or `mv` from being taken as a folder-tree move (the live-folder rows' own way). */
const sh = (cmd: string): string => `true && ${cmd}`;

/** The bot's command, timed and noted; a refused or failed command ends the step with what it said. */
async function run(ctx: DayCtx, step: string, what: string, command: string, timeoutMs = 180_000, because?: (ms: number) => string): Promise<Called> {
  const got = await timed(ctx, step, what, () => ctx.bash(command, what, timeoutMs), because);
  if (!got.ok) fail(got.killed === true ? `${what} was ended by the Bash tool's time limit (${KILLED.exec(got.text)?.[1] ?? "?"} ms) after ${(got.ms / 1000).toFixed(1)} s: nothing is judged lost` : `${what} failed: ${said(got)}`);
  return got;
}

/** The steps of one round, in order; each returns what it saw, or throws StepFailed. `heavy` ones run in some rounds only. */
export function stepsOf(ctx: DayCtx): { name: string; heavy?: boolean; run: () => Promise<string> }[] {
  const { book } = ctx;
  const B = (n: string): string => join(ctx.betaDir, n);
  const A = (n: string): string => join(ctx.alphaDir, n);
  const live = (n: string): string => `${ctx.betaLive}/${n}`;
  const rel = (n: string): string => `${ctx.alphaRel}/${n}`;
  const text = (p: string): string | undefined => { try { return existsSync(p) ? readFileSync(p, "utf8") : undefined; } catch { return undefined; } };
  /** A file the run made on a disk: written and put on the ledger. */
  const seed = (owner: Owner, path: string, bytes: number): void => { const w = writeRandomFile(path, bytes); book.wrote({ owner, path, ...w }); };
  /** What a file on a disk is now, put on the ledger as the new expected content (an edit's result). */
  const adopt = (owner: Owner, path: string): void => {
    const sha = sha256OfFile(path);
    if (sha === undefined) fail(`${path} cannot be read on ${owner}'s disk`);
    book.wrote({ owner, path, sha256: sha!, size: statSync(path).size });
  };
  /** Compared at once with what the other end got. */
  const same = (owner: Owner, path: string, expect: { sha256: string; size: number }, what: string): void => {
    book.landed.checked++;
    if (!existsSync(path)) { book.landed.lost.push(`${owner}: ${path} (${what})`); fail(`${what}: ${path} is not there`); }
    if (sha256OfFile(path) !== expect.sha256) { book.landed.changed.push(`${owner}: ${path} (${what})`); fail(`${what}: ${path} holds other bytes`); }
  };

  return [
    {
      name: DAY_BROWSE_STEP,
      run: async () => {
        mkdirSync(B("browse"), { recursive: true });
        const names = ["alpha.txt", "beta.txt", "gamma.txt"];
        for (const n of names) seed("Beta", B(join("browse", n)), 700);
        const out = await run(ctx, DAY_BROWSE_STEP, "list and read the other computer's folder", sh(`ls -la ${live("browse")} && head -c 16 ${live("browse/alpha.txt")} | wc -c`));
        const miss = names.filter((n) => !out.text.includes(n));
        if (miss.length > 0) fail(`the listing lacks ${miss.join(", ")}: ${said(out)}`);
        if (!/\b16\b/.test(out.text)) fail(`the read gave no 16 bytes: ${said(out)}`);
        return `listed ${names.length} files and read 16 bytes of one in ${(out.ms / 1000).toFixed(1)} s`;
      },
    },
    {
      name: DAY_EDIT_STEP,
      run: async () => {
        const file = B("doc.txt");
        mkdirSync(ctx.betaDir, { recursive: true });
        writeFileSync(file, "first line\nsecond line\n");
        const opened = await timed(ctx, DAY_EDIT_STEP, "open (Read) a file there", () => ctx.tool("Read", { file_path: live("doc.txt") }));
        if (!opened.ok || !opened.text.includes("second line")) fail(`the file was not opened: ${said(opened)}`);
        const edited = await timed(ctx, DAY_EDIT_STEP, "edit and save (Edit) it there", () => ctx.tool("Edit", { file_path: live("doc.txt"), old_string: "second line", new_string: "second line, edited" }));
        if (!edited.ok) fail(`the edit failed: ${said(edited)}`);
        const now = text(file);
        if (now !== "first line\nsecond line, edited\n") fail(`the saved file on its disk reads ${JSON.stringify((now ?? "absent").slice(0, 120))}`);
        adopt("Beta", file);
        return `opened and saved; its disk holds the new text (${((opened.ms + edited.ms) / 1000).toFixed(1)} s for both)`;
      },
    },
    {
      name: DAY_RENAME_STEP,
      run: async () => {
        const from = B("doc.txt");
        const to = B("doc-renamed.txt");
        if (!existsSync(from)) seed("Beta", from, 300);
        const before = sha256OfFile(from);
        await run(ctx, DAY_RENAME_STEP, "rename a file there", sh(`mv ${live("doc.txt")} ${live("doc-renamed.txt")}`));
        if (existsSync(from)) fail("the old name is still on its disk");
        if (!existsSync(to) || sha256OfFile(to) !== before) fail("the new name is missing or holds other bytes");
        book.moved({ owner: "Beta", path: from }, { owner: "Beta", path: to });
        return "the old name is gone and the new one holds the same bytes";
      },
    },
    {
      name: DAY_COPY_STEP,
      run: async () => {
        // Alpha's disk to Beta's (copy and move), Beta's to Alpha's (copy and move).
        mkdirSync(A("out"), { recursive: true });
        mkdirSync(B("in"), { recursive: true });
        mkdirSync(B("back"), { recursive: true });
        const f = { cp: A("out/to-beta-copy.bin"), mv: A("out/to-beta-move.bin") };
        const g = { cp: B("back/to-alpha-copy.bin"), mv: B("back/to-alpha-move.bin") };
        const w = { fcp: writeRandomFile(f.cp, 60_000), fmv: writeRandomFile(f.mv, 60_000), gcp: writeRandomFile(g.cp, 60_000), gmv: writeRandomFile(g.mv, 60_000) };
        book.wrote({ owner: "Alpha", path: f.cp, ...w.fcp });
        book.wrote({ owner: "Alpha", path: f.mv, ...w.fmv });
        book.wrote({ owner: "Beta", path: g.cp, ...w.gcp });
        book.wrote({ owner: "Beta", path: g.mv, ...w.gmv });
        await run(ctx, DAY_COPY_STEP, "copy and move between the computers, both ways", sh(
          `cp ${rel("out/to-beta-copy.bin")} ${live("in/to-beta-copy.bin")} && mv ${rel("out/to-beta-move.bin")} ${live("in/to-beta-move.bin")} && cp ${live("back/to-alpha-copy.bin")} ${rel("to-alpha-copy.bin")} && mv ${live("back/to-alpha-move.bin")} ${rel("to-alpha-move.bin")} && echo copied-moved`));
        same("Beta", B("in/to-beta-copy.bin"), w.fcp, "a copy from Alpha to Beta");
        book.wrote({ owner: "Beta", path: B("in/to-beta-copy.bin"), ...w.fcp });
        same("Beta", B("in/to-beta-move.bin"), w.fmv, "a move from Alpha to Beta");
        book.moved({ owner: "Alpha", path: f.mv }, { owner: "Beta", path: B("in/to-beta-move.bin") });
        if (existsSync(f.mv)) fail("the moved file is still on Alpha");
        same("Alpha", A("to-alpha-copy.bin"), w.gcp, "a copy from Beta to Alpha");
        book.wrote({ owner: "Alpha", path: A("to-alpha-copy.bin"), ...w.gcp });
        same("Alpha", A("to-alpha-move.bin"), w.gmv, "a move from Beta to Alpha");
        book.moved({ owner: "Beta", path: g.mv }, { owner: "Alpha", path: A("to-alpha-move.bin") });
        if (existsSync(g.mv)) fail("the moved file is still on Beta");
        return "two copies and two moves, each the same bytes at the other end, the moved ones gone from where they were";
      },
    },
    {
      name: DAY_BIG_STEP,
      heavy: true,
      run: async () => {
        const mib = bigMiB(ctx.platform);
        const toBeta = ctx.round % 2 === 1;
        const src = toBeta ? A("big-src.bin") : B("big-src.bin");
        const dst = toBeta ? B("big-dst.bin") : A("big-dst.bin");
        const w = writeRandomFile(src, mib * 1024 * 1024);
        const cmd = toBeta ? `cp ${rel("big-src.bin")} ${live("big-dst.bin")}` : `cp ${live("big-src.bin")} ${rel("big-dst.bin")}`;
        const out = await run(ctx, DAY_BIG_STEP, `${mib} MiB ${toBeta ? "Alpha to Beta" : "Beta to Alpha"}`, sh(`${cmd} && echo big-done`), 600_000, (ms) => `the copy itself: ${mib} MiB in ${(ms / 1000).toFixed(1)} s, ${(mib / (ms / 1000)).toFixed(0)} MiB a second`);
        same(toBeta ? "Beta" : "Alpha", dst, w, `the ${mib} MiB file`);
        // Judged where it landed; taken off the disk so a job's runner keeps its room.
        for (const p of [src, dst]) { try { rmSync(p, { force: true }); } catch { /* best effort */ } }
        return `${mib} MiB ${toBeta ? "to Beta" : "to Alpha"} in ${(out.ms / 1000).toFixed(1)} s, the same bytes at the other end`;
      },
    },
    {
      name: DAY_SMALL_STEP,
      heavy: true,
      run: async () => {
        const count = 2000;
        const made: { name: string; sha256: string; size: number }[] = [];
        for (let i = 0; i < count; i++) {
          const name = `s${String(i).padStart(4, "0")}.dat`;
          const w = writeRandomFile(A(join("small", name)), 1024);
          made.push({ name, ...w });
        }
        // The command's own limit is set to the step's (600 s, the tool's most): a command the tool ended is not a loss of files.
        const out = await timed(ctx, DAY_SMALL_STEP, `${count} small files Alpha to Beta`, () => ctx.bash(sh(`cp -R ${rel("small")} ${live("small")} && echo small-done`), `${count} small files Alpha to Beta`, 600_000));
        const finished = out.ok && out.text.includes("small-done");
        let landedOk = 0;
        let notCopied = 0;
        let partial = 0;
        let lostCount = 0;
        let changedCount = 0;
        for (const m of made) {
          const p = B(join("small", m.name));
          if (!existsSync(p)) {
            // Lost only when the command said it finished; else the command never wrote it.
            if (finished) { lostCount++; book.landed.checked++; book.landed.lost.push(`Beta: ${p}`); } else notCopied++;
          } else if (sha256OfFile(p) === m.sha256) { landedOk++; book.landed.checked++; }
          else if (finished) { changedCount++; book.landed.checked++; book.landed.changed.push(`Beta: ${p}`); }
          else partial++;
        }
        const rate = out.ms > 0 ? (landedOk / (out.ms / 1000)).toFixed(1) : "-";
        const speed = `${landedOk} of ${count} files in ${(out.ms / 1000).toFixed(1)} s (${rate} files a second)`;
        if (!finished) fail(`${speed}; the command ${out.killed === true ? `was ended by the Bash tool's time limit (${KILLED.exec(out.text)?.[1] ?? "?"} ms)` : `did not finish: ${said(out)}`}; not copied: ${notCopied}, cut off mid-copy: ${partial} (none counted as lost)`);
        if (lostCount + changedCount > 0) fail(`${speed}; the command said it finished, yet ${lostCount} files are missing and ${changedCount} hold other bytes on Beta's disk`);
        return `${speed}, every one the same bytes on Beta's disk`;
      },
    },
    {
      name: DAY_GIT_STEP,
      run: async () => {
        mkdirSync(B("repo"), { recursive: true });
        writeFileSync(B("repo/a.txt"), "one\n");
        const g = `git -C ${live("repo")} -c user.email=day@example.invalid -c user.name=day`;
        const out = await run(ctx, DAY_GIT_STEP, "git init, add, commit and status there", sh(`${g} init -q && ${g} add a.txt && ${g} commit -q -m one && ${g} status --short && ${g} log --oneline`));
        if (!/\bone\b/.test(out.text)) fail(`the log shows no commit: ${said(out)}`);
        if (!existsSync(join(ctx.betaDir, "repo", ".git"))) fail("no .git on Beta's disk after the commit");
        return "init, add, commit and status ran there; the commit is in its log";
      },
    },
    {
      name: DAY_BUILD_STEP,
      run: async () => {
        mkdirSync(B("build"), { recursive: true });
        writeFileSync(B("build/a.ts"), 'import { b } from "./b";\nconsole.log("built-" + b());\n');
        writeFileSync(B("build/b.ts"), "export const b = () => 40 + 2;\n");
        const bun = ctx.bunPath.replace(/\\/g, "/");
        const out = await run(ctx, DAY_BUILD_STEP, "a small build there", sh(`"${bun}" build ${live("build/a.ts")} --outfile ${live("build/out.js")} && echo build-done`));
        if (!out.text.includes("build-done")) fail(`the build did not finish: ${said(out)}`);
        if (!existsSync(B("build/out.js"))) fail("no output file on Beta's disk");
        adopt("Beta", B("build/out.js"));
        return `bun build of two files wrote out.js on Beta's disk in ${(out.ms / 1000).toFixed(1)} s`;
      },
    },
    {
      name: DAY_CD_STEP,
      run: async () => {
        mkdirSync(ctx.betaDir, { recursive: true });
        const tag = `cd-${ctx.round}`;
        const out = await run(ctx, DAY_CD_STEP, "a command started with cd home/Beta/…", `cd ${ctx.betaLive} && pwd && echo ${tag} > cd-route.txt && cat cd-route.txt`);
        if (!out.text.includes(tag)) fail(`the command's output lacks ${tag}: ${said(out)}`);
        if ((text(B("cd-route.txt")) ?? "").trim() !== tag) fail("the file the command wrote is not on Beta's disk");
        adopt("Beta", B("cd-route.txt"));
        // The command left the bot's shell in Beta's folder: back in its own, where the next steps' paths are.
        await ctx.toOwn();
        return "the command ran in Beta's folder (its own shell) and wrote there";
      },
    },
    {
      name: DAY_MESSAGE_STEP,
      run: async () => {
        // An idle agent on each computer, then an agent on each that sends to the other's idle one.
        const tag = `r${ctx.round}-${randomBytes(3).toString("hex")}`;
        const idAB = `day-msg-${tag}-ab`;
        const idBA = `day-msg-${tag}-ba`;
        const idleBeta = await ctx.startAgent("Beta", `day idle ${tag} beta`);
        const idleAlpha = await ctx.startAgent("Alpha", `day idle ${tag} alpha`);
        await ctx.sleep(3_000);
        book.expectDelivery({ id: idAB, from: "an agent on Alpha", to: "an agent on Beta", got: undefined });
        book.expectDelivery({ id: idBA, from: "an agent on Beta", to: "an agent on Alpha", got: undefined });
        const started: string[] = [];
        started.push(await ctx.startAgent("Alpha", `day a2b ${tag} ACCEPTANCE-CALL SendMessage ${JSON.stringify({ to: idleBeta, message: idAB })}`));
        started.push(await ctx.startAgent("Beta", `day b2a ${tag} ACCEPTANCE-CALL SendMessage ${JSON.stringify({ to: idleAlpha, message: idBA })}`));
        // Until both arrived, at most 90 s; then a few seconds more, so a second copy would show.
        const sessions = [idleBeta, idleAlpha, ...started];
        const deadline = Date.now() + (ctx.limits?.messageMs ?? 90_000);
        while (Date.now() < deadline && (timesArrived(idAB, ctx.requests()) < 1 || timesArrived(idBA, ctx.requests()) < 1)) await ctx.pump(sessions);
        for (let i = 0; i < 5; i++) await ctx.pump(sessions);
        for (const id of [idAB, idBA]) { const d = book.deliveries.get(id)!; d.got = timesArrived(id, ctx.requests()); }
        const got = [idAB, idBA].map((id) => book.deliveries.get(id)!.got);
        if (got.some((g) => g !== 1)) fail(`arrivals: Alpha's agent to Beta's ${got[0]}, Beta's agent to Alpha's ${got[1]} (each should be 1)`);
        return "both messages arrived once, each at the other computer's agent";
      },
    },
  ];
}

// ── the driver ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What one round of the unit does for a step: not run when it is heavy and this is not a heavy round. */
export function planRound(round: number, rounds: number, steps: readonly { name: string; heavy?: boolean }[]): { name: string; notRun?: string }[] {
  return steps.map((s) => (s.heavy === true && !heavyRound(round, rounds) ? { name: s.name, notRun: `${NOT_RUN}: a heavy step runs in the first and the last round only (MOSS_DAY_HEAVY=every runs it in each), to keep the job short` } : { name: s.name }));
}

/** Runs the unit's rounds and events, and returns the book. Nothing here throws for a step's or event's failure: it is recorded. */
export async function runDay(deps: DayDeps, book: DayBook = new DayBook()): Promise<DayBook> {
  try {
    for (let round = 1; round <= deps.rounds; round++) {
      const ctx = roundCtx(deps, book, round);
      mkdirSync(ctx.alphaDir, { recursive: true });
      mkdirSync(ctx.betaDir, { recursive: true });
      try { await deps.toOwn(); } catch (err) { deps.say(`day: round ${round}: the bot's shell was not brought back to its own folder: ${String(err).slice(0, 200)}`); }
      const steps = stepsOf(ctx);
      const plan = planRound(round, deps.rounds, steps);
      for (const s of steps) {
        const p = plan.find((x) => x.name === s.name)!;
        if (p.notRun !== undefined) { book.recordStep({ step: s.name, round, ok: true, ms: 0, detail: p.notRun, notRun: p.notRun }); continue; }
        const t0 = Date.now();
        try {
          const detail = await s.run();
          book.recordStep({ step: s.name, round, ok: true, ms: Date.now() - t0, detail });
          deps.say(`day: round ${round}: ${short(s.name)}: ok in ${sec(Date.now() - t0)}: ${detail}`);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          book.recordStep({ step: s.name, round, ok: false, ms: Date.now() - t0, detail });
          deps.say(`day: round ${round}: ${short(s.name)}: FAILED in ${sec(Date.now() - t0)}: ${detail.slice(0, 400)}`);
        }
      }
      if (round < deps.rounds) await oneEvent(deps, book, round);
    }
  } finally {
    try { await deps.finish(); } catch { /* the run's own end tidies the rest */ }
  }
  return book;
}

function roundCtx(deps: DayDeps, book: DayBook, round: number): DayCtx {
  const own = deps.alphaOwn();
  return {
    ...deps,
    book,
    round,
    betaDir: join(deps.betaProject, "day", `r${round}`),
    betaLive: `home/Beta/project/day/r${round}`,
    alphaDir: join(own, "day", `r${round}`),
    alphaRel: `day/r${round}`,
  };
}

/** The small step that tells whether the pair works again: Beta's folder listed and a file read through the live folder, tried until it works (at most `limitMs`). */
export async function probeUntil(deps: DayDeps, round: number, limitMs: number, from = Date.now()): Promise<{ back: boolean; ms: number; attempts: number }> {
  const t0 = Date.now();
  let attempts = 0;
  const dir = join(deps.betaProject, "day", `probe-${round}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "probe.txt"), `probe ${round}\n`);
  while (Date.now() - t0 < limitMs) {
    attempts++;
    try {
      const r = await deps.bash(sh(`cat home/Beta/project/day/probe-${round}/probe.txt`), "the first step after the event", 60_000);
      if (r.ok && r.text.includes(`probe ${round}`)) return { back: true, ms: Date.now() - from, attempts };
    } catch { /* tried again */ }
    await deps.sleep(deps.limits?.pollMs ?? 2_000);
  }
  return { back: false, ms: Date.now() - from, attempts };
}

async function oneEvent(deps: DayDeps, book: DayBook, round: number): Promise<void> {
  const name = eventAfter(round);
  let did: { notRun: string } | { detail: string; from?: number };
  try { did = await deps.event(name, round); } catch (err) { did = { detail: `the event itself failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}` }; }
  if ("notRun" in did) {
    book.recordEvent({ event: name, round, notRun: did.notRun, back: true, detail: did.notRun });
    deps.say(`day: event after round ${round}: ${short(name)}: ${did.notRun}`);
    return;
  }
  const first = await probeUntil(deps, round, deps.limits?.probeMs ?? 180_000, did.from);
  let manual: string | undefined;
  const back = first.back;
  const ms = first.ms;
  if (!back) {
    // Not back alone: what a person would have to do is done, and the next step tried, so the rest of the rounds still measure something.
    manual = await deps.rescue(name).catch((e: unknown) => `the rescue failed: ${String(e).slice(0, 150)}`);
    const again = await probeUntil(deps, round, deps.limits?.rescueMs ?? 90_000);
    if (again.back) manual = `not back alone; came back after: ${manual ?? "nothing done"}`;
    else manual = `not back even after: ${manual ?? "nothing done"}`;
  }
  let restored: string | undefined;
  if (!back) {
    // So one fault does not mask the rest: the pair is put back as the setup made it before the next round, and the round says so.
    restored = await deps.restore().then((r) => `${r}; round ${round + 1} began from the restored pair`, (e: unknown) => `the restore failed (${String(e).slice(0, 150)})`);
    book.restoredRounds.push(round + 1);
  }
  book.recordEvent({ event: name, round, back, backMs: back ? ms : undefined, ...(manual !== undefined ? { manual } : {}), ...(restored !== undefined ? { restored } : {}), detail: did.detail });
  deps.say(`day: event after round ${round}: ${short(name)}: ${back ? `the first step worked after ${sec(ms)} (${first.attempts} try/tries)` : "did not come back on its own"}${manual !== undefined ? `; ${manual}` : ""}${restored !== undefined ? `; ${restored}` : ""}; ${did.detail}`);
}

/** The table rows of the unit, from the book: each row's status and detail (the unit's table, run.ts `put`). */
export function rowsOf(book: DayBook, meta: { checked: { checked: number; lost: string[]; changed: string[] } }): { name: string; status: "PASS" | "FAIL"; detail: string }[] {
  const out: { name: string; status: "PASS" | "FAIL"; detail: string }[] = [];
  for (const s of book.perStep()) {
    const all = book.steps.filter((x) => x.step === s.step);
    const reason = all.find((x) => !x.ok && x.notRun === undefined)?.detail;
    const note = all.find((x) => x.notRun !== undefined)?.notRun;
    const base = `${s.ok} ok, ${s.failed} failed, ${s.notRun} not run; longest ${sec(s.maxMs)}`;
    out.push({ name: s.step, status: s.failed > 0 ? "FAIL" : "PASS", detail: s.failed > 0 ? `${base}; first failure: ${reason}` : s.ok === 0 && note !== undefined ? note : base });
  }
  for (const ev of DAY_EVENT_STEPS) {
    const mine = book.events.filter((e) => e.event === ev);
    if (mine.length === 0) { out.push({ name: ev, status: "PASS", detail: `${NOT_RUN}: the rounds asked for did not reach it (a round count of ${DAY_EVENT_STEPS.indexOf(ev) + 2} or more does)` }); continue; }
    const ran = mine.filter((e) => e.notRun === undefined);
    if (ran.length === 0) { out.push({ name: ev, status: "PASS", detail: mine[0]!.notRun! }); continue; }
    const lost = ran.filter((e) => !e.back);
    const alone = ran.filter((e) => e.back && e.manual === undefined);
    out.push({
      name: ev,
      status: lost.length > 0 || alone.length < ran.length ? "FAIL" : "PASS",
      detail: `${ran.length} time(s): ${ran.map((e) => (e.back ? `back after ${sec(e.backMs ?? 0)}${e.manual !== undefined ? ` (${e.manual})` : ""}` : `did not come back (${e.manual ?? "no rescue"}${e.restored !== undefined ? `; ${e.restored}` : ""})`)).join("; ")}`.slice(0, 500),
    });
  }
  const c = meta.checked;
  out.push({ name: DAY_FILES_STEP, status: c.lost.length + c.changed.length > 0 ? "FAIL" : "PASS", detail: `${c.checked} file(s) checked; lost ${c.lost.length}; changed ${c.changed.length}${c.lost.length + c.changed.length > 0 ? `, e.g. ${[...c.lost, ...c.changed][0]}` : ""}` });
  const m = judgeDeliveries(book);
  out.push({ name: DAY_MESSAGES_STEP, status: m.lost.length + m.duplicated.length > 0 ? "FAIL" : "PASS", detail: `${m.sent} message(s) sent; lost ${m.lost.length}; duplicated ${m.duplicated.length}${m.lost.length + m.duplicated.length > 0 ? `, e.g. ${[...m.lost, ...m.duplicated][0]}` : ""}` });
  const w = book.waits;
  out.push({ name: DAY_WAITS_STEP, status: "PASS", detail: `${w.length} wait(s) over ${WAIT_MS / 1000} s; ${w.filter((x) => x.why.length > 0).length} with a line saying why, ${w.filter((x) => x.why.length === 0).length} without (a measurement: it is listed, never a failure)` });
  return out;
}
