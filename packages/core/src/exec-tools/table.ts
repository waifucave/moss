// The process table: the commands a MOSS session's `exec_command` left running, by session id, with where each one runs, what it
// has printed, and how it ended. It holds no spawn logic: a command is STARTED by a `CommandStarter` (the fenced spawn here, the
// door on another computer) and the table only keeps it, feeds it, waits on it and stops it.
//
// THE ONE FILE THAT CHANGES AT 0.0.118: the agent runtime's shell-task kit (`createShellTasks`) is this table, with the runtime's own
// output files and `write_stdin`. Its waits are the same numbers (`DEFAULT_WAIT_MS`, `MAX_WAIT_MS`, `QUIET_MS`, `POLL_MS`); when the
// pin moves, `CommandTable`'s inside is the kit and `moss-exec-tools.ts` and its rows stay as they are.

/** The wait a call gives a command for output when it names none, and the most it may ask for (the runtime kit's own). */
export const DEFAULT_WAIT_MS = 1_000;
export const MAX_WAIT_MS = 10_000;
/** After a write, the output counts as settled once it has been quiet this long (the runtime kit's own). */
export const QUIET_MS = 120;
export const POLL_MS = 20;
/** The most output text kept for one command; older text is dropped (and said) once past it. */
export const OUTPUT_KEEP = 2 * 1024 * 1024;
/** The most a command may print in all (the runtime's own `maxStreamedBytes`: 5 GiB): past it the command is stopped, its output is no longer taken, and the end says so. */
export const MAX_STREAMED = 5 * 1024 * 1024 * 1024;
export const STREAM_KILLED = "[streamed output exceeded 5GB, killed]";

export type Where = { kind: "here" } | { kind: "attached"; computer: string };

/** How a command ended. `code` is null when it has none (a signal, a stop, a lost link). */
export interface CommandEnd {
  code: number | null;
  why: "exited" | "timeout" | "stopped" | "lost" | "refused";
  /** A line the command's own output doesn't carry: what the sandbox or the link said about the end. */
  note?: string;
}

/** A started command, as the table drives it. */
export interface CommandHandle {
  /** Input for the command, in order; `eof` closes its input after `data`. Rejects, in one line, when it can't take any more. */
  input(data: string, eof: boolean, signal?: AbortSignal): Promise<void>;
  /** Ends the command (never throws). */
  stop(): void;
  /** Settles once, when the command has ended; never rejects. */
  done: Promise<CommandEnd>;
}

/** What the table gives a starter: where output goes, and what ends the command from outside. */
export interface StartContext {
  onOutput(chunk: Uint8Array | string, stream: "stdout" | "stderr"): void;
  signal: AbortSignal;
}

/** Starts one command. Rejects (a refusal in one line) when it could not start at all. */
export type CommandStarter = (ctx: StartContext) => Promise<CommandHandle>;

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export const REAL_CLOCK: Clock = { now: () => Date.now(), sleep: (ms) => new Promise<void>((done) => setTimeout(done, ms)) };

/** One command in the table. */
export class TableCommand {
  readonly id: number;
  readonly session: string;
  readonly command: string;
  readonly where: Where;
  readonly startedAt: number;
  #text = "";
  /** Characters dropped from the front of `#text` (kept apart so offsets stay the same for the readers). */
  #base = 0;
  #decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  #handle: CommandHandle | undefined;
  #end: CommandEnd | undefined;
  /** Where the next read starts (what an earlier answer already gave). */
  #read = 0;
  #endReported = false;
  /** Characters printed in all, and whether the cap above stopped it. */
  #printed = 0;
  #killed = false;
  readonly #stop = new AbortController();
  /** Settles once the starter has answered (a handle, or a refusal that ended the command). */
  readonly started: Promise<void>;

