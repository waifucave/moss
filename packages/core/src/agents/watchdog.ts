// The stall watchdog (spec §9.3 "Stalled agents", spike S5 §7): an agent that makes no progress for 10 minutes is
// stopped, and its bot gets a task notification saying so. The limit follows the session's effort (`stallLimitFor`):
// longer at the highest levels, none of its own at a persistent one, whose turn may wait hours on its own clock.
// Such a turn still ends at once on the person's Stop, and a process that dies ends it by its exit.
//
// Progress is any message from the agent. A running command sends nothing on the wire in either agent S5 ran, so
// while a tool call of kind `execute` is in progress, a live process under the agent that **started after the call
// began** also counts, up to the command limit. Processes from before the call never count: the agent's MCP servers,
// the bridge included, live under it for the whole session. Neither agent puts a limit for the command on the wire,
// so the limit is MOSS's own: a per-computer maximum for one agent command, by default the same 10 minutes as a
// bot's own `Bash` (the inherited maximum).
//
// It checks once a minute on the session's clock, only while a turn runs, and never while a permission request waits
// on its answer: a card waits for the user with no time limit (the broker's rule 6), and that wait isn't the agent's
// stall (review 3). The session counts the answer as progress, so the 10 minutes start again from it.
import { AGENT_STALL_MS } from "../contracts/agent-backend";
import type { Clock, TimerHandle } from "../contracts/clock";
import { paused, sample } from "../clock/running-time";
import { descendantsOf, readProcessTable, type ProcessTableReader } from "./process/table";

export const STALL_CHECK_EVERY_MS = 60_000;
/** One agent command's longest run, by default (the inherited `Bash` maximum). */
export const AGENT_COMMAND_MAX_MS = 10 * 60_000;

/** What the watchdog reads from a session. */
export interface Watched {
  /** On the session's clock. */
  lastProgressAt(): number;
  /** True while a turn runs. */
  busy(): boolean;
  /** The agent's root pid, or 0 for none (a fake). */
  readonly pid: number;
  /** Execute calls still running, with their wall-clock start. */
  runningCommands(): { id: string; startedAtWall: number }[];
  /** A permission request is waiting on its answer. */
  waitingOnUser?(): boolean;
  /** This session's limit now, read at each check (its effort may change): null for none. Absent: the watchdog's own. */
  stallMs?(): number | null;
}

export interface StallWatchdogOptions {
  clock: Clock;
  stallMs?: number;
  checkEveryMs?: number;
  commandMaxMs?: number;
  table?: ProcessTableReader;
  /** Wall-clock now, for the process table; `Date.now` by default. */
  wallNow?: () => number;
  /** One line when a process-table read fails (said once for a run of failures; the session is then not called stalled on that tick). */
  log?: (line: string) => void;
}

export class StallWatchdog {
  readonly #clock: Clock;
  readonly #stallMs: number;
  readonly #every: number;
  readonly #commandMax: number;
  readonly #table: ProcessTableReader;
  readonly #wallNow: () => number;
  readonly #log: ((line: string) => void) | undefined;
  #unreadable = false;
  readonly #watched = new Map<Watched, { onStall: (limitMs: number) => void; timer?: TimerHandle; resumedAt?: number }>();

  constructor(opts: StallWatchdogOptions) {
    this.#clock = opts.clock;
    this.#stallMs = opts.stallMs ?? AGENT_STALL_MS;
    this.#every = opts.checkEveryMs ?? STALL_CHECK_EVERY_MS;
    this.#commandMax = opts.commandMaxMs ?? AGENT_COMMAND_MAX_MS;
    this.#table = opts.table ?? readProcessTable;
    this.#wallNow = opts.wallNow ?? Date.now;
    this.#log = opts.log;
  }

  /** Watches a session until the returned function is called; `onStall` runs at most once, with the limit that ran out. */
  watch(w: Watched, onStall: (limitMs: number) => void): () => void {
    this.#unwatch(w);
    this.#watched.set(w, { onStall });
    this.#schedule(w);
    return () => this.#unwatch(w);
  }

  #unwatch(w: Watched): void {
    const e = this.#watched.get(w);
    if (e?.timer) this.#clock.clearTimeout(e.timer);
    this.#watched.delete(w);
  }

  #schedule(w: Watched): void {
    const e = this.#watched.get(w);
    if (!e) return;
    const before = sample(this.#clock);
    e.timer = this.#clock.setTimeout(() => {
      if (this.#watched.get(w) !== e) return;
      const now = sample(this.#clock);
      if (paused(before, now, this.#every)) e.resumedAt = now.wall;
      void this.#check(w);
    }, this.#every);
  }

  /** This session's limit now: its own, else the watchdog's. */
  limitOf(w: Watched): number | null {
    const own = w.stallMs?.();
    return own === undefined ? this.#stallMs : own;
  }

  /** Whether the session has stalled now. */
  async stalled(w: Watched): Promise<boolean> {
    if (!w.busy() || w.waitingOnUser?.() === true) return false;
    const limit = this.limitOf(w);
    if (limit === null) return false;
    const sinceProgress = Math.max(w.lastProgressAt(), this.#watched.get(w)?.resumedAt ?? -Infinity);
    if (this.#clock.now() - sinceProgress < limit) return false;
    const commands = w.runningCommands();
    if (commands.length === 0 || w.pid <= 0) return true;
    const wall = this.#wallNow();
    const live = commands.filter((c) => wall - c.startedAtWall < this.#commandMax);
    if (live.length === 0) return true;
    const since = Math.min(...live.map((c) => c.startedAtWall));
    // A table that could not be read (`ps` refused to start on a loaded machine) says nothing about the command: the session is not called stalled on it, and the next check asks again. The command's own limit
    // above is what bounds a command that never ends, so an unreadable table cannot hold a session for ever.
    const rows = await this.#table().catch((err: unknown) => {
      if (!this.#unreadable) this.#log?.(`stall watchdog: the process table could not be read (${err instanceof Error ? err.message : String(err)}); a running command is not called stalled on it, and the next check asks again`);
      return undefined;
    });
    if (rows === undefined) { this.#unreadable = true; return false; }
    this.#unreadable = false;
    // `ps` gives start times to the second: a process from the same second as the call counts.
    return !descendantsOf(rows, w.pid).some((r) => r.startedAt >= since - 1_000);
  }

  async #check(w: Watched): Promise<void> {
    const e = this.#watched.get(w);
    if (!e) return;
    const before = sample(this.#clock), progress = w.lastProgressAt();
    const stalled = await this.stalled(w);
    if (this.#watched.get(w) !== e) return;
    // The process table itself can still be outstanding when this environment sleeps.
    const now = sample(this.#clock);
    if (paused(before, now, 0)) e.resumedAt = now.wall;
    else if (stalled && w.busy() && !w.waitingOnUser?.() && w.lastProgressAt() === progress) {
      this.#unwatch(w);
      e.onStall(this.limitOf(w) ?? this.#stallMs);
      return;
    }
    this.#schedule(w);
  }
}