  constructor(id: number, session: string, command: string, where: Where, starter: CommandStarter, clock: Clock) {
    this.id = id;
    this.session = session;
    this.command = command;
    this.where = where;
    this.startedAt = clock.now();
    this.started = starter({ onOutput: (chunk, stream) => this.#append(chunk, stream), signal: this.#stop.signal }).then(
      (handle) => {
        this.#handle = handle;
        void handle.done.then((end) => { this.#flush(); this.#end ??= this.#killed ? { code: null, why: "stopped", note: STREAM_KILLED } : end; });
      },
      (err: unknown) => {
        this.#end ??= { code: null, why: "refused", note: err instanceof Error ? err.message : String(err) };
      },
    );
  }

  #append(chunk: Uint8Array | string, stream: "stdout" | "stderr"): void {
    if (this.#killed) return;
    const text = typeof chunk === "string" ? chunk : this.#decoders[stream].decode(chunk, { stream: true });
    if (text.length === 0) return;
    this.#printed += text.length;
    if (this.#printed > MAX_STREAMED) {
      // Nothing more is taken (so a command that floods can't fill this process), and it is ended.
      this.#killed = true;
      queueMicrotask(() => this.stop());
      return;
    }
    this.#text += text;
    if (this.#text.length > OUTPUT_KEEP) {
      const cut = this.#text.length - OUTPUT_KEEP;
      this.#text = this.#text.slice(cut);
      this.#base += cut;
    }
  }

  /** At the end, a character cut between two chunks is whatever the decoders still hold. */
  #flush(): void {
    for (const stream of ["stdout", "stderr"] as const) this.#append(this.#decoders[stream].decode(), stream);
  }

  get running(): boolean {
    return this.#end === undefined;
  }
  get end(): CommandEnd | undefined {
    return this.#end;
  }
  /** The total characters the command has printed (the offset the next chunk lands at). */
  get size(): number {
    return this.#base + this.#text.length;
  }
  get endReported(): boolean {
    return this.#endReported;
  }
  reportEnd(): void {
    this.#endReported = true;
  }

  /** What the command printed since the last `take`, and how much of it was dropped before it could be read. */
  take(): { text: string; dropped: number } {
    const from = Math.max(this.#read, this.#base);
    const dropped = from - this.#read;
    const text = this.#text.slice(from - this.#base);
    this.#read = this.size;
    return { text, dropped };
  }

  /** Input to the command. Rejects in one line when it has ended, or can't take input. */
  async write(data: string, eof: boolean, signal?: AbortSignal): Promise<void> {
    await this.started;
    if (this.#handle === undefined || this.#end !== undefined) throw new Error("the command has ended or its input is closed; it takes no more input");
    await this.#handle.input(data, eof, signal);
  }

  /** Ends the command (an abort of its own signal first, which cancels it where it runs). */
  stop(): void {
    this.#stop.abort();
    this.#handle?.stop();
  }

  /**
   * Waits for the command's answer: until it ends, or `waitMs` pass, or `signal` aborts. `quiet`: after output has come, also
   * until it has been quiet for `QUIET_MS` (what a write waits for: the command's reply, not its whole run).
   */
  async settle(o: { waitMs: number; quiet: boolean; signal: AbortSignal; clock: Clock }): Promise<void> {
    const { clock } = o;
    const deadline = clock.now() + o.waitMs;
    await Promise.race([this.started, clock.sleep(o.waitMs)]);
    const baseline = this.size;
    let seen = baseline;
    let quietSince = clock.now();
    while (clock.now() < deadline && this.running && !o.signal.aborted) {
      await clock.sleep(POLL_MS);
      if (this.size !== seen) {
        seen = this.size;
        quietSince = clock.now();
      } else if (o.quiet && seen > baseline && clock.now() - quietSince >= QUIET_MS) break;
    }
    await clock.sleep(0);
  }
}

/** The table: every command of every session this engine started. */
export class CommandTable {
  readonly #byId = new Map<number, TableCommand>();
  /** Ids that ended and were reported, for the line a later write to one gets. */
  readonly #gone = new Map<number, { session: string; end: CommandEnd }>();
  #next = 1;
  readonly #clock: Clock;

  constructor(clock: Clock = REAL_CLOCK) {
    this.#clock = clock;
  }

  get clock(): Clock {
    return this.#clock;
  }

  start(session: string, command: string, where: Where, starter: CommandStarter): TableCommand {
    const id = this.#next++;
    const c = new TableCommand(id, session, command, where, starter, this.#clock);
    this.#byId.set(id, c);
    return c;
  }

  /** The command with this id if it is `session`'s and still in the table (running, or ended with its end not yet reported). */
  get(session: string, id: number): TableCommand | undefined {
    const c = this.#byId.get(id);
    return c !== undefined && c.session === session ? c : undefined;
  }

  /** `session`'s running commands, oldest first. */
  running(session: string): TableCommand[] {
    return [...this.#byId.values()].filter((c) => c.session === session && c.running);
  }

  /** Whether `id` was one of `session`'s that ended (its end was reported). */
  ended(session: string, id: number): CommandEnd | undefined {
    const g = this.#gone.get(id);
    return g !== undefined && g.session === session ? g.end : undefined;
  }

  /** An ended command whose end was reported leaves the table (and is remembered, a short while, by id). */
  retire(c: TableCommand): void {
    if (c.running || this.#byId.get(c.id) !== c) return;
    this.#byId.delete(c.id);
    this.#gone.set(c.id, { session: c.session, end: c.end! });
    for (const old of [...this.#gone.keys()].slice(0, Math.max(0, this.#gone.size - 64))) this.#gone.delete(old);
  }

  /** Stops every command of `session`, here and where else they run, and waits (a little) for them to end. */
  async closeSession(session: string, graceMs = 3_000): Promise<void> {
    const mine = [...this.#byId.values()].filter((c) => c.session === session);
    for (const c of mine) c.stop();
    await Promise.race([Promise.all(mine.map((c) => c.started.then(() => c.settle({ waitMs: graceMs, quiet: false, signal: new AbortController().signal, clock: this.#clock })))), this.#clock.sleep(graceMs + 500)]);
    for (const c of mine) this.#byId.delete(c.id);
  }
}
